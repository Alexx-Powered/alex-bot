"""Weather-only stargazing index, v1.0. No site brightness or sky map input.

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
        radians((utc.hour + utc.minute / 60 + utc.second / 3600 - 12) * 15 + lon + q)
        - ra
    )
    phi = radians(lat)
    return degrees(
        asin(max(-1, min(1, sin(phi) * sin(dec) + cos(phi) * cos(dec) * cos(angle))))
    )


def night_hours(now, lat, lon, day=None):
    """Use the requested evening or the remaining night. Report all times in UTC+8."""
    if now.tzinfo is None or day not in (None, "today", "tomorrow"):
        raise ValueError("STAR_DATE")
    now = now.astimezone(TZ)
    anchor = (
        now.replace(hour=12, minute=0, second=0, microsecond=0)
        + round(8 - lon / 15) * H
    )

    def hours(offset):
        start = anchor + offset * 24 * H
        return [
            t
            for j in range(24)
            if (t := start + j * H) >= now
            and all(solar_altitude(t + x * H, lat, lon) <= -18 for x in (0, 0.5, 1))
        ]

    if day:
        return hours(int(day == "tomorrow"))
    # The most recent solar noon need not lie on today's civil date.
    for offset in (-1, 0, 1):
        if anchor + offset * 24 * H > now + 24 * H:
            break
        if rows := hours(offset):
            return rows
    return []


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


def summarize(rows):
    valid = [r for r in rows if r.get("score") is not None]
    pairs = []
    for a, b in itertools.pairwise(rows):
        if (
            a.get("score") is None
            or b.get("score") is None
            or b["time"] != a["time"] + H
        ):
            continue
        scores = a["score"], b["score"]
        pairs.append((0.6 * min(scores) + 0.4 * mean(scores), a, b))
    if not valid:
        raise ValueError("STAR_NO_DATA")
    result = {
        "rows": rows,
        "count": len(valid),
        "score": None,
        "best": None,
        "focus": max(valid, key=lambda r: r["score"]),
    }
    if pairs and len(valid) >= 0.75 * len(rows):
        value = max(p[0] for p in pairs)
        eligible = [p for p in pairs if min(p[1]["score"], p[2]["score"]) >= 60]
        _, a, b = max(eligible or pairs, key=lambda p: p[0])
        if eligible:
            result["best"] = (a["time"], b["time"] + H)
        result["score"] = floor(
            0.60 * value + 0.40 * mean(r["score"] for r in valid) + 0.5
        )
        result["windowScore"] = value
        result["focus"] = max((a, b), key=lambda r: r["score"])
    return result
