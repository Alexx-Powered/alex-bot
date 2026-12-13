"""Tomorrow's Beijing and Tianjin sunrise, one shared two-model weather snapshot."""

import base64
import io
import json
import math
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from email.utils import parsedate_to_datetime

import httpx
from langchain_core.tools import tool
from PIL import Image
from pydantic import BaseModel, ConfigDict
from typing import Literal

from glow import ROOT, CITIES, GRADES, RAMP, TZ
from glow_score import CUTS, Sky, azimuth, grade, score

ENDPOINT = "https://api.open-meteo.com/v1/forecast"
MODELS = ("ecmwf_ifs", "gfs_seamless")
FIELDS = {
    "cloud_cover_low": 100,
    "cloud_cover_mid": 100,
    "cloud_cover_high": 100,
    "cloud_cover": 100,
    "relative_humidity_2m": 100,
    "visibility": 500000,
    "precipitation": 500,
    "wind_speed_10m": 150,
}
UNITS = ("%", "%", "%", "%", "%", "m", "mm", "m/s")
# Reuse the accepted pixel centres and mask. The colour field is sampled
# on this coarser mesh. Interpolation is for display only.
DX, DY = 5, 5
NORTH = math.asinh(math.tan(math.radians(53.5)))
SOUTH = math.asinh(math.tan(math.radians(18.5)))


def coordinate(i, j):
    angle = NORTH - (NORTH - SOUTH) * (j + 0.5) / 640
    return math.degrees(math.atan(math.sinh(angle))), 73.5 + 61.5 * (i + 0.5) / 880


def cell(lat, lon):
    x = (lon - 73.5) * 880 / 61.5 - 0.5
    y = (NORTH - math.asinh(math.tan(math.radians(lat)))) * 640 / (NORTH - SOUTH) - 0.5
    return round(x / DX) * DX, round(y / DY) * DY


def rays(day, lat, lon):
    bearing = math.radians(azimuth(day, lat))
    phi = math.radians(lat)
    for distance in (35, 90, 160):
        arc = distance / 6371
        y = math.asin(
            math.sin(phi) * math.cos(arc)
            + math.cos(phi) * math.sin(arc) * math.cos(bearing)
        )
        x = math.atan2(
            math.sin(bearing) * math.sin(arc) * math.cos(phi),
            math.cos(arc) - math.sin(phi) * math.sin(y),
        )
        yield cell(math.degrees(y), lon + math.degrees(x))


def axis(start, width, step):
    return range(
        math.floor((start - 1) / step) * step,
        (math.ceil((start + width) / step) + 1) * step,
        step,
    )


def layout(day):
    places = json.loads((ROOT.parent / "weather-locations.json").read_bytes())["places"]
    sites = {}
    views = {}
    paths = {}
    for city, (code, _) in CITIES.items():
        meta = json.loads((ROOT / (code + "-projection.json")).read_bytes())
        sx, sy, width, height = meta["crop"]
        xs, ys = axis(sx, width, DX), axis(sy, height, DY)
        for i in xs:
            for j in ys:
                sites[i, j] = coordinate(i, j)
        districts = {f["code"]: f["name"] for f in meta["features"]}
        for r in places:
            key = str(r.get("administrativeCode"))
            if key in districts and r["admin1"] == city + "市":
                sites[key] = r["latitude"], r["longitude"]
        cells = json.loads((ROOT / (code + "-cells.json")).read_bytes())
        approved = {(i, j): key for i, j, key in cells if i in xs and j in ys}
        if not approved or len(districts) != 16 or not districts.keys() <= sites.keys():
            raise ValueError("geography")
        views[city] = (code, meta["crop"], xs, ys, districts, approved)
    for key, (lat, lon) in list(sites.items()):
        paths[key] = list(rays(day, lat, lon))
        for pt in paths[key]:
            sites[pt] = coordinate(*pt)
    return sites, paths, views


