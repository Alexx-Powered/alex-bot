"""Offline regression tests. All downloaded tiles are replaced by synthetic grids."""

import base64
import gzip
import hashlib
import io
import math
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image
from pydantic import ValidationError

import light_atlas as atlas
import light_pollution as light


def meta(raw):
    blob = b"blob " + str(len(raw)).encode() + b"\0" + raw
    return [len(raw), hashlib.sha1(blob).hexdigest()]


def fixture():
    # SW=130, SE=127, NW=132, NE=132. Negative eastward delta.
    code = bytearray(atlas.CELLS**2 + 1)
    code[0:3] = bytes((1, 2, 253))
    code[atlas.CELLS + 1] = 2
    return gzip.compress(bytes(code), mtime=0)


class AtlasTests(unittest.TestCase):
    def test_manifest_and_brightness(self):
        self.assertEqual(
            set(atlas.INDEX["tiles"]),
            {f"{x}_{y}" for x in range(1, 73) for y in range(1, 29)},
        )
        self.assertLessEqual(
            max(size for size, _ in atlas.INDEX["tiles"].values()), atlas.LIMIT
        )
        self.assertEqual(atlas.measurement(0), dict(mag=22, share=0, ratio=0))
        self.assertAlmostEqual(atlas.measurement(1)["mag"], 21.24742501)
        self.assertEqual(atlas.measurement(1)["share"], 50)
        for val in [-1, math.nan, math.inf]:
            with self.assertRaises(atlas.AtlasError):
                atlas.measurement(val)
        self.assertEqual(atlas.ratio_from_code(0), 0)

    def test_cached_verified_data_and_atomic_repair(self):
        key = "60_21"
        raw = fixture()
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.dict(atlas.INDEX["tiles"], {key: meta(raw)}),
        ):
            folder = Path(tmp) / "cache"
            with patch.object(
                atlas, "download", side_effect=[ValueError("redirect"), raw]
            ) as read:
                a = atlas.tile(key, folder)
                self.assertEqual(
                    (a[0, 0], a[0, -1], a[-1, 0], a[-1, -1]), (130, 127, 132, 132)
                )
                self.assertEqual(read.call_count, 2)
                self.assertTrue((atlas.tile(key, folder) == a).all())
                self.assertEqual(read.call_count, 2)
            path = folder / (key + ".gz")
            path.write_bytes(raw[:-1] + bytes([raw[-1] ^ 1]))
            with patch.object(atlas, "download", return_value=b"wrong version"):
                with self.assertRaisesRegex(atlas.AtlasError, "UNAVAILABLE"):
                    atlas.tile(key, folder)
            with patch.object(atlas, "download", return_value=raw) as read:
                atlas.tile(key, folder)
                read.assert_called_once()
                self.assertEqual(path.read_bytes(), raw)
                self.assertEqual(list(folder.iterdir()), [path])
                with self.assertRaisesRegex(atlas.AtlasError, "BOUNDS"):
                    atlas.tile("../fake", folder)
            bad = gzip.compress(b"0" * (atlas.CELLS**2 + 2))
            with patch.dict(atlas.INDEX["tiles"], {key: meta(bad)}):
                with self.assertRaisesRegex(atlas.AtlasError, "SHAPE"):
                    atlas.expand(key, bad)

    def test_multiple_tiles_mercator_orientation_and_exact_center(self):
        np = atlas.numpy_module()

        def fake(key, _cache):
            col, row = map(int, key.split("_"))
            return np.full((600, 600), col * 2 + row * 4, dtype="uint16")

        with patch.object(atlas, "tile", side_effect=fake):
            values, point = atlas.raster(light.area(40, 115), 115, 40)
            self.assertLess(values[0, 0], values[-1, 0])
            self.assertLess(values[0, -1], values[0, 0])
            self.assertGreater(values.min(), 16)
            self.assertEqual(
                point, atlas.measurement(atlas.ratio_from_code(60 * 2 + 22 * 4))
            )
            _, east = atlas.raster(light.area(0, 180), 180, 0)
            _, west = atlas.raster(light.area(0, -180), -180, 0)
            self.assertEqual(east, west)
            with self.assertRaisesRegex(atlas.AtlasError, "BOUNDS"):
                atlas.raster(light.area(74.9, 0), 0, 74.9)

    def test_resolve_and_tool_scope(self):
        with patch.object(
            light, "resolve_place", side_effect=AssertionError("must be offline")
        ):
            self.assertEqual(light.resolve("北京")["id"], "beijing")
            self.assertIn("延庆", light.resolve("北京市延庆区")["name"])
            self.assertIn("朝阳", light.resolve("北京朝阳区")["name"])
            self.assertIn("台北市", light.resolve("台北")["name"])
            self.assertIn("西安市", light.resolve("西安")["name"])
            with self.assertRaisesRegex(ValueError, "AMBIGUOUS"):
                light.resolve("朝阳区")
            with self.assertRaisesRegex(ValueError, "INVALID"):
                light.resolve("https://example.org/")
            with self.assertRaises(ValidationError):
                light.light_pollution_map.invoke({"query": "北京", "cache": "/tmp"})

    def test_square_langchain_map_and_colour_scale(self):
        np = atlas.numpy_module()
        self.assertEqual(
            light.colour(np.array(light.KNOTS)).tobytes(),
            bytes.fromhex("".join(c[1:] for c in light.COLORS)),
        )
        with patch.object(
            light,
            "raster",
            return_value=(np.full((64, 64), 21.0), atlas.measurement(1)),
        ):
            result = light.light_pollution_map.invoke({"query": "北京"})
        self.assertEqual(
            (result["mag"], result["share"], result["year"]), (21.25, 50, 2025)
        )
        data = base64.b64decode(result["image"], validate=True)
        self.assertLessEqual(len(data), 5 * 1024**2)
        with Image.open(io.BytesIO(data)) as image:
            self.assertEqual(image.size, (1920, 1920))
            self.assertIn(image.format, ("PNG", "JPEG"))
            image.verify()
