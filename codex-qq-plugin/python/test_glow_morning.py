import json
import unittest
from datetime import date, datetime, timedelta
from unittest.mock import patch
from PIL import Image
import io, base64

import glow_morning as g
from glow_score import grade, score, Sky

ISSUE = datetime(2026, 12, 31, 18, 0, tzinfo=g.TZ)
DAY = date(2027, 1, 1)


class Clock(datetime):
    @classmethod
    def now(cls, tz=None):
        return ISSUE


def forecast_row():
    hourly = {"time": [f"{DAY}T{hour:02d}:00" for hour in range(24)]}
    units = {}
    daily = {"time": [str(DAY)]}
    for model in g.MODELS:
        daily["sunrise_" + model] = [f"{DAY}T07:31"]
        for field, unit in zip(g.FIELDS, g.UNITS):
            key = field + "_" + model
            hourly[key] = [0] * 24
            units[key] = unit
    return dict(
        latitude=40.1,
        longitude=116.3,
        utc_offset_seconds=28800,
        daily=daily,
        hourly=hourly,
        hourly_units=units,
    )


class Morning(unittest.TestCase):
    def test_thresholds_are_not_photographic_probabilities(self):
        for n, level in enumerate(g.CUTS):
            self.assertEqual(grade(level), g.GRADES[n + 1])
            self.assertEqual(grade(level - 1), g.GRADES[n])
        clear = Sky(0, 0, 0, 0, 60, 25, 0, 1)
        colour = Sky(0, 54, 58, 70, 60, 25, 0, 1)
        rain = Sky(90, 54, 58, 100, 90, 3, 1, 8)
        self.assertEqual(score(clear, [clear] * 3), 12)
        self.assertGreaterEqual(score(colour, [clear] * 3), 82)
        self.assertLessEqual(score(colour, [clear, rain, clear]), 42)

    def test_missing_or_cross_day_data_is_rejected(self):
        for field in ("day", "sunrise", "location", "unit", "null", "zone", "time"):
            with self.subTest(field):
                d = forecast_row()
                if field == "day":
                    d["daily"]["time"] = ["2026-12-31"]
                if field == "sunrise":
                    d["daily"]["sunrise_ecmwf_ifs"] = ["2026-12-31T07:30"]
                if field == "location":
                    d["latitude"] = 39.8
                if field == "unit":
                    d["hourly_units"]["visibility_gfs_seamless"] = "km"
                if field == "null":
                    d["hourly"]["visibility_ecmwf_ifs"][7] = None
                if field == "zone":
                    d["utc_offset_seconds"] = 0
                if field == "time":
                    d["hourly"]["time"].pop()
                with self.assertRaises(ValueError):
                    g.decode(d, (40.1, 116.3), DAY)

    def test_one_minute_grid_difference_is_tolerated(self):
        d = forecast_row()
        d["daily"]["sunrise_gfs_seamless"] = [f"{DAY}T07:30"]
        self.assertEqual(g.decode(d, (40.1, 116.3), DAY)[0].date(), DAY)
        d["daily"]["sunrise_gfs_seamless"] = [f"{DAY}T07:39"]
        with self.assertRaises(ValueError):
            g.decode(d, (40.1, 116.3), DAY)

    def test_shared_layout_and_representative_sites(self):
        for month in [1, 3, 6, 9, 12]:
            sites, paths, views = g.layout(date(2026, month, 21))
            self.assertLessEqual(len(sites), 310)
            for p in paths.values():
                self.assertEqual(len(p), 3)
                self.assertTrue(all(k in sites for k in p))
            for code, crop, xs, ys, districts, cells in views.values():
                self.assertEqual(len(districts), 16)
                self.assertTrue(set(cells.values()) <= set(districts))
                self.assertTrue(set(cells) <= set(sites))
                for i, j in cells:
                    x, y = g.pixel(*sites[i, j])
                    self.assertAlmostEqual(x, i + 0.5)
                    self.assertAlmostEqual(y, j + 0.5)

                # Check all district sites against the previously accepted outlines.
                def inside(x, y, ring):
                    crossings = sum(
                        (a[1] > y) != (b[1] > y)
                        and x < a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1])
                        for a, b in zip(ring, ring[1:])
                    )
                    return crossings % 2

                for f in json.loads(
                    (g.ROOT / (code + "-projection.json")).read_bytes()
                )["features"]:
                    x, y = g.pixel(*sites[f["code"]])
                    x = (x - crop[0]) * 720 / crop[2]
                    y = (y - crop[1]) * 720 / crop[3]
                    self.assertTrue(
                        any(
                            inside(x, y, p[0])
                            and not any(inside(x, y, h) for h in p[1:])
                            for p in f["polygons"]
                        ),
                        f["name"],
                    )

    def test_real_tool_handles_new_year_and_disagreement(self):
        sites, paths, views = g.layout(DAY)
        data = {site: (datetime(2027, 1, 1, 7, 31, tzinfo=g.TZ), {}) for site in sites}
        scores = {site: [12.0, 12.0] for site in paths}
        scores["110119"] = [95.0, 70.0]
        scores["110114"] = [99.0, 50.0]
        scores["110116"] = [70.0, 85.0]
        with (
            patch.object(g, "weather", return_value=data) as get,
            patch.object(g, "evaluate", return_value=scores),
            patch.object(g, "datetime", Clock),
        ):
            scenes = g.tomorrow_sunrise.invoke({"kind": "朝霞"})["scenes"]
        get.assert_called_once()
        self.assertEqual(get.call_args.args[1], DAY)
        self.assertEqual(len(scenes), 4)
        for s in scenes:
            self.assertEqual(s["day"], str(DAY))
            self.assertEqual(s["issuedDay"], str(ISSUE.date()))
            if s["mode"] == "map":
                with Image.open(io.BytesIO(base64.b64decode(s["overlay"]))) as im:
                    self.assertEqual(im.size, (880, 640))
                self.assertEqual(s["map"]["crop"], views[s["city"]][1])
            if s["city"] == "北京":
                self.assertEqual(set(s[s["mode"]]["names"]), {"延庆区", "怀柔区"})
                self.assertIn("中到大烧", s["matches"])
                self.assertNotIn("大烧", s["matches"])
                self.assertTrue(s["caption"].startswith("明日"))
                self.assertNotIn("光候", s["caption"])
                if s["mode"] == "district":
                    self.assertIn(70, s["matches"])
                    self.assertNotIn(71, s["matches"])
            else:
                self.assertEqual(s["caption"], "")
                self.assertEqual(s["matches"], [])

    def test_no_user_provided_source_or_recipient(self):
        for payload in (
            {"kind": "晚霞"},
            {"kind": "朝霞", "day": 0},
            {"kind": "朝霞", "recipient": "any"},
        ):
            with self.assertRaises(ValueError):
                g.tomorrow_sunrise.invoke(payload)
