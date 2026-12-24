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
    def test_opacity_never_changes_scores(self):
        clear = report(visibilityM=None)
        self.assertNotIn("hazeLevel", clear)
        for m, level in [(9999,1), (5000,1), (4999,2), (3000,2), (2999,3)]:
            out = report(visibilityM=m)
            self.assertEqual(out.pop("hazeLevel"), level)
            self.assertEqual(out, clear)

    def test_no_layer_for_moisture_dust_precipitation_or_missing_inputs(self):
        for values in (dict(humidityPct=80), dict(humidityPct=None), dict(visibilityM=10000),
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
