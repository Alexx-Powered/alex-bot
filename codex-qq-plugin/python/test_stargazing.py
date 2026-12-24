"""Offline station, neighbourhood, forecast-time and permission regressions."""

import io
import math
import unittest
from datetime import datetime
from unittest.mock import patch

import numpy as np
import stargazing_art as art
import stargazing_card as card
import stargazing_clouds as cl
import stargazing_data as d
import stargazing_score as s
from fixed_commands import parse
from PIL import Image
from stargazing_card import condition_rows, pollution, render, whole_night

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


def conditions_for(samples, start, end):
    cloud = calc(lambda m, i, j: 0)
    rows = []
    for i, (pm, aod, seeing) in enumerate(samples):
        met = dict(CLEAR, pm=pm, aod=aod, seeing=seeing)
        rows.append(
            dict(time=T + i * H, cloud=cloud, met=met, **s.score_hour(cloud, met))
        )
    return s.half_conditions(rows, T + start * H, T + end * H)


class StargazingArtTests(unittest.TestCase):
    @staticmethod
    def night(cover=0, **changes):
        bounds = (T, T + H * 3, T + H * 6)
        cloud = calc(lambda *_: cover)
        met = {**CLEAR, **changes}
        rows = [
            dict(time=T + i * H, cloud=cloud, met=met, **s.score_hour(cloud, met))
            for i in range(6)
        ]
        return dict(
            s.summarize(rows, bounds), night=bounds, issued=T, light=None, place=POINT,
            halves=[s.half_conditions(rows, a, b) for a, b in zip(bounds, bounds[1:])],
        )

    def art(self, report):
        # Compare only the illustration at the right, excluding score and words.
        canvas = card.Canvas(281)
        try:
            card.overview(canvas, report)
            return canvas.image.crop(card.xy(405, 120, 496, 264)).tobytes()
        finally:
            canvas.image.close()

    def test_art_changes_at_all_grade_boundaries_even_with_identical_weather(self):
        report = self.night()
        previous = None
        for low, high in ((0, 39), (40, 54), (55, 69), (70, 84), (85, 100)):
            with self.subTest(score=low):
                start = dict(report, score=low)
                self.assertEqual(card.night_style(start).label, s.grade(low))
                image = self.art(start)
                self.assertTrue(image == self.art(dict(report, score=high)))
                self.assertTrue(image != previous)
                previous = image

    def test_lowest_grade_has_no_stars_even_if_low_score_is_due_to_wind(self):
        for report in (self.night(100), self.night(wind=11, gust=17)):
            with (
                self.subTest(score=report["score"]),
                patch("stargazing_art._stars") as clear_stars,
                patch("stargazing_art._broken_clouds") as partial,
                patch.object(card.Canvas, "header_stars") as dots,
            ):
                self.assertEqual(card.night_style(report).label, "不宜")
                image = self.art(report)
                clear_stars.assert_not_called()
                partial.assert_not_called()
                dots.assert_not_called()
                self.assertGreater(len(set(image)), 40)
                self.assertLess(max(image), 230)

    def test_40_point_boundary_changes_the_sky_without_changing_forecast(self):
        report = self.night(55)
        with patch("stargazing_art._broken_clouds", wraps=art._broken_clouds) as gaps, \
                patch("stargazing_art._overcast", wraps=art._overcast) as overcast:
            poor = self.art(dict(report, score=40))
            gaps.assert_called_once()
            overcast.assert_not_called()
            closed = self.art(dict(report, score=39))
            gaps.assert_called_once()
            overcast.assert_called_once()
        self.assertGreater(max(poor), 245)
        self.assertLess(max(closed), 230)
        self.assertEqual(card.night_style(dict(report, score=40)).cover,
                         card.night_style(dict(report, score=39)).cover)

    def test_night_illustrations_use_the_reviewed_independent_backgrounds(self):
        expected = {"极佳": (17, 36, 69), "适宜": (16, 44, 66),
                    "较差": (57, 51, 29), "不宜": (58, 33, 42)}
        for label, color in expected.items():
            with self.subTest(label=label), Image.new("RGB", (668, 224)) as sky:
                art.draw_sky(sky, (0, 0, 668, 224), art.Night(label, .75), 18)
                pixels = np.asarray(sky)
                np.testing.assert_allclose(pixels[20:160, 30:281].mean(axis=(0, 1)), color, atol=2)
                if label == "较差":
                    red, green, blue = pixels[:60, 550:].mean(axis=(0, 1))
                    self.assertGreater(min(red, green), blue)

    def test_unsuitable_card_retains_cool_clouds_over_a_warm_backdrop(self):
        for style in (art.Night("不宜"), art.Night("不宜", .9, rain=True),
                      art.Night("不宜", .6, fog=True), art.Night("不宜", .4, wind=True)):
            with self.subTest(style=style), Image.new("RGB", (668, 224), "#101921") as scene:
                art.draw_sky(scene, (0, 0, 668, 224), style, 24)
                pixels = np.asarray(scene)
                red, green, blue = pixels[:60, 550:].mean(axis=(0, 1))
                self.assertLess(red, green)
                self.assertLess(green, blue)
                self.assertGreater(pixels[:110, 480:, 2].std(), 8)
        self.assertEqual(art.PALETTES["不宜"][-1], "#ff969a")

    def test_poor_grade_limits_stars_before_cloud_occlusion(self):
        # Count isolated points at both the report and gallery scales.
        for scale in (1, 2):
            with self.subTest(scale=scale), patch.object(art, "_clouds"), \
                    Image.new("RGB", (668 * scale, 224 * scale)) as sky:
                art.draw_sky(sky, (0, 0, *sky.size), art.Night("较差", .55), 18 * scale)
                columns = (np.asarray(sky)[:, :, 2] > 230).any(axis=0)
                starts = columns & ~np.roll(columns, 1)
                self.assertEqual(int(starts.sum()), 3)
        with patch.object(card.Canvas, "header_stars") as dots:
            self.art(self.night(56))
            dots.assert_not_called()

    def test_thin_clouds_attenuate_stars_without_erasing_all_of_them(self):
        report = self.night(56)
        self.assertEqual(card.night_style(report).label, "较差")
        with patch("stargazing_art._clouds"):
            clear = np.frombuffer(self.art(report), dtype=np.uint8).reshape(-1, 3)
        veiled = np.frombuffer(self.art(report), dtype=np.uint8).reshape(-1, 3)
        stars = clear[:, 2] > 235
        self.assertTrue(np.any(stars & (veiled[:, 2] > 215)))
        self.assertTrue(np.any(stars & (veiled[:, 2] < 180)))

    def test_shared_peak_is_visible_but_dimmed_in_the_lowest_grade(self):
        # Same slope and shadow pixels in the reference 668 x 224 art frame.
        def peak_contrast(label, cover):
            with Image.new("RGB", (668, 224)) as scene:
                art.draw_sky(scene, (0, 0, 668, 224), art.Night(label, cover), 18)
                return scene.getpixel((542, 82))[2] - scene.getpixel((556, 82))[2]

        for cover in (0, .55, .8, 1):
            with self.subTest(cover=cover):
                low = peak_contrast("不宜", cover)
                self.assertGreater(low, 8)
                self.assertLess(low, peak_contrast("较差", cover) * .8)

    def test_zero_score_and_missing_data_have_different_skies(self):
        report = self.night(100)
        missing = dict(report, score=None, rows=[dict(time=T, score=None)], halves=[None, None])
        self.assertEqual(card.night_style(report).label, "不宜")
        self.assertEqual(card.night_style(missing).label, "缺测")
        self.assertTrue(self.art(report) != self.art(missing))

    def test_equal_low_scores_reflect_actual_conditions(self):
        overcast = self.night(100)
        wet = self.night(100, rain=1.1, codes=[61, 61])
        snow = self.night(100, rain=1.1, codes=[71, 71])
        fog = self.night(100, vis=.4, codes=[45, 45])
        same = [overcast, wet, snow, fog]
        self.assertEqual([r["score"] for r in same], [0, 0, 0, 0])
        self.assertEqual(len({self.art(r) for r in same}), 4)
        windy = card.night_style(self.night(wind=11, gust=17))
        self.assertEqual(windy.label, "不宜")
        self.assertTrue(windy.wind)
        self.assertFalse(windy.rain or windy.fog or windy.snow or windy.cover)

    def test_sky_ignores_light_pollution_and_site_name_and_is_repeatable(self):
        report = self.night(20)
        a = self.art(dict(report, light=16.5))
        b = self.art(dict(report, light=21.9, place=dict(POINT, name="另一个观测点")))
        self.assertTrue(a == b == self.art(report))

    def test_dusk_fragment_and_unscored_hours_do_not_exaggerate_rain(self):
        report = self.night()
        report["night"] = (T + .95 * H, T + 3 * H, T + 6 * H)
        report["rows"][0] = self.night(100, rain=1)["rows"][0]
        report["rows"][1] = dict(time=T + H, score=None)
        style = card.night_style(report)
        self.assertFalse(style.rain)
        self.assertLess(style.cover, .02)

    def test_interactive_and_scheduled_queries_render_the_same_real_image(self):
        import base64
        from stargazing_bulletin import tonight_card

        report = self.night(75)
        with (
            patch.object(card, "forecast", return_value=report),
            patch.object(card, "night_clouds", return_value=None),
            patch("light_pollution.resolve", return_value=POINT),
            patch.object(card, "publish", return_value={}) as publish,
        ):
            card.stargazing_card(POINT["name"], "today", "preview", T)
            scheduled = tonight_card.invoke({**POINT, "at": int(T.timestamp() * 1000)})
        self.assertEqual(scheduled["grade"], s.grade(report["score"]))
        self.assertTrue(base64.b64decode(scheduled["image"]) == publish.call_args.args[2])


