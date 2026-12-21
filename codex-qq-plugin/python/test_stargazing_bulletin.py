"""Offline tests for the restricted morning tool. No geocoding or QQ I/O."""
import base64
import unittest
from datetime import datetime
from unittest.mock import patch

from pydantic import ValidationError
from stargazing_bulletin import tonight_card, TZ
from stargazing_score import astronomical_night


class MorningStars(unittest.TestCase):
    def setUp(self):
        self.when = datetime(2026, 12, 21, 4, 25, tzinfo=TZ)
        self.request = dict(name="北京", latitude=39.9042, longitude=116.4074,
                            at=int(self.when.timestamp()*1000))

    def test_pre_dawn_uses_tonight_and_even_zero_is_rendered(self):
        night = astronomical_night(self.when, 39.9042, 116.4074, "today")
        report = {"score": 0, "night": night}
        with patch("stargazing_card.forecast", return_value=report) as fetch, \
                patch("stargazing_card.night_clouds", return_value=None), \
                patch("stargazing_card.render", return_value=b"png") as render:
            out = tonight_card.invoke(self.request)
        self.assertEqual(fetch.call_args.args[2], "today")
        self.assertEqual(out["date"], "2026-12-21")
        self.assertTrue(out["dusk"].startswith("2026-12-21T"))
        self.assertTrue(out["dawn"].startswith("2026-12-22T"))
        self.assertEqual((out["score"], out["grade"]), (0, "不宜"))
        self.assertEqual(base64.b64decode(out["image"]), b"png")
        render.assert_called_once_with(report, None)

    def test_missing_score_is_not_a_zero_score(self):
        with patch("stargazing_card.forecast", return_value={"score": None}), \
                patch("stargazing_card.render") as render:
            with self.assertRaisesRegex(ValueError, "STAR_NO_DATA"):
                tonight_card.invoke(self.request)
            render.assert_not_called()

    def test_rejects_unknown_fields_and_impossible_coordinates(self):
        for extra in ({"target": "unknown"}, {"path": "../"}, {"minimum": 0}, {"latitude": 91},
                      {"longitude": float("inf")}, {"at": -1}):
            with self.assertRaises(ValidationError):
                tonight_card.invoke(dict(self.request, **extra))
