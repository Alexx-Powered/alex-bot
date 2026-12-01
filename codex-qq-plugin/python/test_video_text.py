import os
from pathlib import Path
import unittest
from unittest.mock import patch

from PIL import Image, ImageDraw

from video_text import _face, _font, _glyph, _missing_glyph, _runs, draw_video_text, video_text_width


class VideoTextTests(unittest.TestCase):
    def test_legend_clock_and_attribution_have_glyphs(self):
        text = '北京时间 12.02 03:00–04:00 → 05:00 μg/m³ °C 降水相态 来源 更新于 自然资源部监制《中国地图》'
        for bold in (False, True):
            with self.subTest(bold=bold):
                for part, face in _runs(text, None, bold):
                    for c in set(part.strip()) - {' '}:
                        self.assertNotEqual(_glyph(face, c), _missing_glyph(face), c)
        noto = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
        if Path(noto).is_file():
            self.assertTrue(_font(_face(noto), 18).getname()[0].endswith(' SC'))

    def test_latin_only_override_falls_back_before_drawing_and_measuring(self):
        latin = next((p for p in ('C:/Windows/Fonts/arial.ttf',
                      '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf') if Path(p).is_file()), None)
        if not latin:
            self.skipTest('no installed Latin control font')
        self.assertEqual(_glyph(_face(latin), '北'), _missing_glyph(_face(latin)))
        with patch.dict(os.environ, QQ_FONT_REGULAR=latin):
            text = '北京时间 · PM2.5 μg/m³'
            (part, face), = _runs(text, latin, False)
            self.assertEqual(part, text)
            self.assertNotEqual(face[0], latin)
            self.assertNotEqual(_glyph(face, '北'), _missing_glyph(face))
            with Image.new('L', (500, 52)) as output, Image.new('L', (500, 52)) as reference:
                draw = ImageDraw.Draw(output)
                draw_video_text(draw, (4,40), text, 23, anchor='ls', fill=255)
                expected = ImageDraw.Draw(reference)
                font = _font(face,23)
                expected.text((4,40), text, font=font, anchor='ls', fill=255)
                self.assertEqual(video_text_width(draw,text,23), expected.textlength(text,font=font))
                self.assertEqual(output.tobytes(), reference.tobytes())

    def test_split_face_measurement_matches_baseline_render(self):
        text = '北京 μg/m³'
        face = _runs(text, None, False)[0][1]
        with patch('video_text._runs', return_value=(('北京 ',face),('μg/m³',face))):
            with Image.new('L',(400,60)) as output, Image.new('L',(400,60)) as expected:
                draw = ImageDraw.Draw(output)
                draw_video_text(draw, (7,40), text, 22, anchor='ls', fill=255)
                font = _font(face,22)
                pen = ImageDraw.Draw(expected)
                x = 7
                for part in ('北京 ','μg/m³'):
                    pen.text((x,40), part, font=font, anchor='ls', fill=255)
                    x += pen.textlength(part, font=font)
                self.assertEqual(video_text_width(draw,text,22),x-7)
                self.assertEqual(output.tobytes(),expected.tobytes())
