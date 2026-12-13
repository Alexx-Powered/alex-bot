"""Photographic conditions, not calibrated probabilities.

The cloud, ray and atmosphere equations are adapted from Golden Hour Radar
https://github.com/AirLumiere/golden-hour-radar/blob/4bac287c88ea8a301f6ab3138778f69ecb664711/index.html
The model agreement rule and grade mapping are local decisions.

MIT License

Copyright (c) 2026 Ke

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
"""

import math
from dataclasses import dataclass
from datetime import date
from glow import GRADES


@dataclass(frozen=True)
class Sky:
    low: float
    mid: float
    high: float
    total: float
    humidity: float
    visibility_km: float
    rain: float
    wind: float


def clamp(v, lo=0, hi=100):
    return max(lo, min(v, hi))


def normalize(v, start, end):
    return clamp((v - start) / (end - start), 0, 1)


def band(v, lo, ideal, hi):
    if v <= lo:
        return 62 * normalize(v, 0, lo)
    if v <= ideal:
        return 62 + 38 * normalize(v, lo, ideal)
    if v <= hi:
        return 100 - 28 * normalize(v, ideal, hi)
    return max(12, 72 - (v - hi) * 2.2)


def score(s, rays):
    if len(rays) != 3:
        raise ValueError("incomplete light path")
    light = consistency = 0
    ceiling = 100
    for i, (p, w) in enumerate(zip(rays, (0.45, 0.35, 0.20))):
        block = clamp(p.low * 0.78 + p.mid * 0.45 + p.high * 0.18)
        penalty = 45 if p.rain > 0.15 else p.rain * 80
        clear = clamp(100 - block - penalty + normalize(p.visibility_km, 6, 24) * 12)
        light += clear * w
        consistency += (100 if clear >= 55 else clear * 1.4) * w
        if p.rain > 0.15:
            ceiling = min(ceiling, 42)
        if i < 2 and (p.low > 65 or p.low + p.mid > 125):
            ceiling = min(ceiling, 52)
    clouds = max(s.mid, s.high)
    canvas = clamp(
        band(s.mid, 22, 54, 82) * 0.58
        + band(s.high, 18, 58, 86) * 0.42
        - max(0, s.total - 94) * 0.85
    )
    if max(s.total, s.low, clouds) < 8:
        ceiling = min(ceiling, 12)
    if clouds < 12:
        canvas = clamp(clouds * 2.4, 0, 28)
        ceiling = min(ceiling, 32)
    if s.low > 55:
        ceiling = min(ceiling, 48)
    if s.rain > 0.15:
        ceiling = min(ceiling, 42)
    if s.total > 96 and s.low > 45:
        ceiling = min(ceiling, 45)
    air = clamp(
        normalize(s.visibility_km, 6, 24) * 72 + band(s.humidity, 35, 62, 84) * 0.28
    )
    stability = clamp(96 - s.wind * 2.8, 35, 96)
    value = clamp(
        0.35 * light
        + 0.35 * canvas
        + 0.15 * air
        + 0.10 * stability
        + 0.05 * consistency
    )
    return min(value, ceiling)


# Conditions below the cloudless cap are never sent. Keep numerical
# thresholds independent of the percentages used by FotoPlan.
CUTS = (13, 40, 60, 70, 82)


def grade(value):
    return GRADES[sum(value >= cut for cut in CUTS)]


def azimuth(day: date, latitude: float):
    # NOAA fractional-year approximation, evaluated near morning local time.
    year_days = (date(day.year + 1, 1, 1) - date(day.year, 1, 1)).days
    g = 2 * math.pi / year_days * (day.timetuple().tm_yday - 1 - 0.25)
    dec = (
        0.006918
        - 0.399912 * math.cos(g)
        + 0.070257 * math.sin(g)
        - 0.006758 * math.cos(2 * g)
        + 0.000907 * math.sin(2 * g)
        - 0.002697 * math.cos(3 * g)
        + 0.00148 * math.sin(3 * g)
    )
    lat = math.radians(latitude)
    h = math.radians(-0.833)
    cos_a = (math.sin(dec) - math.sin(lat) * math.sin(h)) / (
        math.cos(lat) * math.cos(h)
    )
    return math.degrees(math.acos(clamp(cos_a, -1, 1)))
