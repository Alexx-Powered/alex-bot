"""Offline checks of lunar geometry, dark-time advice and the real image pipeline."""
import base64
import io
import itertools
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

from PIL import Image
from sky_mark import sunrise
import stargazing_art as art
import stargazing_card as card
import stargazing_data as data
import stargazing_moon as moon
import stargazing_score as s
from stargazing_bulletin import tonight_card

SITE = dict(name="北京", latitude=39.9042, longitude=116.4074)
H = s.H
M = timedelta(minutes=1)


def date(day, month=12):
    return datetime(2026, month, day, 7, 30, tzinfo=s.TZ)


def plan(day, lat=SITE["latitude"], lon=SITE["longitude"], month=12):
    bounds = s.astronomical_night(date(day, month), lat, lon, "today")
    return bounds, moon.lunar_night(lat, lon, bounds)


def report(day, values=None, now=None, place=SITE):
    bounds, lunar = plan(day, place["latitude"], place["longitude"])
    hours = s.night_hours(bounds)
    values = [90] * len(hours) if values is None else values
    assert len(values) == len(hours)
    rows = [
        dict(time=t, score=value, missing=[], met=dict(rain=0, codes=[0], vis=50),
             cloud=dict(total=2, risk=4), transparency=95, reason=None)
        for t, value in zip(hours, values)
    ]
    result = s.summarize(rows, bounds, now)
    result.update(night=bounds, issued=now or date(day), place=place,
                  halves=[dict(score=90, wet=False, risk=4) for _ in range(2)])
    moon.adjust(result, lunar)
    return result


def clear(grid, times, now):
    raw = dict(
        visibility=50000, wind_speed_10m=1, wind_gusts_10m=2,
        precipitation=0, precipitation_probability=0, weather_code=0,
        relative_humidity_2m=55, temperature_2m=14, dew_point_2m=6,
        wind_direction_700hPa=50, wind_speed_700hPa=1, surface_pressure=950,
    )
    air = {t: dict(aerosol_optical_depth=.03, pm2_5=4) for t in times}
    models = {name: [{t: (10, 0, 0, 0) for t in times} for _ in grid] for name in s.MODELS}
    return {t: raw for t in times}, air, {t: 1 for t in times}, models


