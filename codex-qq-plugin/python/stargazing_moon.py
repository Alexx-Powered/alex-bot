"""Topocentric lunar ephemeris and a relative, clear-sky penalty for faint stars.

The background is a fixed reference sky, never the observer's light pollution.
Krisciunas & Schaefer 1991, PASP 103, 1033, eqs. 3, 15, 20–21 and table 2.
DOI 10.1086/132921. The conversion to points is a product heuristic.
"""
import itertools
import math
from datetime import UTC, timedelta
from statistics import median

from stargazing_score import H, TZ, summarize, weighted_rows

try:
    import astronomy as ae
except ImportError:  # Keep the weather report available during a dependency outage.
    ae = None

STEP = timedelta(minutes=10)
EXTINCTION = 0.172
LOSS_PER_DOUBLING = 0.12
MAX_LOSS = 0.55


def _airmass(altitude):
    return (1 - 0.96 * math.cos(math.radians(altitude)) ** 2) ** -0.5


def scattered(phase_angle, altitude, target, separation):
    """Scattered moonlight in nanoLamberts, for separation > 10 degrees."""
    alpha = abs(phase_angle)
    illuminance = 10 ** (-0.4 * (3.84 + 0.026 * alpha + 4e-9 * alpha**4))
    scattering = (10**5.36 * (1.06 + math.cos(math.radians(separation)) ** 2)
                  + 10 ** (6.15 - separation / 40))
    transmission = 10 ** (-0.4 * EXTINCTION * _airmass(altitude))
    return scattering * illuminance * transmission * (1 - 10 ** (-0.4 * EXTINCTION * _airmass(target)))


def fraction_lost(phase_angle, altitude, azimuth):
    """Median relative brightening over 36 representative directions above 45°."""
    if altitude <= 0:
        return 0.0
    h = math.radians(altitude)
    ratios = []
    for target in (45, 60, 75):
        a = math.radians(target)
        x = _airmass(target)
        reference = 79 * x * 10 ** (-0.4 * EXTINCTION * (x - 1))
        for bearing in range(0, 360, 30):
            cos_rho = (math.sin(h) * math.sin(a) + math.cos(h) * math.cos(a)
                       * math.cos(math.radians(azimuth - bearing)))
            rho = math.degrees(math.acos(max(-1, min(1, cos_rho))))
            if rho > 10:
                ratios.append(scattered(phase_angle, altitude, target, rho) / reference)
    # Taper across the lowest 5°. No step in score at the geometric horizon.
    stops = math.log2(1 + median(ratios) * min(1, altitude / 5))
    return min(MAX_LOSS, LOSS_PER_DOUBLING * stops)


def phase_name(angle):
    """Name near a principal phase for roughly half a day on each side."""
    quadrant, offset = divmod(angle % 360, 90)
    i = int(quadrant)
    nearest = (i + (offset >= 45)) % 4
    if min(offset, 90 - offset) <= (10 if nearest % 2 == 0 else 7):
        return ("新月", "上弦月", "满月", "下弦月")[nearest]
    return ("蛾眉月", "盈凸月", "亏凸月", "残月")[i]


def _instant(t):
    u = t.astimezone(UTC)
    return ae.Time.Make(u.year, u.month, u.day, u.hour, u.minute, u.second + u.microsecond / 1e6)


def _local(t):
    return t.Utc().replace(tzinfo=UTC).astimezone(TZ)


def _position(t, observer):
    u = _instant(t)
    eq = ae.Equator(ae.Body.Moon, u, observer, True, True)
    pos = ae.Horizon(u, observer, eq.ra, eq.dec, ae.Refraction.Airless)
    light = ae.Illumination(ae.Body.Moon, u)
    if not all(math.isfinite(x) for x in (pos.altitude, pos.azimuth, light.phase_angle, eq.dist)):
        raise ValueError("STAR_MOON_POSITION")
    return pos.altitude, pos.azimuth, light.phase_angle, eq.dist


def _events(observer, start, end):
    """Rise/set use upper limb and standard refraction. No terrain correction."""
    events = []
    for direction, action in [(ae.Direction.Rise, "月出"), (ae.Direction.Set, "月落")]:
        cursor = start
        while cursor < end:
            found = ae.SearchRiseSet(ae.Body.Moon, observer, direction, _instant(cursor),
                                     (end - cursor) / timedelta(days=1))
            if found is None:
                break
            when = _local(found)
            if when >= end:
                break
            if when < cursor - timedelta(seconds=1):
                raise ValueError("STAR_MOON_EVENT")
            if when > start:
                events.append((when, action))
            cursor = when + timedelta(seconds=2)
    return sorted(events)


