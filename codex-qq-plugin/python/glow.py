"""Read only FotoPlan day-0 products. No recipient or delivery capabilities."""

import base64
import io
import json
import math
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from email.utils import parsedate_to_datetime
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import quote
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from langchain_core.tools import tool
from PIL import Image
from pydantic import BaseModel, ConfigDict

ROOT = Path(__file__).resolve().parents[1] / "data/glow"
BASE = "https://www.foto360.cn/fotoplan"
TZ = timezone(timedelta(hours=8))
CITIES = {"北京": ("bj", "东城区"), "天津": ("tj", "和平区")}
EVENTS = {"朝霞": "sunrise", "晚霞": "sunset"}
GRADES = ["无火烧云", "微微烧", "小烧", "小到中烧", "中到大烧", "大烧"]
RAMP = [
    (0, (255, 235, 176)),
    (0.28, (255, 211, 77)),
    (0.52, (255, 166, 43)),
    (0.70, (244, 101, 47)),
    (0.86, (214, 46, 31)),
    (1, (165, 13, 13)),
]


class Query(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    city: Literal["北京", "天津"]
    kind: Literal["朝霞", "晚霞"]
    mode: Literal["wide", "map", "district"]


def fetch(path, day):
    # One retry for a transient transport error. Never retry a denied page,
    # an unusable product, or a rate limit response.
    try:
        return _read_public(path, day)
    except HTTPError as error:
        if error.code not in (502, 503, 504):
            raise
    except (TimeoutError, URLError, ConnectionError):
        pass
    time.sleep(0.35)
    return _read_public(path, day)


def _read_public(path, day):
    req = Request(BASE + path, headers={"Referer": BASE + "/glow-map"})
    with urlopen(req, timeout=6) as response:
        data = response.read(2_000_001)
        if (
            len(data) > 2_000_000
            or not response.url.startswith(BASE + "/")
            or parsedate_to_datetime(response.headers["Date"]).astimezone(TZ).date()
            != day
        ):
            raise ValueError("invalid daily product")
        return data, response.headers


def layer(kind, now):
    day = now.date()
    status = json.loads(
        fetch("/glow-map/status?t=" + str(int(now.timestamp() * 1000)), day)[0]
    )
    if (
        not all(status[k] is True for k in ("ready", "frames", "ok"))
        or status["stale"] is not False
        or status["demo"] is not False
        or status["error"]
    ):
        raise ValueError("layer unavailable")
    updated = datetime.fromtimestamp(status["updatedAt"] / 1000, TZ)
    if updated.date() != day or not -60 <= (now - updated).total_seconds() < 14400:
        raise ValueError("stale layer")
    raw, h = fetch(
        "/glow-map/overlay.png?kind="
        + EVENTS[kind]
        + "&day=0&v="
        + str(status["updatedAt"]),
        day,
    )
    if (h["X-Glow-Ready"], h["X-Glow-Demo"], h["X-Glow-Locked"]) != ("1", "0", "0"):
        raise ValueError("invalid layer")
    with Image.open(io.BytesIO(raw)) as image:
        if image.format != "PNG" or image.size != (880, 640):
            raise ValueError("layer geometry changed")
        rgba = image.convert("RGBA")
    return raw, rgba, updated


def read_row(city, row, kind, date):
    name = row["name"]
    raw, _ = fetch("/area/" + quote(city + "市/" + city + "/" + name), date)
    text = raw.decode("utf8")
    if (
        not re.search(
            rf"(?<!\d)0?{date.month}月0?{date.day}日 周. · \d+:\d+ 更新", text
        )
        or name + "今天" not in text
    ):
        raise ValueError("wrong date or area")
    section = text.split("<h2>" + kind + "</h2>", 1)[1].split("</section>", 1)[0]
    card = re.sub(r"\s+", " ", re.sub("<[^>]+>", " ", section)).strip()
    level = re.search(
        r"(无火烧云|微微烧|小到中烧|中到大烧|小烧|大烧) (?:今日已过 )?(\d+)\s*% 火烧云指数",
        card,
    )
    event = "日落" if kind == "晚霞" else "日出"
    when = re.search(
        event + r"时刻 (\d\d:\d\d) 太阳方位 (\d+)°\s*([东西南北偏]+)", card
    )
    if (
        not level
        or not when
        or not 0 <= int(level[2]) <= 100
        or not 0 <= int(when[2]) < 360
    ):
        raise ValueError("unsupported card")
    at = datetime.combine(date, datetime.strptime(when[1], "%H:%M").time(), TZ)
    return dict(
        name=name,
        code=row["code"],
        index=int(level[2]),
        grade=level[1],
        at=when[1],
        eventMs=int(at.timestamp() * 1000),
        azimuth=int(when[2]),
        bearing=when[3],
        cached="上一次成功获取的缓存" in text,
    )


@lru_cache(None)
def color_position(rgb):
    # Projection onto the page's CSS ramp, used for ordering only. This is not a percentage.
    best = (1e12, 0.0)
    for (start, a), (end, b) in zip(RAMP, RAMP[1:]):
        delta = [v - u for u, v in zip(a, b)]
        f = max(
            0.0,
            min(
                1.0,
                sum((v - u) * d for u, v, d in zip(a, rgb, delta))
                / sum(d * d for d in delta),
            ),
        )
        dist = sum((v - u - f * d) ** 2 for u, v, d in zip(a, rgb, delta))
        best = min(best, (dist, start + f * (end - start)))
    return best[1]


def spatial_peak(code, meta, im):
    # Fixed grid cells from the reviewed city mask. Ambiguous border cells are excluded.
    cells = json.loads((ROOT / (code + "-cells.json")).read_bytes())
    sx, sy, w, h = meta["crop"]
    names = {r["code"]: r["name"] for r in meta["features"]}
    pixels = []
    for i, j, area in cells:
        rgba = im.getpixel((i, j))
        if not rgba[3]:
            continue
        x = (i + 0.5 - sx) / w * 720
        y = (j + 0.5 - sy) / h * 720
        pixels.append(
            dict(
                x=x,
                y=y,
                position=color_position(rgba[:3]),
                alpha=rgba[3],
                name=names[area],
            )
        )
    keyfn = lambda p: (p["position"], p["alpha"])
    high = max(map(keyfn, pixels), default=None)
    top = [p for p in pixels if keyfn(p) == high]
    names = sorted({p["name"] for p in top})
    # Extremely faint layers have no reliable match to a labelled swatch.
    reliable = bool(top and top[0]["alpha"] >= 128)
    rank = 1 + min(range(5), key=lambda k: abs(k / 4 - high[0])) if reliable else 0
    dots = []
    for name in names:
        cluster = [p for p in top if p["name"] == name]
        cx = sum(p["x"] for p in cluster) / len(cluster)
        cy = sum(p["y"] for p in cluster) / len(cluster)
        item = min(cluster, key=lambda p: (p["x"] - cx) ** 2 + (p["y"] - cy) ** 2)
        dots.append({k: item[k] for k in ("name", "x", "y")})
    return dict(
        names=names if reliable else [],
        markers=dots if reliable else [],
        count=len(top),
        grade=GRADES[rank] if reliable else None,
        crop=meta["crop"],
    )


def describe(city, kind, mode, item, rows):
    winners = item["names"]
    if not winners or not item["grade"]:
        return ""
    name = "、".join(winners)
    phrase = f"今日「{city}市{name}」{kind}预计达到「{item['grade']}」"
    if mode == "map":
        phrase += "（按光候地图估读）。"
    else:
        tie = "并列" if len(winners) > 1 else ""
        phrase += f"，火烧云指数 {item['score']}%，{tie}全市最高"
        phrase += "（含同日缓存）。" if any(r["cached"] for r in rows) else "。"
    if len(winners) == 1:
        r = next(r for r in rows if r["name"] == name)
        phrase += f"当地{'日落' if kind == '晚霞' else '日出'} {r['at']}，方位 {r['azimuth']}°。"
    return phrase


def forecast(city, kind, mode, now):
    code, seat = CITIES[city]
    meta = json.loads((ROOT / (code + "-projection.json")).read_bytes())
    features = meta["features"]
    day = now.date()
    result = dict(city=city, kind=kind, mode=mode, base=code, day=str(day), ok=True)
    if mode != "district":
        raw, image, updated = layer(kind, now)
        result.update(
            overlay=base64.b64encode(raw).decode("ascii"),
            update=updated.strftime("%m.%d %H:%M"),
            expires=int((updated.timestamp() + 14400) * 1000),
        )
        if mode == "map":
            item = spatial_peak(code, meta, image)
            item["updated"] = updated.strftime("%H:%M")
            result["map"] = item
        image.close()
    if mode == "wide":
        row = read_row(city, next(f for f in features if f["name"] == seat), kind, day)
        return dict(
            **result,
            areaName=seat,
            date=str(day),
            weekday="周" + "一二三四五六日"[day.weekday()],
            time=row["at"],
            azimuth=row["azimuth"],
            bearing=row["bearing"],
            eventMs=row["eventMs"],
            event="日落" if kind == "晚霞" else "日出",
        )
    selected = (
        features
        if mode == "district"
        else [f for f in features if f["name"] in item["names"]]
    )

    def get(row):
        if len(selected) > 2:
            time.sleep(0.28)
        return read_row(city, row, kind, day)

    with ThreadPoolExecutor(max_workers=2) as pool:
        rows = list(pool.map(get, selected))
    if mode == "district":
        if len(rows) != 16:
            raise ValueError("incomplete districts")
        rows.sort(key=lambda r: (-r["index"], r["code"]))
        winners = [r for r in rows if r["index"] == rows[0]["index"]]
        if len({r["grade"] for r in winners}) != 1:
            raise ValueError("inconsistent grades")
        item = dict(
            names=[r["name"] for r in winners],
            score=rows[0]["index"],
            grade=rows[0]["grade"],
        )
        result["district"] = item
    event_ms = min(
        (r["eventMs"] for r in rows if r["name"] in item["names"]), default=0
    )
    matched = []
    if item["grade"] in GRADES[1:]:
        matched = GRADES[1 : GRADES.index(item["grade"]) + 1]
        if mode == "district":
            matched += list(range(1, item["score"] + 1))
    return dict(
        **result,
        rows=rows,
        cached=sum(r["cached"] for r in rows),
        matches=matched,
        caption=describe(city, kind, mode, item, rows),
        eventMs=event_ms,
        opens=event_ms - 120 * 60000,
        closes=event_ms - 10 * 60000,
    )


@tool(args_schema=Query)
def glow_forecast(city, kind, mode):
    """读取京津当日光候朝晚霞预报，区分地图估读和区县指数，计算可命中的门槛与投递时间。"""
    return forecast(city, kind, mode, datetime.now(TZ))


if __name__ == "__main__":
    try:
        response = glow_forecast.invoke(
            Query.model_validate_json(sys.stdin.buffer.read(1024)).model_dump()
        )
    except Exception:
        response = {"ok": False, "code": "GLOW_UNAVAILABLE"}
    print(json.dumps(response, separators=(",", ":")))