class StargazingTests(unittest.TestCase):
    def test_air_colors_follow_each_observing_curve_and_keep_missing_neutral(self):
        good, fair, poor = card.CONDITION_COLORS
        self.assertEqual(len({good, fair, poor, card.MUTED}), 4)
        for key, means in (("pm", (0, 35, 75)), ("aod", (0.05, 0.2, 0.4))):
            for value, color in zip(means, (good, fair, poor)):
                self.assertEqual(card.air_value({key: value}, key)[1], color)
            self.assertEqual(card.air_value(None, key), ("暂无预报", card.MUTED))
        self.assertEqual([card.condition_level(v) for v in (80, 55, 54)], [0, 1, 2])

        halves = [
            conditions_for([(49.5, 0.09, 6)], 0, 1),
            conditions_for([(33, 0.09, 6)], 0, 1),
        ]
        sections, _, _ = condition_rows(halves)
        colors = [(a[1], b[1]) for _, a, b in sections[1][1]]
        self.assertEqual(colors, [(poor, fair), (good, good)])

    def test_air_means_and_dominant_seeing_use_duration_and_keep_original_bins(self):
        # The 15 min edges together count less than the complete middle hour.
        samples = [(50, 0, 7), (2, 0.03, 4), (14, 0.18, 7)]
        half = conditions_for(samples, 0.75, 2.25)
        self.assertAlmostEqual(half["pm"], 12)
        self.assertAlmostEqual(half["aod"], 0.05)
        self.assertEqual(half["seeingRank"], 4)
        sections, shared, _ = condition_rows([half, half])
        values = {key: (a[0], b[0]) for _, rows in sections for key, a, b in rows}
        self.assertEqual(values["视宁度预报"], ("稳定  1–1.25″",) * 2)
        self.assertEqual(values["PM2.5"], ("12.0 μg/m³",) * 2)
        self.assertEqual(values["气溶胶光学厚度 AOD"], ("0.05",) * 2)
        self.assertNotIn("视宁度", "".join(shared))

    def test_missing_air_and_seeing_are_checked_independently_per_half(self):
        first = conditions_for(
            [(0, None, 3), (0, None, 6), (0, 0.2, 3), (None, 0.1, 6)], 0, 4
        )
        self.assertEqual(first["pm"], 0)
        self.assertIsNone(first["aod"])
        self.assertEqual(first["seeingRank"], 6)  # Conservative tie break.
        second = conditions_for([(None, 0, None), (2, 0, 2)], 0, 2)
        self.assertIsNone(second["pm"])
        self.assertEqual(second["aod"], 0)
        self.assertIsNone(second["seeingRank"])
        sections, _, _ = condition_rows([first, second])
        values = {key: (a[0], b[0]) for _, rows in sections for key, a, b in rows}
        self.assertEqual(values["视宁度预报"], ("一般  1.5–2″", "暂无预报"))
        self.assertEqual(values["PM2.5"], ("0.0 μg/m³", "暂无预报"))
        self.assertEqual(values["气溶胶光学厚度 AOD"], ("暂无预报", "0.00"))
        sections, _, _ = condition_rows([None, second])
        self.assertTrue(all(a[0] == "暂无预报" for _, a, _ in sections[1][1]))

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

    def test_astronomical_night_edges_geometric_sun_and_equal_halves(self):
        lat, lon = 28.1940284, 86.8261083
        night = s.astronomical_night(T - 7 * H, lat, lon)
        start, mid, end = night
        # Astronomy Engine 2.1.19 SearchAltitude(-18), 2026-12-14.
        self.assertLess(
            abs(
                (
                    start - datetime(2026, 12, 14, 20, 42, 12, tzinfo=s.TZ)
                ).total_seconds()
            ),
            5,
        )
        self.assertLess(
            abs((end - datetime(2026, 12, 15, 7, 32, 47, tzinfo=s.TZ)).total_seconds()),
            5,
        )
        self.assertLess(abs(((mid - start) - (end - mid)).total_seconds()), 0.001)
        for event in (start, end):
            self.assertAlmostEqual(s.solar_altitude(event, lat, lon), -18, places=3)
        self.assertLess(s.solar_altitude(mid, lat, lon), -18)
        self.assertGreater(s.solar_altitude(start - H / 60, lat, lon), -18)
        self.assertGreater(s.solar_altitude(end + H / 60, lat, lon), -18)
        hours = s.night_hours(night)
        self.assertEqual((hours[0].hour, hours[-1].hour), (20, 7))
        self.assertAlmostEqual(
            sum(s.overlap(t, start, end) for t in hours), (end - start) / H
        )
        for t in hours:
            self.assertAlmostEqual(
                s.overlap(t, start, mid) + s.overlap(t, mid, end),
                s.overlap(t, start, end),
            )
        self.assertEqual(s.astronomical_night(T + 6 * H, lat, lon), night)
        self.assertEqual(s.astronomical_night(T, lat, lon, "tomorrow")[0].day, 15)
        for m in (6, 12):
            self.assertIsNone(
                s.astronomical_night(
                    datetime(2026, m, 21, 12, tzinfo=s.TZ), 89, 116, "today"
                )
            )

    def test_short_edges_are_duration_weighted_and_never_recommend_the_past(self):
        rows = [
            {"time": T + i * H, "score": v} for i, v in enumerate((0, 90, 90, 90, 90))
        ]
        spans = (T + 0.75 * H, T + 2.5 * H, T + 4.25 * H)
        result = s.summarize(rows, spans, T + 1.5 * H)
        self.assertEqual(result["best"], (T + 1.5 * H, T + 3.5 * H))
        self.assertEqual(result["score"], 87)
        self.assertIsNone(s.summarize(rows, spans, T + 3 * H)["best"])
        self.assertEqual(s.summarize(rows, spans, T + 3 * H)["score"], result["score"])
        rows[0]["score"] = None
        self.assertIsNotNone(s.summarize(rows, spans)["score"])
        rows[1]["score"] = None
        self.assertIsNone(s.summarize(rows, spans)["score"])

    def test_averaging_uses_partial_integrals_not_maximum_or_snapshot(self):
        axis = [T + i * H for i in range(5)]
        frames = np.broadcast_to(np.arange(5)[:, None, None] * 25, (5, 4, 4)).copy()
        spans = (T + 0.5 * H, T + 2 * H, T + 3.5 * H)
        mean = cl.composite(frames, axis, spans)
        self.assertAlmostEqual(float(mean[0, 0, 0]), 31.25, places=4)
        self.assertAlmostEqual(float(mean[1, 0, 0]), 68.75, places=4)
        weights = cl.time_weights(axis, spans[0], spans[2])
        np.testing.assert_allclose(
            mean.mean(axis=0), np.tensordot(weights, frames, axes=(0, 0)), rtol=1e-6
        )
        with self.assertRaises(ValueError):
            cl.time_weights([T, T + H * 2], T, T + H * 2)
        with self.assertRaises(ValueError):
            cl.time_weights(axis, T - H, T + H)

    def test_cloud_grid_matches_animated_forecast_after_interpolation(self):
        from weather_video import forecast_map

        grid = np.array([[0, 25, 100], [98, 50, 95], [10, 75, 0]], dtype=np.float32)
        with Image.fromarray(grid) as raw, forecast_map("cloud_cover", raw) as video:
            with cl.heatmap(grid, video.width) as tile:
                np.testing.assert_array_equal(np.asarray(tile), np.asarray(video))

    def test_whole_night_maps_mean_percentage_before_coloring(self):
        from stargazing_card import xy
        from weather_video import forecast_rgb

        report = {"place": POINT, "night": (T, T + H, T + 2 * H)}
        halves = np.zeros((2, 8, 8), dtype=np.float32)
        halves[1] = 100
        png = whole_night(report, {"source": "IFS", "mean": halves})
        with Image.open(io.BytesIO(png)) as image:
            # Sample away from the distance rings and observation marker.
            color = tuple(forecast_rgb("cloud_cover", 50))
            self.assertEqual(image.getpixel(xy(110, 200)), color)

    def test_one_model_missing_cloud_map_and_nearest_roundoff(self):
        r = {
            "night": (T, T + H, T + 2 * H),
            "issued": T,
            "rows": [{"time": T}, {"time": T + H}],
            "place": POINT,
        }
        cube = np.full((3, cl.SIDE, cl.SIDE), 100.00001, dtype="float32")
        with patch.object(cl, "fetch_grid", side_effect=[cube, OSError("offline")]):
            result = cl.night_clouds(r)
        self.assertEqual(result["source"], "IFS")
        self.assertAlmostEqual(cl.square_mean(result["mean"][0]), 100)
        with patch.object(cl, "fetch_grid", side_effect=[cube, np.zeros_like(cube)]):
            two = cl.night_clouds(r)
        np.testing.assert_allclose(two["mean"], 65)
        with patch.object(cl, "fetch_grid", side_effect=OSError("offline")):
            self.assertIsNone(cl.night_clouds(r))
        with self.assertRaisesRegex(ValueError, "STAR_CLOUD_MAP"):
            whole_night(r, None)
        with Image.open(io.BytesIO(whole_night(r, result))) as image:
            self.assertEqual(image.width, 1560)
            image.verify()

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
        at = {r["time"]: r["score"] for r in reports[0]["rows"]}
        # The partial first hour now includes precipitation ending at 19:00.
        self.assertEqual(at[T - H], 0)
        self.assertEqual(at[T], 100)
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
        for command in ("发 观星云图 珠峰大本营", "珠峰大本营的观星云图"):
            self.assertEqual(
                parse(command, T.date()),
                ("stargazing_image", {"city": "珠峰大本营", "view": "clouds"}),
            )