def _eclipse(start, end, angle):
    # Only near opposition. Keep ordinary moonlight through partial phases
    # as a conservative bound. No attempt to predict the umbra's colour.
    if abs(angle - 180) > 14:
        return None
    info = ae.SearchLunarEclipse(_instant(start - 6 * H))
    peak = _local(info.peak)
    half = timedelta(minutes=info.sd_partial)
    if not half or peak - half >= end or peak + half <= start:
        return None
    total = timedelta(minutes=info.sd_total)
    return peak - half, peak - total, peak + total, peak + half


def _lunar_night(lat, lon, bounds):
    start, mid, end = bounds
    site = ae.Observer(lat, lon)
    angle = ae.MoonPhase(_instant(mid))
    lit = ae.Illumination(ae.Body.Moon, _instant(mid)).phase_fraction
    if not 0 <= angle <= 360 or not 0 <= lit <= 1:
        raise ValueError("STAR_MOON_PHASE")
    events = _events(site, start, end)
    if events:
        up = events[0][1] == "月落"
    else:
        # Both polar always-up and always-down nights have no crossings.
        alt, _, _, distance = _position(mid, site)
        radius = math.degrees(math.asin(1737.4 / (distance * ae.KM_PER_AU)))
        up = alt + radius + 34 / 60 > 0
    changes = dict(events)
    eclipse = _eclipse(start, end, angle)
    edges = {start, end, *changes}
    if eclipse:
        edges.update(t for t in eclipse if start < t < end)
    cursor = start.replace(second=0, microsecond=0, minute=start.minute // 10 * 10) + STEP
    while cursor < end:
        edges.add(cursor)
        cursor += STEP

    parts, dark, heights = [], [], []
    eclipsed = False
    for left, right in itertools.pairwise(sorted(edges)):
        if left in changes:
            up = changes[left] == "月出"
        t = left + (right - left) / 2
        loss = 0.0
        if up:
            alt, az, phase, _ = _position(t, site)
            heights.append(alt)
            if eclipse and eclipse[0] <= t < eclipse[3]:
                eclipsed = True
            if not eclipse or not eclipse[1] <= t < eclipse[2]:
                loss = fraction_lost(phase, alt, az)
        elif dark and dark[-1][1] == left:
            dark[-1] = (dark[-1][0], right)
        else:
            dark.append((left, right))
        parts.append(dict(time=left, end=right, up=up, loss=loss))

    halves = []
    for a, b in itertools.pairwise(bounds):
        # A short period of moonlight must not get the label "整段无月".
        weights = [(p, (min(b, p["end"]) - max(a, p["time"])) / (b - a))
                   for p in parts if p["time"] < b and p["end"] > a]
        halves.append(sum(p["loss"] * w for p, w in weights)
                      if any(p["up"] for p, _ in weights) else None)
    return dict(phase=phase_name(angle), lit=lit, waxing=angle < 180,
                parts=parts, events=events, dark=dark, halves=halves, eclipse=eclipsed,
                maxAltitude=max(heights, default=None))


def lunar_night(lat, lon, bounds):
    if ae is None:
        return None
    try:
        return _lunar_night(lat, lon, bounds)
    except (ae.Error, ArithmeticError, ValueError, RuntimeError, OSError):
        return None


def _average(parts, start, end):
    pairs = weighted_rows(parts, start, end)
    if pairs:
        return sum(r["score"] * w for r, w in pairs) / sum(w for _, w in pairs)
    return None


def adjust(report, moon):
    """Preserve the hourly weather inputs for the cloud grid, artwork and advice."""
    report.update(moon=moon, weatherScore=report["score"], weatherBest=report["best"])
    if not moon:
        return
    rows = report["rows"]
    scores = {row["time"]: row["score"] for row in rows}
    parts = moon["parts"]
    for p in parts:
        t = p["time"].replace(minute=0, second=0, microsecond=0)
        base = scores.get(t)
        p["score"] = None if base is None else base * (1 - p["loss"])
    adjusted = summarize(parts, report["night"], report["issued"])
    for k in ("score", "best", "windowScore"):
        if k in adjusted:
            report[k] = adjusted[k]
    for row in rows:
        t = row["time"]
        row["observingScore"] = _average(parts, t, t + H)
    for half, (a, b) in zip(report["halves"], itertools.pairwise(report["night"])):
        if half:
            half["score"] = _average(parts, a, b)
