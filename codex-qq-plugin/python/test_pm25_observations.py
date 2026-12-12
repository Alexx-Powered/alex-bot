import unittest
from datetime import datetime
from unittest.mock import patch

from pm25_observations import hourly_maxima, observations, station_ids

START = datetime.fromisoformat("2026-12-12T00:00:00+08:00")
NOW = START.replace(hour=15)
CSV = b"""date,hour,type,1001A,3674A,1007A,1015A
20261212,13,PM2.5,99,80,71,201
20261212,14,PM2.5,79,81,76,202
20261212,15,PM2.5_24h,500,500,500,500
20261212,16,PM2.5,220,230,231,240
20261211,14,PM2.5,500,500,500,500
"""


class ObservationTests(unittest.TestCase):
    def test_beijing_each_hour_not_daily_peak_or_neighbor(self):
        for ident in ("beijing", "qweather-101010100"):
            codes = station_ids({"id": ident})
            self.assertEqual(hourly_maxima(CSV, codes, START, NOW), {13: 99, 14: 81})

    def test_district_and_geocoder_do_not_expand_to_municipality(self):
        for place in ({"id": "qweather-101010200"}, {"id": "amap-geo123", "name": "北京市海淀区"}):
            self.assertEqual(hourly_maxima(CSV, station_ids(place), START, NOW), {13: 71, 14: 76})
        self.assertNotIn("1005A", station_ids({"id": "qweather-101060110"}))
        self.assertIn("1005A", station_ids({"id": "qweather-101010300"}))
        self.assertEqual(station_ids({"id": "guangzhou"}), station_ids({"id": "qweather-101280101"}))

    def test_invalid_missing_stale_and_zero(self):
        codes = station_ids({"id": "beijing"})
        raw = CSV.splitlines()[0] + b"\n20261212,14,PM2.5,-1,5001,0,202\n20261212,15,PM2.5,NaN,,inf,204"
        self.assertEqual(hourly_maxima(raw, codes, START, NOW), {14: 0})
        self.assertEqual(hourly_maxima(raw, codes, START, NOW.replace(hour=18)), {})
        self.assertEqual(hourly_maxima(raw, (), START, NOW), {})

    @patch("pm25_observations.urlopen", side_effect=TimeoutError)
    def test_unknown_point_other_date_and_missing_source(self, fetch):
        self.assertEqual(observations({"id": "landmark-x", "name": "北京"}, START, NOW), {})
        self.assertEqual(observations({"id": "beijing"}, START, NOW.replace(day=13)), {})
        fetch.assert_not_called()
        self.assertEqual(observations({"id": "beijing"}, START, NOW), {})
        self.assertEqual(fetch.call_count, 1)
