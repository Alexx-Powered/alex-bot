"""Hourly weather model and duration-weighted summaries for stargazing.

Inputs use UTC instants, cloud fractions in percent and SI units. Each scored
interval is [hour, hour + 1h). The constants here are product heuristics.
"""

import itertools
from datetime import UTC, timedelta, timezone
from math import asin, atan2, cos, degrees, floor, radians, sin
from statistics import mean

TZ = timezone(timedelta(hours=8))
H = timedelta(hours=1)
MODELS = ("ecmwf_ifs", "gfs_seamless")
RINGS = (16, 38, 63, 89)
NEAR = (0.40, 0.30, 0.20, 0.10)
AREA = (1 / 16, 3 / 16, 5 / 16, 7 / 16)
LAYERS = ((850, 1), (700, 2), (300, 3))
SEEING_LABELS = (
    "<0.5″",
    "0.5–0.75″",
    "0.75–1″",
    "1–1.25″",
    "1.25–1.5″",
    "1.5–2″",
    "2–2.5″",
    ">2.5″",
)
SEEING = (100, 97, 92, 85, 76, 62, 42, 20)
CURVES = {
    "aod": (
        (0, 100),
        (0.05, 100),
        (0.10, 90),
        (0.2, 72),
        (0.4, 42),
        (0.8, 10),
        (1.2, 0),
    ),
    "pm": ((0, 100), (5, 100), (15, 88), (35, 62), (75, 25), (150, 0)),
    "vis": ((1, 0), (5, 20), (10, 45), (20, 75), (30, 90), (50, 100)),
    "wind": ((0, 100), (2, 100), (4, 85), (6, 60), (8, 30), (12, 0)),
    "gust": ((0, 100), (4, 100), (7, 85), (10, 60), (14, 25), (18, 0)),
    "spread": ((0, 0), (1, 25), (2, 50), (3, 75), (5, 95), (8, 100)),
    "rh": ((60, 100), (75, 90), (85, 70), (90, 45), (95, 15), (100, 0)),
}
GRADES = ((85, "极佳"), (70, "适宜"), (55, "一般"), (40, "较差"), (0, "不宜"))


def grade(score):
    return next(label for minimum, label in GRADES if score >= minimum)


def curve(key, value):
    knots = CURVES[key]
    if value <= knots[0][0]:
        return knots[0][1]
    for (a, lo), (b, hi) in itertools.pairwise(knots):
        if value <= b:
            return lo + (hi - lo) * (value - a) / (b - a)
    return knots[-1][1]


def solar_altitude(t, lat, lon):
    # USNO approximate solar coordinates and equation of time, geometric centre.
    utc = t.astimezone(UTC)
    d = t.timestamp() / 86400 - 10957.5
    g = radians(357.529 + 0.98560028 * d)
    q = 280.459 + 0.98564736 * d
    lng = radians(q + 1.915 * sin(g) + 0.020 * sin(2 * g))
    e = radians(23.439 - 0.00000036 * d)
    ra = atan2(cos(e) * sin(lng), cos(lng))
    dec = asin(sin(e) * sin(lng))
    angle = (
        radians(
            (
                utc.hour
                + utc.minute / 60
                + (utc.second + utc.microsecond / 1e6) / 3600
                - 12
            )
            * 15
            + lon
            + q
        )
        - ra
    )
    phi = radians(lat)
    return degrees(
        asin(max(-1, min(1, sin(phi) * sin(dec) + cos(phi) * cos(dec) * cos(angle))))
    )


def astronomical_night(now, lat, lon, day=None):
    """Crossings of the Sun's geometric centre at -18°, without horizon refraction."""
    if now.tzinfo is None or day not in (None, "today", "tomorrow"):
        raise ValueError("STAR_DATE")
    now = now.astimezone(TZ)
    noon = now.replace(hour=12, minute=0, second=0, microsecond=0) + (8 - lon / 15) * H

    def height(t):
        return solar_altitude(t, lat, lon) + 18

    def bisect(a, b):
        rising = height(a) < 0
        while (b - a).total_seconds() > 0.1:
            mid = a + (b - a) / 2
            if (height(mid) < 0) == rising:
                a = mid
            else:
                b = mid
        return a + (b - a) / 2

    def boundaries(base):
        # Find solar midnight even when the dark interval is shorter than an hour.
        left, right = base + 10 * H, base + 14 * H
        for _ in range(25):
            step = (right - left) / 3
            if height(left + step) < height(right - step):
                right -= step
            else:
                left += step
        low = left + (right - left) / 2
        if height(low) >= 0 or height(base) <= 0 or height(base + 24 * H) <= 0:
            return None
        dusk = bisect(base, low)
        dawn = bisect(low, base + 24 * H)
        return dusk, dusk + (dawn - dusk) / 2, dawn

    if day:
        return boundaries(noon + 24 * H * int(day == "tomorrow"))
    for offset in (-1, 0, 1):
        base = noon + offset * 24 * H
        if base > now + 24 * H:
            break
        spans = boundaries(base)
        if spans and spans[2] > now:
            return spans
    return None