def decode(data, site, day):
    lat, lon = site
    if (
        data.get("utc_offset_seconds") != 28800
        or data["daily"]["time"] != [str(day)]
        or not abs(data["latitude"] - lat) < 0.19
        or not abs(data["longitude"] - lon) < 0.21
    ):
        raise ValueError("wrong place or day")
    times = data["hourly"]["time"]
    if times != [f"{day}T{h:02d}:00" for h in range(24)]:
        raise ValueError("incomplete day")
    values = {}
    for model in MODELS:
        sunrise = data["daily"]["sunrise_" + model][0]
        at = datetime.strptime(sunrise, "%Y-%m-%dT%H:%M").replace(tzinfo=TZ)
        if at.date() != day or not 4 <= at.hour <= 8:
            raise ValueError("wrong sunrise")
        if not values:
            first = at
        elif abs((at - first).total_seconds()) > 120:
            raise ValueError("model sunrise mismatch")
        hourly = {}
        for hour in range(4, 10):
            args = []
            for (field, limit), unit in zip(FIELDS.items(), UNITS):
                name = field + "_" + model
                v = data["hourly"][name][hour]
                if (
                    data["hourly_units"][name] != unit
                    or type(v) not in (float, int)
                    or not 0 <= v <= limit
                ):
                    raise ValueError("missing or invalid " + name)
                args.append(v / 1000 if field == "visibility" else v)
            hourly[hour] = Sky(*args)
        values[model] = hourly
    return first, values


def read_batch(client, points, day, issued):
    params = dict(
        latitude=",".join(f"{p[0]:.5f}" for _, p in points),
        longitude=",".join(f"{p[1]:.5f}" for _, p in points),
        hourly=",".join(FIELDS),
        daily="sunrise",
        timezone="Asia/Shanghai",
        cell_selection="nearest",
        models=",".join(MODELS),
        wind_speed_unit="ms",
        start_date=str(day),
        end_date=str(day),
    )
    for attempt in range(2):
        try:
            res = client.get(ENDPOINT, params=params)
            if res.status_code not in (502, 503, 504) or attempt:
                break
        except httpx.TransportError:
            if attempt:
                raise
        time.sleep(0.35)
    res.raise_for_status()
    stamp = parsedate_to_datetime(res.headers["Date"]).astimezone(TZ)
    if (
        abs((stamp - issued).total_seconds()) > 900
        or stamp.date() + timedelta(days=1) != day
        or len(res.content) > 2500000
    ):
        raise ValueError("stale forecast")
    rows = res.json()
    if isinstance(rows, dict):
        rows = [rows]
    if len(rows) != len(points):
        raise ValueError("missing sites")
    return {key: decode(data, site, day) for (key, site), data in zip(points, rows)}


def weather(sites, day, issued):
    points = list(sites.items())
    if len(points) > 310:
        raise ValueError("forecast request too large")
    with httpx.Client(timeout=10) as client, ThreadPoolExecutor(2) as pool:
        jobs = [
            pool.submit(read_batch, client, points[i : i + 48], day, issued)
            for i in range(0, len(points), 48)
        ]
        return {k: v for job in jobs for k, v in job.result().items()}


def evaluate(data, paths):
    result = {}
    for key, ray in paths.items():
        at, models = data[key]
        hour = at.hour + (at.minute >= 45)  # nearest hour to sunrise minus 15 minutes
        result[key] = [
            score(models[m][hour], [data[p][1][m][hour] for p in ray]) for m in MODELS
        ]
    return result


def colour(value):
    if value < CUTS[0]:
        return (0, 0, 0, 0)
    # Map each grade to its existing labelled swatch. Numerical values are
    # never recovered by reading colours from an interpolated image.
    position = (sum(value >= cut for cut in CUTS) - 1) * 0.25
    for (start, a), (end, b) in zip(RAMP, RAMP[1:]):
        if start <= position <= end:
            t = (position - start) / (end - start)
            return tuple(round(x + t * (y - x)) for x, y in zip(a, b)) + (255,)
    raise ValueError("invalid ramp")


def pixel(lat, lon):
    return (lon - 73.5) * 880 / 61.5, (
        NORTH - math.asinh(math.tan(math.radians(lat)))
    ) * 640 / (NORTH - SOUTH)


def overlay(view, scores, sites):
    _, crop, xs, ys, districts, _ = view
    # Weather samples and representative district sites are in the very
    # same projection as the reviewed image. Blend only for visual context.
    nodes = [(i + 0.5, j + 0.5, min(scores[i, j])) for i in xs for j in ys]
    nodes.extend((*pixel(*sites[code]), min(scores[code])) for code in districts)
    layer = Image.new("RGBA", (880, 640))
    sx, sy, w, h = crop
    for i in range(math.floor(sx) - 1, math.ceil(sx + w) + 1):
        for j in range(math.floor(sy) - 1, math.ceil(sy + h) + 1):
            weights = [
                (1 / max(0.001, ((x - i - 0.5) ** 2 + (y - j - 0.5) ** 2) ** 1.5), v)
                for x, y, v in nodes
                if abs(x - i - 0.5) < DX * 1.5 and abs(y - j - 0.5) < DY * 1.5
            ]
            value = sum(k * v for k, v in weights) / sum(k for k, v in weights)
            layer.putpixel((i, j), colour(value))
    buf = io.BytesIO()
    layer.save(buf, "PNG")
    layer.close()
    return base64.b64encode(buf.getvalue()).decode("ascii")


