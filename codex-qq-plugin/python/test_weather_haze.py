"""Exercise the existing LangChain tool with calendar-aligned forecast fields."""
import unittest

from outdoor_index import outdoor_index


def sample(hour, **extra):
    return dict(dict(time=f"2026-12-24T{hour:02}:00:00+08:00", cloud=30, wind=2, gust=3,
                     pm25=70, code=1, rain=0, precipitationMm=0, snowfallCm=0,
                     visibilityM=4100, humidityPct=62, pm10=93, aod=.28, dust=2), **extra)


def report(slots=range(6, 18), day=1, hazards=None, **fields):
    return outdoor_index.invoke(dict(date="2026-12-24", daily_weather_code=day,
                                    hours=[sample(h, **fields) for h in slots], red_hazards=hazards or []))


class HazeTests(unittest.TestCase):
    def test_sustained_particulates_and_visibility_set_the_same_card_grade(self):
        for vis, pm, aod, level in [
            (16000, 9, .06, 0), (11000, 74, .25, 0), (11000, 85, .12, 0),
            (12000, 75, .2, 1), (17000, 175, .4, 1), (12000, 150, .4, 2),
            (9200, 70, .25, 1), (9200, 75, .25, 2), (9200, 150, .55, 3)
        ]:
            with self.subTest(vis=vis, pm=pm):
                result = report(visibilityM=vis, pm25=pm, aod=aod, pm10=pm * 1.2)
                self.assertEqual(result["hazeLevel"], level)
        # A single spike cannot turn a clear day into a haze day.
        rows = [sample(h, pm25=170 if h == 12 else 15, pm10=None, visibilityM=14000) for h in range(6, 18)]
        out = outdoor_index.invoke(dict(date="2026-12-24", daily_weather_code=1, hours=rows))
        self.assertEqual(out["hazeLevel"], 0)
        self.assertNotIn("crystalSky", out)

    def test_crystal_requires_full_day_of_clean_air_and_very_little_cloud(self):
        sky = dict(visibilityM=15000, pm25=10, cloud=10, aod=.1, dust=1, pm10=13)
        for code in [0, 1]:
            out = report(day=code, code=code, **sky)
            self.assertIs(out["crystalSky"], True)
            self.assertEqual(out["hazeLevel"], 0)
        for diff in (dict(pm25=10.1), dict(cloud=10.1), dict(cloud=None), dict(code=2),
                     dict(day=2), dict(humidityPct=80), dict(precipitationMm=.1),
                     dict(aod=.18), dict(dust=12), dict(visibilityM=14999)):
            with self.subTest(diff=diff):
                self.assertNotIn("crystalSky", report(**{**sky, **diff}))
        self.assertNotIn("crystalSky", report(range(6, 17), **sky))
        self.assertNotIn("hazeLevel", report(day=45, code=45, **sky))
        self.assertNotIn("hazeLevel", report(**{**sky, "visibilityM": None}))
        for change in (dict(cloud=21), dict(pm25=16), dict(humidityPct=None)):
            rows = [sample(h, **{**sky, "pm25":4, "cloud":1}) for h in range(6, 18)]
            rows[0] = rows[0] | change
            out = outdoor_index.invoke(dict(date="2026-12-24", daily_weather_code=1, hours=rows))
            self.assertNotIn("crystalSky", out)

    def test_cams_particle_ratios_use_their_own_fine_fraction(self):
        fields = dict(visibilityM=7480, pm25=85.8, camsPm25=169, pm10=176.5, aod=1.04, dust=2)
        self.assertEqual(report(**fields)["hazeLevel"], 2)
        self.assertNotIn("hazeLevel", report(**{**fields, "pm10":380}))

    def test_opacity_never_changes_scores(self):
        clear = report(visibilityM=None)
        self.assertNotIn("hazeLevel", clear)
        for m, level in [(9999,1), (5000,1), (4999,2), (3000,2), (2999,3)]:
            out = report(visibilityM=m)
            self.assertEqual(out.pop("hazeLevel"), level)
            self.assertEqual(out, clear)

    def test_no_layer_for_moisture_dust_precipitation_or_missing_inputs(self):
        self.assertEqual(report(visibilityM=10000)["hazeLevel"], 0)
        for values in (dict(humidityPct=80), dict(humidityPct=None),
                       dict(visibilityM=0), dict(pm25=34), dict(pm25=None), dict(code=None),
                       dict(code=45), dict(code=61), dict(precipitationMm=.1), dict(precipitationMm=None),
                       dict(rain=.3), dict(snowfallCm=.1), dict(pm10=199), dict(aod=.05),
                       dict(dust=40), dict(hazards=["沙尘暴"])):
            with self.subTest(values=values):
                self.assertNotIn("hazeLevel", report(**values))
        for daily in (None, 45, 48, 51, 61, 67, 71, 95):
            self.assertNotIn("hazeLevel", report(day=daily))

    def test_haze_has_to_persist_during_the_first_day(self):
        for hours in ([6,7,9], [3,4,5], [16,17,18], [19,20,21], [8,9]):
            self.assertNotIn("hazeLevel", report(hours))
        self.assertEqual(report([7,8,9], pm10=None, aod=None, dust=None)["hazeLevel"], 2)
        for code in range(4):
            self.assertEqual(report(day=code, code=code)["hazeLevel"], 2)
        mixed=[sample(h, visibilityM=v) for h,v in enumerate([8000,4400,2000,3200,8400],start=10)]
        result=outdoor_index.invoke(dict(date="2026-12-24",hours=mixed,daily_weather_code=0))
        self.assertEqual(result["hazeLevel"],2)