class LunarGeometry(unittest.TestCase):
    def test_published_scattering_table_2(self):
        # Krisciunas & Schaefer 1991, Table 2, zenith column, lunar altitude 30°.
        self.assertEqual([round(moon.scattered(a, 30, 90, 60))
                          for a in (30, 60, 90, 120)], [530, 247, 99, 29])
        self.assertEqual(moon.fraction_lost(0, -3, 160), 0)
        self.assertEqual(moon.fraction_lost(0, 0, 220), 0)
        self.assertLess(moon.fraction_lost(40, 1, 30), moon.fraction_lost(40, 45, 30))
        self.assertLess(moon.fraction_lost(140, 45, 30), moon.fraction_lost(80, 45, 30))
        self.assertLessEqual(moon.fraction_lost(0, 85, 180), .55)

    def test_phase_orientation_and_wrap(self):
        self.assertEqual([moon.phase_name(t) for t in range(0, 360, 45)],
                         ["新月", "蛾眉月", "上弦月", "盈凸月", "满月", "亏凸月", "下弦月", "残月"])
        self.assertEqual(moon.phase_name(359), "新月")
        self.assertTrue(plan(17)[1]["waxing"])
        self.assertFalse(plan(30)[1]["waxing"])

    def test_cross_day_calendar_beijing(self):
        # 2026-12 published Beijing calendar, local apparent horizon ±2 min.
        for day, expected, name in [(17, 38, "月落"), (30, 22, "月出")]:
            b, q = plan(day)
            self.assertEqual(len(q["events"]), 1)
            t, action = q["events"][0]
            self.assertEqual(action, name)
            self.assertLess(abs(t - date(day + 1).replace(hour=0, minute=expected)), 2*M)
            self.assertEqual(q["dark"], [(t, b[2])] if day == 17 else [(b[0], t)])
            self.assertTrue(.48 < q["lit"] < .56)
            self.assertEqual(q["parts"][0]["time"], b[0])
            self.assertEqual(q["parts"][-1]["end"], b[2])
            for a, c in itertools.pairwise(q["parts"]):
                self.assertEqual(a["end"], c["time"])
                self.assertLessEqual(a["end"] - a["time"], 10*M)
                if not a["up"]:
                    self.assertEqual(a["loss"], 0)

    def test_always_above_and_always_below_are_distinct(self):
        for lat, lon in [(40, 116), (75, 120)]:
            for day, up in [(9, False), (24, True)]:
                b, q = plan(day, lat, lon)
                self.assertEqual(q["events"], [])
                self.assertEqual(q["dark"], [] if up else [(b[0], b[2])])
                self.assertEqual([p["up"] for p in q["parts"]], [up]*len(q["parts"]))
                self.assertEqual(q["halves"] == [None, None], not up)

    def test_rise_and_set_both_within_long_night(self):
        b, q = plan(15, 80, 116)
        self.assertEqual([n for _, n in q["events"]], ["月出", "月落"])
        rise, setting = [t for t, _ in q["events"]]
        self.assertLess(setting - rise, H)
        self.assertEqual(q["dark"], [(b[0], rise), (setting, b[2])])
        b, q = plan(23, 85, 116, month=1)
        self.assertEqual([n for _, n in q["events"]], ["月落", "月出"])
        setting, rise = [t for t, _ in q["events"]]
        self.assertEqual(q["dark"], [(setting, rise)])

    def test_eclipse_is_not_moonset(self):
        _, q = plan(3, month=3)
        self.assertTrue(q["eclipse"])
        self.assertFalse(q["dark"])
        self.assertTrue(any(p["up"] and not p["loss"] for p in q["parts"]))
        self.assertTrue(any(p["loss"] > .35 for p in q["parts"]))

    def test_failures_do_not_claim_a_dark_sky(self):
        with patch.object(moon, "ae", None):
            self.assertIsNone(plan(24)[1])
        with patch.object(moon, "_position", side_effect=ArithmeticError):
            r = report(24)
        self.assertIsNone(r["moon"])
        self.assertEqual(r["score"], 90)
        self.assertIn("仅评估天气", card.moon_hint(r))