def night_hours(bounds):
    """All forecast cells intersecting the night, including fractional edge hours."""
    if not bounds:
        return []
    dusk, _, dawn = bounds
    t = dusk.replace(minute=0, second=0, microsecond=0)
    hours = []
    while t < dawn:
        hours.append(t)
        t += H
    return hours


def overlap(t, start, end):
    return max(0.0, (min(t + H, end) - max(t, start)) / H)


def weighted_rows(rows, start, end):
    """Intersect weather hours or shorter Moon intervals with [start, end)."""
    pairs = []
    for row in rows:
        if row.get("score") is None or row["time"] >= end:
            continue
        right = min(end, row.get("end", row["time"] + H))
        left = max(start, row["time"])
        if right > left:
            pairs.append((row, (right - left) / H))
    return pairs


def half_conditions(rows, start, end):
    covered = weighted_rows(rows, start, end)
    duration = sum(w for _, w in covered)
    required = 0.75 * ((end - start) / H)
    if duration < required:
        return None

    def average(value):
        pairs = [(v, w) for row, w in covered if (v := value(row)) is not None]
        hours = sum(w for _, w in pairs)
        if hours < required:
            return None
        return sum(v * w for v, w in pairs) / hours

    # Show an actual 7Timer! bin. Prefer the worse bin for equal durations.
    by_rank = {}
    for row, weight in covered:
        rank = row["met"].get("seeing")
        if rank is not None:
            by_rank[rank] = by_rank.get(rank, 0) + weight
    dominant = None
    if by_rank and sum(by_rank.values()) >= required:
        dominant = max(by_rank, key=lambda rank: (by_rank[rank], rank))

    return {
        "score": average(lambda r: r["score"]),
        "area": average(lambda r: r["cloud"]["area"]),
        "risk": average(lambda r: r["cloud"]["risk"]),
        "transparency": average(lambda r: r["transparency"]),
        "pm": average(lambda r: r["met"].get("pm")),
        "aod": average(lambda r: r["met"].get("aod")),
        "seeingRank": dominant,
        "seeing": average(lambda r: r["seeingScore"]),
        "wind": average(lambda r: r["windScore"]),
        "dew": average(lambda r: r["dewScore"]),
        "maxGust": max(r["met"]["gust"] for r, _ in covered),
        "wet": any(
            r["reason"] in ("降水或雷暴", "浓雾或低能见度", "降水概率高", "有降水风险")
            for r, _ in covered
        ),
    }


def sites(lat, lon):
    """Origin and 80 quadrature sites in 4 annuli × 8 sectors."""
    yield (lat, lon, 0, 0, 0, 0)
    phi = radians(lat)
    for ring, distance in enumerate(RINGS):
        a = distance / 6371.0088
        for sector in range(8):
            for j in range(ring + 1):
                bearing = sector * 45 + 45 * ((j + 0.5) / (ring + 1) - 0.5)
                b = radians(bearing)
                p = asin(sin(phi) * cos(a) + cos(phi) * sin(a) * cos(b))
                delta = atan2(sin(b) * sin(a) * cos(phi), cos(a) - sin(phi) * sin(p))
                yield (
                    degrees(p),
                    (lon + degrees(delta) + 180) % 360 - 180,
                    ring,
                    sector,
                    distance,
                    bearing % 360,
                )


def effective(cloud):
    total, low, mid, high = cloud
    return max(total, low, mid, 0.75 * high)


def mix(a, b):
    return 0.65 * max(a, b) + 0.35 * min(a, b)


