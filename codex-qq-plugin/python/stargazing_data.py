"""Short-lived, site-scoped forecast data. No arbitrary URLs or paths from chat."""

import hashlib
import itertools
import json
import math
import os
import tempfile
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from pathlib import Path
from statistics import mean

import httpx
from stargazing_moon import adjust, lunar_night
from stargazing_score import (
    LAYERS,
    MODELS,
    TZ,
    H,
    astronomical_night,
    cloud_risk,
    half_conditions,
    night_hours,
    score_hour,
    seeing_at,
    sites,
    summarize,
)

FORECAST = "https://api.open-meteo.com/v1/forecast"
AIR = "https://air-quality-api.open-meteo.com/v1/air-quality"
ASTRO = "https://www.7timer.info/bin/astro.php"
CLOUD = ("cloud_cover", "cloud_cover_low", "cloud_cover_mid", "cloud_cover_high")
CACHE = Path(".private") / "stargazing" / "v1"
WIND = ("m/s", 0, 200)
POINT = {
    "temperature_2m": ("°C", -100, 70),
    "dew_point_2m": ("°C", -130, 70),
    "relative_humidity_2m": ("%", 0, 100),
    "visibility": ("m", 0, 2000000),
    "wind_speed_10m": WIND,
    "wind_gusts_10m": WIND,
    "precipitation": ("mm", 0, 1000),
    "precipitation_probability": ("%", 0, 100),
    "weather_code": ("wmo code", 0, 99),
    "surface_pressure": ("hPa", 100, 1150),
    **{f"wind_speed_{h}hPa": WIND for h, _ in LAYERS},
    **{f"wind_direction_{h}hPa": ("°", 0, 360) for h, _ in LAYERS},
}
POLLUTION = {"pm2_5": ("μg/m³", 0, 5000), "aerosol_optical_depth": ("", 0, 30)}
CLOUD_FIELDS = {f"{k}_{model}": ("%", 0, 100) for model in MODELS for k in CLOUD}


def number(x, lo, hi):
    return type(x) in (int, float) and math.isfinite(x) and lo <= x <= hi


def fetch(client, url, params, now):
    # Only numeric forecast requests, not conversation data, enter this bounded cache.
    key = hashlib.sha256(
        (url + json.dumps(params, sort_keys=True)).encode()
    ).hexdigest()
    file = CACHE / (key + ".json")
    try:
        if (
            file.stat().st_size <= 1_500_000
            and 0 <= now.timestamp() - file.stat().st_mtime < 1800
        ):
            return json.loads(file.read_bytes())
    except (OSError, ValueError):
        pass
    with client.stream("GET", url, params=params) as r:
        r.raise_for_status()
        stamp = parsedate_to_datetime(r.headers["date"])
        if not -300 <= (now - stamp).total_seconds() <= 1800:
            raise ValueError("STALE")
        data = bytearray()
        for chunk in r.iter_bytes():
            data.extend(chunk)
            if len(data) > 1_500_000:
                raise ValueError("OVERSIZE")
    value = json.loads(data)
    if not isinstance(value, (dict, list)) or (
        isinstance(value, dict) and value.get("error")
    ):
        raise ValueError("BAD_DATA")
    tmp = None
    try:
        CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=CACHE, delete=False) as out:
            tmp = Path(out.name)
            out.write(data)
        os.replace(tmp, file)
        entries = sorted(
            CACHE.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True
        )
        for i, p in enumerate(entries):
            if i >= 96 or now.timestamp() - p.stat().st_mtime > 7200:
                p.unlink(missing_ok=True)
    except OSError:
        if tmp:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass
    return value