def format_scene(city, mode, issued, sites, view, data, scores):
    day = issued.date() + timedelta(days=1)
    base, crop, xs, ys, districts, approved = view
    sx, sy, w, h = crop

    def row(key, code):
        at = data[key][0]
        index = int(min(scores[key]))
        return dict(
            name=districts[code],
            code=code,
            index=index,
            grade=grade(index),
            eventMs=int(at.timestamp() * 1000),
            at=at.strftime("%H:%M"),
            azimuth=round(azimuth(day, sites[key][0])),
            cached=False,
            ifs=int(scores[key][0]),
            gfs=int(scores[key][1]),
        )

    ranking = sorted(
        (row(k, k) for k in districts), key=lambda r: (-r["index"], r["code"])
    )
    peak = ranking[0]["index"]
    winners = [r for r in ranking if r["index"] == peak]
    extra = {}
    if mode == "map":
        candidates = [(k, k) for k in districts] + list(approved.items())
        high = max(min(scores[key]) for key, _ in candidates)
        peak = int(high)
        points = {}
        for key, code in candidates:
            if min(scores[key]) == high:
                points.setdefault(code, key)
        winners = [row(key, code) for code, key in points.items()]
        markers = []
        if peak >= CUTS[0]:
            for code, key in points.items():
                x, y = pixel(*sites[key])
                markers.append(
                    dict(
                        x=(x - sx) * 720 / w, y=(y - sy) * 720 / h, name=districts[code]
                    )
                )
        extra.update(overlay=overlay(view, scores, sites))
        item = dict(
            crop=crop,
            count=len(points),
            markers=markers,
            updated=issued.strftime("%H:%M"),
        )
    else:
        item = {}
    level = grade(peak)
    active = level != GRADES[0]
    names = [r["name"] for r in winners] if active else []
    item.update(grade=level if active else None, names=names, score=peak)
    matches = GRADES[1 : GRADES.index(level) + 1]
    if mode == "district" and active:
        matches += list(range(1, peak + 1))
    caption = ""
    if active:
        region = (
            city
            + "市"
            + ("、".join(names) if len(names) < 5 else str(len(names)) + "区并列")
        )
        caption = f"明日「{region}」朝霞预计达到「{level}」（IFS 与 GFS 双模式估算，{peak} 分）。"
        if len(winners) == 1:
            r = winners[0]
            caption += f"当地日出 {r['at']}，方位 {r['azimuth']}°。"
    return dict(
        ok=True,
        base=base,
        day=str(day),
        city=city,
        kind="朝霞",
        mode=mode,
        source="Open-Meteo · ECMWF IFS + NOAA GFS",
        modelEstimate=True,
        update=issued.strftime("%m.%d %H:%M"),
        issuedDay=str(issued.date()),
        cached=0,
        rows=ranking if mode == "district" else winners if active else [],
        matches=matches,
        caption=caption,
        eventMs=min(r["eventMs"] for r in winners),
        **{mode: item},
        **extra,
    )


class NextSunrise(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    kind: Literal["朝霞"]


@tool(args_schema=NextSunrise)
def tomorrow_sunrise(kind):
    """取北京时间次日京津两模式逐小时云量和光路条件，生成两市地图与区县评分。"""
    issued = datetime.now(TZ)
    day = issued.date() + timedelta(days=1)
    sites, paths, views = layout(day)
    data = weather(sites, day, issued)
    scores = evaluate(data, paths)
    return dict(
        ok=True,
        scenes=[
            format_scene(city, mode, issued, sites, view, data, scores)
            for city, view in views.items()
            for mode in ("map", "district")
        ],
    )


if __name__ == "__main__":
    try:
        packet = NextSunrise.model_validate_json(sys.stdin.buffer.read(1024))
        result = tomorrow_sunrise.invoke(packet.model_dump())
    except Exception:
        result = dict(ok=False, code="GLOW_UNAVAILABLE")
    print(json.dumps(result, separators=(",", ":")))
