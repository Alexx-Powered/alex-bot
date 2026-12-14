"""Offline station, neighbourhood, forecast-time and permission regressions."""

import io
import math
import unittest
from datetime import datetime
from unittest.mock import patch

import stargazing_data as d
import stargazing_score as s
from fixed_commands import parse
from PIL import Image
from stargazing_card import pollution, render

T = datetime(2026, 12, 14, 19, tzinfo=s.TZ)
H = s.H
GRID = list(s.sites(40, 116))
POINT = {"name": "测试地点", "latitude": 40, "longitude": 116}
MET = {
    "surface_pressure": 960,
    "wind_speed_850hPa": 12,
    "wind_direction_850hPa": 0,
    "wind_speed_700hPa": 0,
    "wind_direction_700hPa": 90,
    "wind_speed_300hPa": 0,
    "wind_direction_300hPa": 0,
}
CLEAR = {
    "aod": 0.04,
    "vis": 50,
    "pm": 5,
    "wind": 1,
    "gust": 2,
    "spread": 8,
    "rh": 55,
    "rain": 0,
    "pop": 0,
    "codes": [0, 0],
    "seeing": 1,
}


def clouds(fn, grid=GRID):
    return {
        name: [
            {T + j * H: (q := fn(name, i, j), q, 0, 0) for j in (-1, 0, 1, 2)}
            for i in range(len(grid))
        ]
        for name in s.MODELS
    }


def calc(fn, met=MET):
    return s.cloud_risk(GRID, clouds(fn), T, met)


