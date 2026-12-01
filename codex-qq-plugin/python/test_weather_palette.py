import hashlib
import unittest

import numpy as np

from weather_palette import CLOUD_COVER, PM25, TEMPERATURE, WIND, Palette


class WeatherPaletteTests(unittest.TestCase):
    def test_full_rgba_tables_match_windy_web_default_output(self):
        # Reference bytes are the RGBA lookup textures in Windy.com 51.4.4.ind.c444.
        for palette, count, digest in (
            (WIND, 2048, '8dc818fda9788ddc6cbc5dc99c5593c8c347781840a83238a0d7f62df9a1e92f'),
            (TEMPERATURE, 2048, '20905f1b86ce203095fe3b8e6e9d1005e2e5462ae339c89aeb95292d6859cc81'),
            (PM25, 4096, '7f0c5817a7d36a284432765f0fa7c584b03ff692e10955395f2be8adc67c4eb9'),
            (CLOUD_COVER, 800, '215522a699f67a147a98978dc02de1234e9207dfaa905b3eee9c95c977d12ff8'),
        ):
            with self.subTest(digest=digest):
                table = palette.table()
                self.assertEqual(table.shape, (count, 4))
                self.assertEqual(hashlib.sha256(table.tobytes()).hexdigest(), digest)

    def test_temperatures_in_kelvin_include_freezing_transition(self):
        values = np.array([-75, -10, 0, 1, 20, 30, 50]) + 273.15
        expected = [(115,70,105), (120,199,191), (93,134,199), (68,127,98),
                    (236,181,5), (231,83,25), (71,14,0)]
        np.testing.assert_array_equal(TEMPERATURE.rgba(values)[:, :3], expected)

    def test_pm25_mass_concentration_clamps_at_upper_endpoint(self):
        values = [0, 10, 12.5, 100, 245, 300, 1000]
        expected = [(0,102,152), (125,182,210), (148,183,200), (221,127,61),
                    (138,34,10), (75,12,0), (75,12,0)]
        np.testing.assert_array_equal(PM25.rgba(values)[:, :3], expected)

    def test_cloud_cover_in_percent(self):
        np.testing.assert_array_equal(CLOUD_COVER.rgba([0, 25, 50, 75, 100]), [
            (147,131,70,255), (126,118,88,255), (117,117,117,255),
            (147,152,152,255), (214,214,206,255)])

    def test_transparency_and_missing_values(self):
        scale = Palette(((0, (0,0,0,0)), (1, (255,255,255,255))), 3, opaque=False)
        np.testing.assert_array_equal(scale.table()[:, 3], [0, 128, 255])
        np.testing.assert_array_equal(scale.rgba(np.nan), [128,128,128,255])
        np.testing.assert_array_equal(scale.rgba([0, np.nan])[:, 3], [0, 255])