def advection(samples, met):
    """Only enhance risk from cloudy air upwind. No claims of tracking clouds."""
    estimates = []
    for level, idx in LAYERS:
        speed = met.get(f"wind_speed_{level}hPa")
        direction = met.get(f"wind_direction_{level}hPa")
        pressure = met.get("surface_pressure")
        if None in (pressure, speed, direction) or pressure < level + 20:
            continue
        if speed < 2:
            estimates.append(0)
            continue
        up = [
            (w, c[idx])
            for w, d, b, c in samples
            if d <= speed * 3.6 + 12 and abs((b - direction + 180) % 360 - 180) <= 45
        ]
        if up:
            estimates.append(sum(w * v for w, v in up) / sum(w for w, _ in up))
    return max(estimates, default=None)


def cloud_risk(grid, models, t, met):
    times = [t + i * H for i in (-1, 0, 1, 2)]
    # A complete model needs every site and both adjacent hours. No centre-only fallback.
    valid = [
        (name, m)
        for name, m in models.items()
        if len(m) == 81
        and all(all(site.get(u) is not None for u in times) for site in m)
    ]
    if len(grid) != 81 or not valid:
        raise ValueError("STAR_CLOUD_GAP")

    def point(i, u):
        raw = [m[i][u] for _, m in valid]
        merged = tuple(mix(min(v), max(v)) for v in zip(*raw))
        q = [effective(c) for c in raw]
        return mix(min(q), max(q)), merged, max(q) - min(q)

    centre = [point(0, u) for u in times[1:3]]
    local = mix(centre[0][0], centre[1][0])
    # Outer ring has more sites, but not more influence on proximity risk.
    sectors = [0.0] * 8
    # The chart summarizes the total cloud fraction per directional sector.
    # Keep it separate from the time-envelope effective cover used in scoring.
    cover = [[0.0] * 8 for _ in RINGS]
    area = near = pulse = delta = 0.0
    up = []
    for i, (_, _, ring, sector, distance, bearing) in enumerate(grid[1:], 1):
        w = NEAR[ring] / (8 * (ring + 1))
        seq = [point(i, u) for u in times]
        a, b = seq[1:3]
        area += AREA[ring] / (8 * (ring + 1)) * (a[1][0] + b[1][0]) / 2
        cover[ring][sector] += (a[1][0] + b[1][0]) / (2 * (ring + 1))
        near += w * (a[0] + b[0]) / 2
        peak = max(x[0] for x in seq)
        pulse += w * peak
        sectors[sector] += 8 * w * peak
        delta += w * (a[2] + b[2]) / 2
        up.append((w, distance, bearing, a[1]))
    sector_peak = mean(sorted(sectors)[-2:])
    upwind = advection(up, met)
    disagreement = (mean(c[2] for c in centre) + delta) / 2 if len(valid) == 2 else None
    regional = (
        0.35 * near + 0.25 * pulse + 0.20 * sector_peak + 0.20 * max(near, upwind or 0)
    )
    risk = min(
        100, 0.5 * local + 0.5 * max(local, regional) + 0.10 * (disagreement or 0)
    )
    return {
        "coverage": cover,
        "risk": risk,
        "local": local,
        "total": mean(v[1][0] for v in centre),
        "pointForecasts": {name: m[0][t][0] for name, m in valid},
        "layers": [mean(v[1][i] for v in centre) for i in (1, 2, 3)],
        "area": area,
        "near": near,
        "pulse": pulse,
        "sector": sector_peak,
        "upwind": upwind,
        "regional": regional,
        "difference": disagreement,
        "models": [name for name, _ in valid],
    }


def seeing_at(points, t):
    # 3-hour forecast categories: do not interpolate ordinal bins.
    when = min(points, key=lambda u: (abs(u - (t + H / 2)), u), default=None)
    if when is None or abs(when - (t + H / 2)) > H * 1.5:
        return None
    return points[when]