class MoonScores(unittest.TestCase):
    def test_new_moon_retains_the_original_result(self):
        r = report(9)
        self.assertEqual((r["score"], r["best"]), (r["weatherScore"], r["weatherBest"]))
        self.assertEqual(r["score"], 90)

    def test_opposite_quarters_select_opposite_halves(self):
        a, b = report(17), report(30)
        self.assertEqual(a["best"][0], a["moon"]["events"][0][0])
        self.assertEqual(b["best"][0], b["night"][0])
        self.assertLessEqual(b["best"][1], b["moon"]["events"][0][0])
        for r in (a, b):
            self.assertEqual(r["best"][1] - r["best"][0], 2*H)
            self.assertLess(r["score"], r["weatherScore"])
        self.assertLess(a["halves"][0]["score"], a["halves"][1]["score"])
        self.assertGreater(b["halves"][0]["score"], b["halves"][1]["score"])

    def test_moonlight_cannot_override_bad_weather_or_fill_a_gap(self):
        n = len(s.night_hours(plan(17)[0]))
        r = report(17, [90]*4 + [0]*(n-4))
        self.assertLessEqual(r["best"][1], r["moon"]["events"][0][0])
        self.assertEqual(r["rows"][-1]["observingScore"], 0)
        self.assertIsNone(report(17, [0]*n)["best"])
        gap = report(17, [90, None, 90]+[0]*(n-3))
        self.assertIsNone(gap["rows"][1]["observingScore"])
        self.assertIsNone(gap["best"])
        sparse = report(17, [90]*2+[None]*(n-2))
        self.assertIsNone(sparse["score"])

    def test_10_minute_dip_blocks_an_otherwise_high_average(self):
        t = date(14)
        profile = [dict(time=t+10*i*M, end=t+10*(i+1)*M, score=90 if i != 6 else 59)
                   for i in range(12)]
        self.assertIsNone(s.summarize(profile)["best"])
        profile[6]["score"] = 60
        self.assertEqual(s.summarize(profile)["best"], (t, t + 2*H))

    def test_late_requests_cannot_recommend_elapsed_time(self):
        earlier = report(30)
        now = earlier["best"][1] + 17*M + timedelta(seconds=1)
        later = report(30, now=now.astimezone(UTC))
        self.assertGreaterEqual(later["best"][0], now)
        self.assertEqual(later["score"], earlier["score"])
        late = report(30, now=earlier["night"][2]-119*M)
        self.assertIsNone(late["best"])
        self.assertFalse(card.moon_limited(late))

    def test_kunming_saved_weather_moves_toward_moonset(self):
        values = [78, 80, 80, 80, 79, 77, 74, 72, 69, 64, 57, 39]
        r = report(14, values, place=dict(latitude=24.8815, longitude=102.8337))
        self.assertEqual((r["weatherScore"],r["score"]),(77,75))
        self.assertEqual(card.clock(r["weatherBest"][0]), "20:00")
        self.assertEqual(tuple(map(card.clock,r["best"])), ("22:00","00:00"))
        self.assertIn("22:51", card.moon_hint(r))
        self.assertEqual([row["score"] for row in r["rows"]], values)

    def test_full_moon_attenuates_stars_without_fake_clouds(self):
        r = report(24)
        style = art.night_style(r)
        self.assertEqual(r["score"], 49)
        self.assertTrue(card.moon_limited(r))
        self.assertEqual((style.label, style.weather), ("较差", "极佳"))
        canvas = card.Canvas(285)
        try:
            with patch.object(art, "_overcast") as cloudy, patch.object(art, "_broken_clouds") as broken, \
                 patch.object(art, "_moon", wraps=art._moon) as disk:
                card.overview(canvas, r)
                cloudy.assert_not_called()
                broken.assert_not_called()
                disk.assert_called_once()
        finally:
            canvas.image.close()

    def test_degraded_card_keeps_weather_without_claiming_an_absent_moon(self):
        with patch.object(data, "get_sources", clear), patch.object(data, "sky_brightness", return_value=None), \
             patch.object(data, "lunar_night", return_value=None):
            r = data.forecast(SITE, date(24), "today")
        self.assertEqual(r["score"], 90)
        self.assertEqual(r["best"], r["weatherBest"])
        with patch.object(card.Canvas, "tx", autospec=True) as labels:
            self.assertTrue(card.render(r).startswith(b"\x89PNG"))
            words = " ".join(str(call.args[3]) for call in labels.call_args_list)
            self.assertIn("仅评估天气", words)
            self.assertNotIn("无月", words)

    def test_short_moonless_period_can_be_part_of_a_good_two_hour_window(self):
        r = report(20)
        a, b = r["moon"]["dark"][0]
        self.assertLess(b - a, 2 * H)
        self.assertLess(r["best"][0], a)
        self.assertEqual(r["best"][1], b)
        self.assertNotIn("无月光干扰", card.moon_hint(r))

    def assert_brand(self, blob, x, y):
        size = card.xy(27, 27)
        box = card.xy(x - 1, y - 14, x + 26, y + 13)
        with Image.open(io.BytesIO(blob)) as actual, Image.new("RGB", size, card.BG) as expected:
            sunrise(expected, 0, 0, 27, card.S)
            self.assertTrue(actual.crop(box).tobytes() == expected.tobytes())
            self.assertEqual(actual.width, 1560)

    def test_whole_night_clouds_share_the_header_mark(self):
        import numpy as np

        grid = dict(mean=np.zeros((2, 16, 16), dtype=np.float32), source="IFS")
        self.assert_brand(card.whole_night(report(17), grid), 22, 25)

    def test_manual_and_langchain_bulletin_agree_after_real_scoring(self):
        now = date(24)
        with patch.object(data, "get_sources", clear), patch.object(data, "sky_brightness", return_value=None), \
             patch.object(card, "night_clouds", return_value=None), patch("light_pollution.resolve", return_value=SITE), \
             patch.object(card, "publish", side_effect=lambda key, ext, blob: {"png":blob}):
            first = card.stargazing_card("北京", "today", "check", now)
            second = tonight_card.invoke(dict(**SITE, at=int(now.timestamp()*1000)))
        self.assertEqual((second["score"],second["grade"]), (49,"较差"))
        self.assert_brand(first["png"], 18, 22)
        self.assertTrue(first["png"] == base64.b64decode(second["image"]))
