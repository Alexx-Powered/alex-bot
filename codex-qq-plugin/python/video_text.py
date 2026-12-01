"""Weather-video captions with glyph coverage checked in the installed fonts."""
import os
from functools import lru_cache
from itertools import groupby
from pathlib import Path

from PIL import ImageFont


@lru_cache(maxsize=40)
def _font(face, size):
    path, index = face
    return ImageFont.truetype(path, size, index=index)


@lru_cache(maxsize=24)
def _face(path):
    first = (path, 0)
    family, _ = _font(first, 24).getname()
    if path.lower().endswith('.ttc') and 'Noto Sans CJK' in family and not family.endswith(' SC'):
        # Noto's pan-CJK collection defaults to Japanese even on a Chinese system.
        for index in range(1, 10):
            try:
                if _font((path, index), 24).getname()[0].endswith(' SC'):
                    return path, index
            except OSError:
                break
    return first


@lru_cache(maxsize=8)
def _paths(configured, bold):
    weight = 'Bold' if bold else 'Regular'
    paths = [configured, 'C:/Windows/Fonts/msyhbd.ttc' if bold else 'C:/Windows/Fonts/msyh.ttc',
             f'/usr/share/fonts/opentype/noto/NotoSansCJK-{weight}.ttc',
             'C:/Windows/Fonts/NotoSansSC-VF.ttf', '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
             f'C:/Windows/Fonts/NotoSans-{weight}.ttf',
             '/usr/share/fonts/truetype/dejavu/DejaVuSans'+('-Bold' if bold else '')+'.ttf']
    return tuple(dict.fromkeys(p for p in paths if p and Path(p).is_file()))


def _glyph(face, char):
    mask = _font(face, 24).getmask(char)
    return mask.size, bytes(mask)


@lru_cache(maxsize=24)
def _missing_glyph(face):
    return _glyph(face, '\U0010ffff')


@lru_cache(maxsize=4096)
def _supports(face, char):
    return char == ' ' or _glyph(face, char) != _missing_glyph(face)


@lru_cache(maxsize=1024)
def _runs(text, configured, bold):
    # Prefer one face for the whole label to preserve kerning and a common baseline.
    faces = []
    chars = set(text)
    for path in _paths(configured, bold):
        try:
            face = _face(path)
        except OSError:
            continue
        faces.append(face)
        if all(_supports(face, c) for c in chars):
            return ((text, face),)
    if not faces:
        raise ValueError('CHINESE_FONT_MISSING')
    chosen = {c: next((f for f in faces if _supports(f, c)), faces[0]) for c in chars}
    return tuple((''.join(group), face) for face, group in groupby(text, chosen.__getitem__))


def _line(text, size, bold):
    configured = os.environ.get('QQ_FONT_BOLD' if bold else 'QQ_FONT_REGULAR')
    return [(part, _font(face, size)) for part, face in _runs(text, configured, bold)]


def video_text_width(draw, text, size, bold=False):
    return sum(draw.textlength(part, font=font) for part, font in _line(text, size, bold))


def draw_video_text(draw, xy, text, size, bold=False, **style):
    """Draw at a left-side ascender (Pillow default) or left baseline ('ls')."""
    line = _line(text, size, bold)
    if len(line) == 1:
        part, font = line[0]
        draw.text(xy, part, font=font, **style)
        return
    x, y = xy
    anchor = style.pop('anchor', None)
    if anchor not in (None, 'la', 'ls'):
        raise ValueError('unsupported video caption anchor')
    if line and anchor != 'ls':
        y += line[0][1].getmetrics()[0]
    for part, font in line:
        draw.text((x,y), part, font=font, anchor='ls', **style)
        x += draw.textlength(part, font=font)