def hourly(d, site, fields, times):
    if (
        not isinstance(d, dict)
        or d.get("utc_offset_seconds") != 28800
        or d.get("timezone") != "Asia/Shanghai"
    ):
        raise ValueError("TIMEZONE")
    lat, lon = site[:2]
    a, b = d["latitude"], d["longitude"]
    if not number(a, -90, 90) or not number(b, -180, 180):
        raise ValueError("COORDINATES")
    if math.hypot(
        a - lat, ((b - lon + 180) % 360 - 180) * math.cos(math.radians(lat))
    ) > (0.65 if fields is POLLUTION else 0.28):
        raise ValueError("GRID_MISMATCH")
    series = d["hourly"]
    units = d["hourly_units"]
    if series["time"] != [t.strftime("%Y-%m-%dT%H:00") for t in times]:
        raise ValueError("INVALID_AXIS")
    result = {t: {} for t in times}
    for name, (unit, lo, hi) in fields.items():
        vals = series.get(name)
        if (
            not isinstance(vals, list)
            or len(vals) != len(times)
            or str(units.get(name)).replace("µ", "μ") != unit
        ):
            continue
        for t, val in zip(times, vals):
            if number(val, lo, hi):
                result[t][name] = val
    return result


def seeing_response(obj, now):
    if obj.get("product") != "astro":
        raise ValueError("ASTRO")
    run = datetime.strptime(obj["init"], "%Y%m%d%H").replace(tzinfo=UTC)
    if not 0 <= (now - run).total_seconds() <= 24 * 3600:
        raise ValueError("STALE")
    series = {}
    for v in obj["dataseries"]:
        dt, rank = v["timepoint"], v["seeing"]
        if (
            type(dt) is int
            and 0 < dt <= 72
            and dt % 3 == 0
            and type(rank) is int
            and 1 <= rank <= 8
        ):
            stamp = run + dt * H
            if stamp in series:
                raise ValueError("DUPLICATE")
            series[stamp] = rank
    return series


def get_sources(grid, times, now):
    lat, lon = grid[0][:2]
    common = {
        "timezone": "Asia/Shanghai",
        "start_hour": times[0].strftime("%Y-%m-%dT%H:00"),
        "end_hour": times[-1].strftime("%Y-%m-%dT%H:00"),
    }
    point = {"latitude": round(lat, 5), "longitude": round(lon, 5)}

    def args(batch):
        return dict(
            common,
            latitude=",".join(f"{p[0]:.5f}" for p in batch),
            longitude=",".join(f"{p[1]:.5f}" for p in batch),
            hourly=",".join(CLOUD),
            cell_selection="nearest",
            models=",".join(MODELS),
        )

    requests = [
        (FORECAST, dict(common, **point, wind_speed_unit="ms", hourly=",".join(POINT))),
        (AIR, dict(common, **point, domains="cams_global", hourly=",".join(POLLUTION))),
        (
            ASTRO,
            {
                "lon": round(lon, 4),
                "lat": round(lat, 4),
                "ac": 0,
                "unit": "metric",
                "output": "json",
                "tzshift": 0,
            },
        ),
        (FORECAST, args(grid[:41])),
        (FORECAST, args(grid[41:])),
    ]

    def load(q):
        try:
            return fetch(client, *q, now)
        except (
            httpx.HTTPError,
            ValueError,
            KeyError,
            TypeError,
            OverflowError,
            AttributeError,
            OSError,
        ):
            return None

    with (
        httpx.Client(
            timeout=httpx.Timeout(10, connect=5), follow_redirects=False
        ) as client,
        ThreadPoolExecutor(3) as pool,
    ):
        point_data, air_data, astro, left, right = pool.map(load, requests)
    if (
        not isinstance(left, list)
        or not isinstance(right, list)
        or len(left) != 41
        or len(right) != 40
    ):
        raise ValueError("STAR_CLOUD_GAP")
    try:
        obs = hourly(point_data, grid[0], POINT, times)
    except (KeyError, TypeError, ValueError, AttributeError):
        raise ValueError("STAR_POINT_GAP") from None
    try:
        air = hourly(air_data, grid[0], POLLUTION, times)
    except (KeyError, TypeError, ValueError, AttributeError):
        raise ValueError("STAR_AIR_GAP") from None
    try:
        seeing = seeing_response(astro, now)
    except (KeyError, TypeError, ValueError, AttributeError):
        seeing = {}
    models = {m: [] for m in MODELS}
    for site, row in zip(grid, left + right):
        try:
            values = hourly(row, site, CLOUD_FIELDS, times)
        except (KeyError, TypeError, ValueError, AttributeError):
            raise ValueError("STAR_CLOUD_GAP") from None
        for model in MODELS:
            keys = [f"{k}_{model}" for k in CLOUD]
            models[model].append(
                {
                    t: tuple(v[k] for k in keys)
                    for t, v in values.items()
                    if all(k in v for k in keys)
                }
            )
    return obs, air, seeing, models