class StargazingTests(unittest.TestCase):
    def test_site_geometry_and_wrap(self):
        for lat, lon in [(40, 116), (65, 179.99), (-32, -179.99)]:
            grid = list(s.sites(lat, lon))
            self.assertEqual(len(grid), 81)
            for i in range(4):
                self.assertEqual(
                    [sum(1 for g in grid[1:] if g[2:4] == (i, j)) for j in range(8)],
                    [i + 1] * 8,
                )
            for a, b, k, _, _, _ in grid[1:]:
                dlat, dlon = map(math.radians, (a - lat, b - lon))
                km = 12742.0176 * math.asin(
                    math.sqrt(
                        math.sin(dlat / 2) ** 2
                        + math.cos(math.radians(lat))
                        * math.cos(math.radians(a))
                        * math.sin(dlon / 2) ** 2
                    )
                )
                self.assertAlmostEqual(km, s.RINGS[k], places=6)
                self.assertTrue(-180 <= b < 180)

    def test_clouds_moving_near_but_not_overhead_lower_score(self):
        patterns = [
            lambda m, i, j: 0,
            lambda m, i, j: 100 if i and i % 2 == 0 else 0,
            lambda m, i, j: 100 if i and (i + j) % 2 == 0 else 0,
            lambda m, i, j: 100 if i else 0,
            lambda m, i, j: 100,
        ]
        risks = [calc(fn) for fn in patterns]
        scores = [s.score_hour(c, CLEAR)["score"] for c in risks]
        self.assertEqual([c["local"] for c in risks[:4]], [0] * 4)
        self.assertEqual(scores[0], 100)
        self.assertLess(scores[2], scores[1])
        self.assertEqual(scores[3:], [50, 0])
        self.assertAlmostEqual(risks[1]["near"], risks[2]["near"])
        self.assertGreater(risks[2]["pulse"], risks[1]["pulse"])

    def test_distance_sector_direction_and_surface_pressure(self):
        inner = calc(lambda m, i, j: 100 if i and GRID[i][2] == 0 else 0)
        outer = calc(lambda m, i, j: 100 if i and GRID[i][2] == 3 else 0)
        self.assertGreater(inner["risk"], outer["risk"])
        self.assertGreater(outer["area"], inner["area"])
        north = lambda m, i, j: 90 if i and GRID[i][3] == 0 else 0
        high = calc(north)
        low = calc(north, {**MET, "wind_direction_850hPa": 180})
        buried = calc(north, {**MET, "surface_pressure": 600})
        self.assertGreater(high["upwind"], low["upwind"])
        self.assertGreater(high["risk"], low["risk"])
        self.assertEqual(low["risk"], buried["risk"])

    def test_no_centre_only_fallback_and_one_model_limit(self):
        data = clouds(lambda m, i, j: 0)
        del data[s.MODELS[0]][-1][T - H]
        c = s.cloud_risk(GRID, data, T, MET)
        self.assertEqual(len(c["models"]), 1)
        self.assertEqual(s.score_hour(c, CLEAR)["score"], 79)
        data[s.MODELS[1]] = data[s.MODELS[1]][:1]
        with self.assertRaisesRegex(ValueError, "CLOUD_GAP"):
            s.cloud_risk(GRID, data, T, MET)
        disagreement = calc(lambda m, i, j: 100 if m == s.MODELS[0] else 0)
        self.assertAlmostEqual(disagreement["risk"], 75)

    def test_transparency_seeing_dew_gust_and_caps(self):
        c = calc(lambda m, i, j: 0)
        for key in ("vis", "pm", "aod", "spread", "rh", "wind", "gust"):
            values = [s.curve(key, k) for k in range(110)]
            self.assertEqual(
                values, sorted(values, reverse=key not in ("vis", "spread"))
            )
        for delta, cap in [
            ({"rain": 0.1}, 0),
            ({"codes": [45, 0]}, 0),
            ({"codes": [0, 95]}, 0),
            ({"vis": 0.99}, 0),
            ({"vis": 3}, 39),
            ({"gust": 15}, 35),
            ({"pop": 70}, 29),
            ({"pop": 40}, 55),
            ({"aod": 0.8}, 39),
            ({"seeing": None}, 79),
        ]:
            self.assertLessEqual(s.score_hour(c, {**CLEAR, **delta})["score"], cap)
        for change in [
            {"pm": 100},
            {"aod": 0.3},
            {"vis": 12},
            {"wind": 7},
            {"gust": 8},
            {"rh": 90},
            {"spread": 1},
            {"seeing": 7},
        ]:
            self.assertLess(s.score_hour(c, {**CLEAR, **change})["score"], 100)
        with self.assertRaisesRegex(ValueError, "AIR_GAP"):
            s.score_hour(c, {**CLEAR, "pm": None, "aod": None})

    def test_seeing_alignment_utc_and_age(self):
        obj = {
            "product": "astro",
            "init": "2026121406",
            "dataseries": [
                {"timepoint": 3, "seeing": 2},
                {"timepoint": 6, "seeing": 7},
            ],
        }
        series = d.seeing_response(obj, T)
        self.assertEqual(s.seeing_at(series, T), 7)
        self.assertEqual(s.seeing_at(series, T - H), 2)
        self.assertIsNone(s.seeing_at(series, T + 3 * H))
        with self.assertRaisesRegex(ValueError, "STALE"):
            d.seeing_response(obj, T + 24 * H)

    def test_complete_dark_hours_and_remaining_window(self):
        hours = s.night_hours(T - 7 * H, 40, 116)
        self.assertEqual(hours[0], T)
        self.assertTrue(
            all(s.solar_altitude(x, 40, 116) <= -18 for t in hours for x in (t, t + H))
        )
        self.assertEqual(s.night_hours(T + H * 5.1, 40, 116)[0], T + 6 * H)
        self.assertEqual(s.night_hours(T, 40, 116, "tomorrow")[0], T + 24 * H)
        self.assertFalse(
            s.night_hours(datetime(2026, 6, 21, 12, tzinfo=s.TZ), 70, 116, "today")
        )

    def test_no_gaps_or_lone_hour_recommendation(self):
        def report(vals):
            return s.summarize(
                [{"time": T + i * H, "score": x} for i, x in enumerate(vals)]
            )

        self.assertIsNone(report([100])["score"])
        self.assertIsNone(report([100, None, 99, None])["best"])
        self.assertIsNone(report([100, 5, 100])["best"])
        self.assertEqual(report([100, 59, 60, 60])["best"], (T + 2 * H, T + 4 * H))
        self.assertEqual(report([90, 90, 10, 10])["score"], 74)

    def test_hourly_unit_location_and_time_integrity(self):
        inp = {
            "timezone": "Asia/Shanghai",
            "utc_offset_seconds": 28800,
            "latitude": 40,
            "longitude": 116,
            "hourly": {
                "time": ["2026-12-14T19:00"],
                "pm2_5": [30],
                "aerosol_optical_depth": [0.1],
            },
            "hourly_units": {"pm2_5": "µg/m³", "aerosol_optical_depth": ""},
        }
        self.assertEqual(d.hourly(inp, GRID[0], d.POLLUTION, [T])[T]["pm2_5"], 30)
        with self.assertRaises(ValueError):
            d.hourly(inp, GRID[0], d.POLLUTION, [T + H])
        with self.assertRaises(ValueError):
            d.hourly(inp, (23, 116), d.POLLUTION, [T])
        inp["hourly_units"]["pm2_5"] = "mg/m³"
        self.assertNotIn("pm2_5", d.hourly(inp, GRID[0], d.POLLUTION, [T])[T])

    def test_no_effect_from_light_and_correct_precipitation_end_hour(self):
        def sources(grid, times, now):
            weather = {
                u: {
                    **MET,
                    "visibility": 50000,
                    "wind_speed_10m": 2,
                    "wind_gusts_10m": 4,
                    "precipitation": 1 if u == T else 0,
                    "precipitation_probability": 0,
                    "weather_code": 0,
                    "relative_humidity_2m": 45,
                    "temperature_2m": 15,
                    "dew_point_2m": 2,
                }
                for u in times
            }
            air = {u: {"aerosol_optical_depth": 0.05, "pm2_5": 4} for u in times}
            return (
                weather,
                air,
                {u: 1 for u in times},
                {m: [{u: (0, 0, 0, 0) for u in times} for _ in grid] for m in s.MODELS},
            )

        with (
            patch.object(d, "get_sources", side_effect=sources),
            patch.object(
                d, "sky_brightness", side_effect=[16.5, 21.99, OSError("offline")]
            ),
        ):
            reports = [d.forecast(POINT, T) for _ in range(3)]
        self.assertEqual([r.pop("light") for r in reports], [16.5, 21.99, None])
        self.assertEqual(reports[0], reports[1])
        self.assertEqual(reports[1], reports[2])
        self.assertEqual(reports[0]["rows"][0]["score"], 100)
        with Image.open(io.BytesIO(render({**reports[0], "light": None}))) as im:
            self.assertEqual(im.width, 1560)
            self.assertGreater(im.height, im.width * 2)
            self.assertLess(im.height, 8000)

    def test_pollution_zone_reference_not_visual_measurement(self):
        self.assertIsNone(pollution(None))
        self.assertIsNone(pollution(float("nan")))
        self.assertAlmostEqual(pollution(22)[1], 0)
        for i, x in enumerate((21.99, 21.89, 21.69, 20.49, 19.50, 18.94, 18.38)):
            self.assertEqual(pollution(x)[0], i)
            self.assertEqual(pollution(x - 0.0001)[0], i + 1)
        self.assertEqual(pollution(21.89772)[0], 1)
        self.assertAlmostEqual(pollution(21.89772)[1], 0.098783, places=5)

    def test_directional_cloud_table_matches_area_mean(self):
        fields = calc(lambda model, i, j: (i * 17 + j * 3) % 100)
        self.assertEqual(len(fields["coverage"]), 4)
        self.assertTrue(all(len(ring) == 8 for ring in fields["coverage"]))
        weighted = sum(sum(row) / 8 * w for row, w in zip(fields["coverage"], s.AREA))
        self.assertAlmostEqual(weighted, fields["area"])

    def test_commands(self):
        for text in (
            "发 观星指数 北京延庆",
            "北京延庆的观星指数",
            "查询观星指数 北京延庆",
            "北京延庆适合观星吗？",
        ):
            self.assertEqual(
                parse(text, T.date()), ("stargazing_image", {"city": "北京延庆"})
            )
        self.assertEqual(
            parse("发 观星指数 北京 明晚", T.date())[1],
            {"city": "北京", "day": "tomorrow"},
        )
        self.assertEqual(parse("观星指数", T.date())[1]["reason"], "missing_place")
        self.assertIsNone(parse("观星指数是什么", T.date()))