def score_hour(c, v):
    """Weather variables only. Score cutoffs are proposals, not event probabilities."""
    missing = []

    def quality(values):
        weighted = []
        for name, weight, score in values:
            if score is None:
                missing.append(name)
            else:
                weighted.append((weight, score))
        return sum(w * x for w, x in weighted) / sum(w for w, _ in weighted)

    if len(c["models"]) < 2:
        missing.append("单模式")
    if c["upwind"] is None:
        missing.append("高空风")
    if v["pm"] is None and v["aod"] is None:
        raise ValueError("STAR_AIR_GAP")
    trans = quality(
        [
            (key, w, curve(key, v[key]) if v[key] is not None else None)
            for key, w in [("aod", 0.6), ("vis", 0.25), ("pm", 0.15)]
        ]
    )
    seeing = None if v["seeing"] is None else SEEING[v["seeing"] - 1]
    wind = min(curve("wind", v["wind"]), curve("gust", v["gust"]))
    dew = min(curve("rh", v["rh"]), curve("spread", v["spread"]))
    other = quality(
        [
            ("能见度与气溶胶", 0.48, trans),
            ("视宁度", 0.18, seeing),
            ("风", 0.20, wind),
            ("结露", 0.14, dew),
        ]
    )
    raw = other * (1 - c["risk"] / 100)
    caps = []
    if v["rain"] >= 0.1 or any(51 <= code <= 99 for code in v["codes"]):
        caps.append((0, "降水或雷暴"))
    if v["vis"] < 1 or any(code in (45, 48) for code in v["codes"]):
        caps.append((0, "浓雾或低能见度"))
    if v["pop"] >= 70:
        caps.append((29, "降水概率高"))
    elif v["pop"] >= 40 or v["rain"] > 0:
        caps.append((55, "有降水风险"))
    if v["wind"] >= 10 or v["gust"] >= 15:
        caps.append((35, "风力过强"))
    if v["vis"] < 5 or (v["aod"] is not None and v["aod"] >= 0.8):
        caps.append((39, "透明度低"))
    if missing:
        caps.append((79, "资料不全"))
    cap, reason = min(caps, default=(100, None))
    score = floor(min(cap, raw) + 0.5)
    return {
        "score": score,
        "raw": raw,
        "cap": cap,
        "reason": reason if cap <= raw else None,
        "missing": missing,
        "quality": other,
        "transparency": trans,
        "seeingScore": seeing,
        "windScore": wind,
        "dewScore": dew,
    }


def summarize(rows, bounds=None, now=None):
    valid = [r for r in rows if r.get("score") is not None]
    if not valid:
        raise ValueError("STAR_NO_DATA")
    start, end = (
        (bounds[0], bounds[2]) if bounds else (rows[0]["time"], rows[-1].get("end", rows[-1]["time"] + H))
    )
    result = {"rows": rows, "count": len(valid), "score": None, "best": None}
    all_hours = weighted_rows(rows, start, end)
    covered = sum(w for _, w in all_hours)
    if covered + 1e-9 < 0.75 * ((end - start) / H) or end - start < 2 * H:
        return result

    # A two-hour window can touch any weather or lunar boundary.
    edges = {start, end}
    for r in rows:
        edges.update((r["time"], r.get("end", r["time"] + H)))

    def windows(after):
        for t in sorted(edges | {u - 2 * H for u in edges} | {after}):
            if t < after or t + 2 * H > end:
                continue
            pairs = weighted_rows(rows, t, t + 2 * H)
            if sum(w for _, w in pairs) < 2 - 1e-9:
                continue
            minimum = min(r["score"] for r, _ in pairs)
            quality = 0.6 * minimum + 0.4 * sum(r["score"] * w for r, w in pairs) / 2
            up = sum(w for r, w in pairs if r.get('up'))
            yield t, quality, minimum, up

    peak = max((value for _, value, _, _ in windows(start)), default=None)
    if peak is None:
        return result
    result["windowScore"] = peak
    result["score"] = floor(
        round(0.6 * peak + 0.4 * sum(r["score"] * w for r, w in all_hours) / covered, 9) + 0.5
    )
    # The headline covers the whole night. Never recommend a past window.
    after = start
    if now and now > start:
        after = now.astimezone(TZ).replace(second=0, microsecond=0)
        if after < now:
            after += timedelta(minutes=1)
    choice = max(
        ((t, value, up) for t, value, minimum, up in windows(after) if minimum >= 60),
        # Prefer a moonless window when a grazing Moon causes no penalty.
        key=lambda p: (round(p[1], 9), -round(p[2], 9)),
        default=None,
    )
    if choice:
        result["best"] = (choice[0], choice[0] + 2 * H)
    return result