def interval(t, obs, air, seeing):
    a, b = obs[t], obs[t + H]

    def avg(k):
        return (
            mean((air[t][k], air[t + H][k]))
            if k in air[t] and k in air[t + H]
            else None
        )

    return {
        "temp": a["temperature_2m"],
        "pm": avg("pm2_5"),
        "aod": avg("aerosol_optical_depth"),
        "vis": min(d["visibility"] for d in (a, b)) / 1000,
        "wind": max(d["wind_speed_10m"] for d in (a, b)),
        "gust": b["wind_gusts_10m"],
        "rain": b["precipitation"],
        "pop": b["precipitation_probability"],
        "codes": [a["weather_code"], b["weather_code"]],
        "rh": max(d["relative_humidity_2m"] for d in (a, b)),
        "spread": min(d["temperature_2m"] - d["dew_point_2m"] for d in (a, b)),
        "seeing": seeing_at(seeing, t),
    }


def sky_brightness(lat, lon):
    # Optional display value. No import or input in the scoring module.
    import light_atlas as atlas

    if not -65 <= lat < 75:
        return None
    x = math.floor((lon + 180) * 120) % 43200
    y = math.floor((lat + 65) * 120)
    raw = atlas.tile(f"{x // 600 + 1}_{y // 600 + 1}")
    return atlas.measurement(atlas.ratio_from_code(raw[y % 600, x % 600]))["mag"]


def forecast(place, now, day=None):
    lat, lon = place["latitude"], place["longitude"]
    if not number(lat, -90, 90) or not number(lon, -180, 180):
        raise ValueError("LOCATION_NOT_FOUND")
    bounds = astronomical_night(now, lat, lon, day)
    hours = night_hours(bounds)
    if not hours:
        raise ValueError("STAR_NO_NIGHT")
    grid = list(sites(lat, lon))
    times = [hours[0] + i * H for i in range(-1, int((hours[-1] - hours[0]) / H) + 3)]
    obs, air, seeing, models = get_sources(grid, times, now)
    rows = []
    for t in hours:
        try:
            c = cloud_risk(grid, models, t, obs[t])
            v = interval(t, obs, air, seeing)
            rows.append(dict(time=t, cloud=c, met=v, **score_hour(c, v)))
        except (KeyError, ValueError) as exc:
            rows.append(
                {
                    "time": t,
                    "score": None,
                    "error": str(exc)
                    if isinstance(exc, ValueError)
                    else "STAR_POINT_GAP",
                }
            )
    if all(r.get("score") is None for r in rows):
        raise ValueError(rows[0]["error"])
    result = summarize(rows, bounds, now)
    result["night"] = bounds
    result["halves"] = [
        half_conditions(rows, a, b) for a, b in itertools.pairwise(bounds)
    ]
    result.update(place=place, issued=now.astimezone(TZ))
    adjust(result, lunar_night(lat, lon, bounds))
    try:
        result["light"] = sky_brightness(lat, lon)
    except (
        ValueError,
        KeyError,
        IndexError,
        ImportError,
        OSError,
        EOFError,
        RuntimeError,
    ):
        result["light"] = None
    return result
