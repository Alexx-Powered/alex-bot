import io
import json
import unittest
from datetime import datetime
from unittest.mock import patch

from PIL import Image
import glow

NOW = datetime(2026, 12, 13, 15, 5, tzinfo=glow.TZ)


class Frozen(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW


def fixture(path, day):
    if "status" in path:
        return json.dumps(
            dict(
                ok=True,
                frames=True,
                ready=True,
                stale=False,
                demo=False,
                error="",
                updatedAt=NOW.timestamp() * 1000,
            )
        ), {}
    if "overlay" in path:
        image = Image.new("RGBA", (880, 640))
        # The hottest point outside the city must not affect the result.
        image.putpixel((2, 2), (165, 13, 13, 255))
        cells = json.loads((glow.ROOT / "bj-cells.json").read_bytes())
        i, j, _ = next(c for c in cells if c[2] == "110119")
        image.putpixel((i, j), (244, 101, 47, 255))
        out = io.BytesIO()
        image.save(out, "PNG")
        return out.getvalue(), {
            "X-Glow-Ready": "1",
            "X-Glow-Demo": "0",
            "X-Glow-Locked": "0",
        }
    from urllib.parse import unquote

    area = unquote(path.split("/")[-1])
    score = 77 if area in ("怀柔区", "昌平区") else 65
    return (
        f"{area}今天 12月13日 周日 · 15:00 更新 <h2>晚霞</h2>中到大烧 {score}% 火烧云指数 日落时刻 16:53 太阳方位 240° 西南偏西</section>".encode(),
        {},
    )


class TestGlow(unittest.TestCase):
    def invoke(self, mode):
        with (
            patch.object(glow, "datetime", Frozen),
            patch.object(glow, "fetch", fixture),
            patch.object(glow.time, "sleep"),
        ):
            return glow.glow_forecast.invoke(dict(city="北京", kind="晚霞", mode=mode))

    def test_spatial(self):
        result = self.invoke("map")
        self.assertEqual(
            result["caption"],
            "今日「北京市延庆区」晚霞预计达到「中到大烧」（按光候地图估读）。当地日落 16:53，方位 240°。",
        )
        self.assertEqual(result["map"]["count"], 1)
        self.assertNotIn("大烧", result["matches"])
        self.assertIn("中到大烧", result["matches"])
        self.assertEqual(
            datetime.fromtimestamp(result["eventMs"] / 1000, glow.TZ).strftime("%H:%M"),
            "16:53",
        )
        self.assertNotIn(1, result["matches"])

    def test_tie(self):
        result = self.invoke("district")
        self.assertEqual(result["district"]["names"], ["昌平区", "怀柔区"])
        self.assertIn(77, result["matches"])
        self.assertNotIn(78, result["matches"])
        self.assertNotIn("overlay", result)
        self.assertEqual(len(result["rows"]), 16)

    def test_wide(self):
        self.assertEqual(self.invoke("wide")["areaName"], "东城区")

    def test_empty_or_faint(self):
        for alpha in (0, 1):
            meta = json.loads((glow.ROOT / "tj-projection.json").read_bytes())
            peak = glow.spatial_peak(
                "tj", meta, Image.new("RGBA", (880, 640), (165, 13, 13, alpha))
            )
            self.assertFalse(peak["names"])
            self.assertIsNone(peak["grade"])

    def test_stale_and_locked(self):
        for k, v in (
            ("demo", True),
            ("stale", True),
            ("updatedAt", 0),
            ("frames", False),
        ):
            state = json.loads(fixture("status", NOW.date())[0])
            state[k] = v
            with (
                patch.object(glow, "fetch", return_value=(json.dumps(state), {})),
                self.assertRaises(ValueError),
            ):
                glow.layer("晚霞", NOW)

        def locked(path, day):
            content, headers = fixture(path, day)
            headers["X-Glow-Locked"] = "1"
            return content, headers

        with patch.object(glow, "fetch", locked), self.assertRaises(ValueError):
            glow.layer("晚霞", NOW)

    def test_no_arbitrary_input(self):
        for obj in (
            dict(city="上海"),
            dict(mode="https://example.org"),
            dict(target="xx"),
        ):
            with self.assertRaises(ValueError):
                glow.glow_forecast.invoke(
                    dict(city="北京", kind="晚霞", mode="map") | obj
                )
