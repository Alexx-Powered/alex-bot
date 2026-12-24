"""Offline checks on actual layout inputs, without contacting any forecast providers."""
import unittest
from unittest.mock import patch
from PIL import Image
from sky_mark import sunrise
import weather_video
import stargazing_card


class ArtworkReview(unittest.TestCase):
    def test_sun_joins_the_first_crest_but_not_the_lower_wave(self):
        with Image.new("RGBA", (360, 360)) as image:
            sunrise(image, 0, 0, 360)
            for k in range(5, 16):
                t, s = k/20, 1-k/20
                x = round(10*(3*s**3 + 39*s*s*t + 63*s*t*t + 33*t**3))
                y = round(10*(20*s**3 + 45*s*s*t + 78*s*t*t + 19*t**3))
                self.assertEqual(image.getpixel((x, y-23)), (238, 159, 73, 255))
                self.assertEqual(image.getpixel((x, y)), (50, 153, 136, 255))
                self.assertEqual(image.getpixel((x, y+30))[3], 0)
                self.assertEqual(image.getpixel((x, y+60)), (50, 153, 136, 255))
                self.assertTrue(all(image.getpixel((x, y-j))[3] == 255 for j in range(31)))

    def test_legend_floats_over_an_unchanged_full_square(self):
        for layer in weather_video.LABELS:
            with self.subTest(layer=layer), patch.object(weather_video,'OUTPUT_SIZE',720), \
                    patch.object(weather_video,'map_overlay',return_value=Image.new('RGBA',(720,720))):
                with weather_video.static_overlay(layer,'华北',{'members':['11']},[0,3600]) as overlay:
                    self.assertEqual(overlay.size,(720,720))
                    self.assertIsNone(overlay.crop((0,155,720,510)).getbbox())
                    for x,y in ((0,0),(719,0),(0,719),(719,719)):
                        self.assertLess(overlay.getpixel((x,y))[3],255)
                    if layer!='cloud':
                        self.assertGreater(overlay.getpixel((340,558))[3],overlay.getpixel((1,558))[3])

    def test_all_weather_layers_keep_the_mark_and_inset_footer(self):
        for layer in weather_video.LABELS:
            with self.subTest(layer=layer), patch.object(weather_video,'OUTPUT_SIZE',720), \
                 patch.object(weather_video,'map_overlay',return_value=Image.new('RGBA',(720,720))):
                with weather_video.static_overlay(layer,'华北',{'members':['11']},[0,3600]) as im:
                    self.assertEqual(im.getpixel((53,35))[:3],(238,159,73))
                    self.assertGreater(im.getpixel((340,680))[3],im.getpixel((1,680))[3])
                    self.assertGreater(im.getpixel((340,681))[3],im.getpixel((719,681))[3])
                    self.assertLess(im.getpixel((340,714))[3],100)

    def test_light_is_separate_and_before_observing_conditions(self):
        order=[]
        def block(label):
            def record(c,top,*_):
                order.append((label,top))
                return top+42
            return record
        from datetime import datetime
        with patch.object(stargazing_card,'condition_rows',return_value=([],[],100)), \
             patch.object(stargazing_card,'overview'),patch.object(stargazing_card,'timeline',block('time')), \
             patch.object(stargazing_card,'cloud_card',block('clouds')), \
             patch.object(stargazing_card,'light_card',block('light')),patch.object(stargazing_card,'details',block('conditions')):
            stargazing_card.render({'halves':[], 'light':None, 'issued':datetime(2026,12,24)})
        self.assertEqual([k for k,_ in order],['time','clouds','light','conditions'])
        self.assertEqual(order[-1][1]-order[-2][1],42)
