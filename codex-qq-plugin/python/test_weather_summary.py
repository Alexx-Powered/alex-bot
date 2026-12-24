import unittest
from weather_summary import weather_summary


class WeatherSummaryTests(unittest.TestCase):
    def test_all_artwork_families_and_severity_labels(self):
        expected = {
            "sunny": [0], "mostly-sunny": [1], "partly-cloudy": [2], "overcast": [3],
            "fog": [45, 48], "drizzle": [51, 53, 55], "freezing-rain": [56, 57, 66, 67],
            "light-rain": [61], "moderate-rain": [63], "heavy-rain": [65],
            "showers": [80, 81], "heavy-showers": [82],
            "light-snow": [71, 77], "snow": [73], "heavy-snow": [75], "snow-showers": [85, 86],
            "thunderstorm": [95], "severe-thunderstorm": [96, 97, 99],
        }
        codes = {}
        for key, group in expected.items():
            for code in group:
                row = weather_summary.invoke({"date": "2026-11-04", "code": code})
                self.assertEqual((row["date"], row["code"], row["icon"]), ("2026-11-04", code, key))
                codes[code] = row["label"]
        self.assertEqual((len(expected), len(codes)), (18, 29))
        self.assertEqual([codes[n] for n in (0,1,2,3,45,48,51,61,63,65,66,71,73,75,80,82,85,95,96,97)],
                         ["晴","少云","晴间多云","阴","雾","雾凇","毛毛雨","小雨","中雨","大雨","冻雨",
                          "小雪","中雪","大雪","阵雨","强阵雨","阵雪","雷阵雨","强雷暴","强雷暴"])

    def test_missing_or_unsupported_code_never_becomes_sunny(self):
        for code in [None,-1,4,100]:
            result=weather_summary.invoke({"date":"2026-11-04","code":code})
            self.assertIsNone(result["icon"])
            self.assertIsNone(result["code"])

    def test_strict_public_data_only(self):
        for packet in [{"date":"2026-11-04","code":True},{"date":"2026-11-04","code":"0"},
                       {"date":"2026-02-30","code":0},{"date":"20261104","code":0},
                       {"date":"2026-11-04","code":0,"pm25":300},
                       {"date":"2026-11-04","code":0,"path":"/tmp/image"}]:
            with self.subTest(packet=packet),self.assertRaises(Exception):
                weather_summary.invoke(packet)


if __name__=="__main__":unittest.main()
