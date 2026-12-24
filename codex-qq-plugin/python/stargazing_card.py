"""Observing guide with an exact twilight interval and time-weighted cloud fields."""

import io
import itertools
import math
import random
from datetime import timedelta
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from render_fonts import font_path
from sky_mark import sunrise
from stargazing_clouds import heatmap, night_clouds, square_mean
from stargazing_data import forecast
from stargazing_art import PALETTES, draw_sky, night_style
from stargazing_score import (
    SEEING,
    SEEING_LABELS,
    TZ,
    H,
    astronomical_night,
    curve,
    night_hours,
    weighted_rows,
)
from weather_palette import CLOUD_COVER
from worker_artifacts import publish

S = 3
WIDTH = 520
INK = "#ecf3ff"
MUTED = "#afc0d9"
TEAL = "#83e2cd"
CONDITION_COLORS = (TEAL, "#f5cf8f", "#ffa7a5")
LIGHT = "#31445e"
BG = "#0a1b2b"
WHITE = "#ffffff"
MONO = Path(__file__).resolve().parents[1] / "public/weather-report/GeistMono.ttf"
# Approximate SQM ranges, not a visual Bortle observation.
# https://www.lightpollutionmap.info/api-html/doc-rasterquery.html#bortle-scale
ZONES = (
    (21.99, "1", "极暗夜空"),
    (21.89, "2", "典型暗夜"),
    (21.69, "3", "乡村夜空"),
    (20.49, "4", "乡村与郊区过渡"),
    (19.50, "5", "郊区夜空"),
    (18.94, "6", "明亮郊区"),
    (18.38, "7", "城郊过渡"),
    (-math.inf, "8–9", "城市夜空"),
)
PALETTE = (
    "#142344",
    "#1b406b",
    "#306497",
    "#407fa0",
    "#4c9395",
    "#b69a64",
    "#c77a55",
    "#a55547",
)


def pollution(mag):
    if mag is None or not math.isfinite(mag):
        return None
    i = next(i for i, (low, _, _) in enumerate(ZONES) if mag >= low)
    return i, 10 ** ((22 - mag) / 2.5) - 1


def tone(score):
    if score is None:
        return "#25354e", MUTED
    if score >= 85:
        return "#266455", WHITE
    if score >= 70:
        return "#1b4145", "#96e9d4"
    if score >= 55:
        return "#463f34", "#ffda8d"
    if score >= 40:
        return "#483735", "#ffba8c"
    return "#442e3c", "#ffacaa"


def fmt(value, digits=0):
    if value is None:
        return "—"
    return str(math.floor(value + 0.5)) if not digits else f"{value:.{digits}f}"


@lru_cache(maxsize=96)
def font(size, bold=False, mono=False):
    if mono:
        face = ImageFont.truetype(str(MONO), round(size * S))
        if bold:
            face.set_variation_by_name("Bold")
        return face
    return ImageFont.truetype(font_path(bold), round(size * S))


def xy(*coords):
    return tuple(round(c * S) for c in coords)


class Canvas:
    def __init__(self, height):
        self.image = Image.new("RGB", xy(WIDTH, height), BG)
        self.draw = ImageDraw.Draw(self.image)

    def brand(self, x, y, title):
        # Same crest and subdued night palette as the weather and sky maps.
        sunrise(self.image, x - 1, y - 14, 27, S)
        self.tx(x + 31, y, f"亚历克斯  /  {title}", 12, MUTED, True)

    def header_stars(self):
        dots = random.Random(14)
        for _ in range(32):
            x, y = dots.uniform(300, 492), dots.uniform(42, 76)
            r = dots.uniform(0.25, 0.8)
            self.draw.ellipse(
                xy(x - r, y - r, x + r, y + r),
                fill=dots.choice(("#37527f", "#6983a8", "#526b8f")),
            )

    def tx(
        self,
        x,
        y,
        value,
        size=14,
        color=INK,
        bold=False,
        anchor="lm",
        limit=None,
        mono=False,
    ):
        t = str(value)
        face = font(size, bold, mono)
        if limit:
            while size > 10 and self.draw.textlength(t, font=face) > limit * S:
                size -= 0.5
                face = font(size, bold, mono)
            if self.draw.textlength(t, font=face) > limit * S:
                while t and self.draw.textlength(t + "…", font=face) > limit * S:
                    t = t[:-1]
                t += "…"
        self.draw.text(xy(x, y), t, fill=color, font=face, anchor=anchor)

    def line(self, x, y, x1, y1, color=LIGHT, w=1):
        self.draw.line(xy(x, y, x1, y1), fill=color, width=max(1, round(w * S)))

    def box(self, x, y, x1, y1, r=8, color=WHITE, border=None):
        self.draw.rounded_rectangle(
            xy(x, y, x1, y1), round(r * S), fill=color, outline=border, width=2
        )

    def card(self, y, h, n, title, detail):
        self.box(14, y + 2, 506, y + h + 2, 17, "#091225")
        self.box(14, y, 506, y + h, 17, "#15243b", "#2c405c")
        self.tx(33, y + 29, n, 13, TEAL, True, mono=True)
        self.tx(62, y + 28, title, 19, INK, True)
        self.tx(486, y + 29, detail, 11.8, MUTED, anchor="rm", limit=226)


def minute(when):
    return (when + timedelta(seconds=30)).replace(second=0, microsecond=0)


def clock(t):
    return minute(t).strftime("%H:%M")


def event_time(t, report):
    day = minute(report["night"][0]).date()
    return ("次日 " if minute(t).date() != day else "") + clock(t)


def moon_limited(report):
    return bool(report.get("moon") and report.get("weatherBest") and not report["best"])


def moon_hint(report):
    moon = report.get("moon")
    if not moon:
        return "月光资料暂缺，仅评估天气"
    if moon["eclipse"]:
        return "今晚有月食，食甚前后亮度会变化"
    best = report["best"]
    if moon_limited(report):
        strength = max(v or 0 for v in moon["halves"])
        if strength >= .25 and not moon["dark"]:
            return "可看月面或亮星，拍银河宜另选时间"
        if moon["dark"]:
            if all(end - start < 2 * H for start, end in moon["dark"]):
                return "连续无月时间不足两小时"
            return "无月时段的天气未达到推荐条件"
        return "天气和月光共同影响，暗星较难看清"
    if not best:
        return None
    a, b = best
    for t, name in moon["events"]:
        if t < report["issued"]:
            continue
        if name == "月落" and b > t and t < a - 2 * H:
            return "推荐时段月亮已落，天空更暗"
        if name == "月落" and b > t:
            return event_time(t, report) + " 月落后，天空更暗"
        if name == "月出" and a < t and b <= t:
            return event_time(t, report) + " 月出，之前更暗"
        if name == "月出" and a < t < b:
            return event_time(t, report) + " 月出，前一段更暗"
    if any(start <= a and b <= end for start, end in moon["dark"]):
        if moon["events"]:
            return "推荐时段无月光干扰"
        return None
    loss = sum(p["loss"] * w for p, w in weighted_rows(moon["parts"], a, b)) / 2
    if loss >= .16:
        return "月光明显，优先看远离月亮的天空"
    if loss >= .05:
        return "月光稍有影响，避开月亮附近"
    return None


def moon_label(mean):
    if mean is None:
        return "无月", TEAL
    if mean < .06:
        return "轻微", TEAL
    if mean < .20:
        return "中等", "#f5cf8f"
    return ("较强" if mean < .35 else "很强"), "#ffa7a5"


def duration_text(seconds):
    minutes = round(seconds/60)
    if not minutes:
        return "不足 1 分钟"
    h, m = divmod(minutes, 60)
    return f"{h} 小时 {m:02d} 分" if h else f"{m} 分钟"


def moon_strip(c, top, report, px):
    moon = report.get("moon")
    y = top + 220
    if not moon:
        c.tx(35, top + 235, "月光资料暂缺，图中仅显示天气评分", 13, MUTED)
        return
    # The bar shares its x axis with the hourly observing scores.
    dark = "#438a94"
    size = xy(448, 11)
    with Image.new("RGB", size, dark) as bar, Image.new("L", size) as mask:
        pen = ImageDraw.Draw(bar)
        for part in moon["parts"]:
            if not part["up"]:
                continue
            factor = min(1, part["loss"] / .50)
            color = tuple(round(a + (b - a) * factor) for a, b in
                          zip((157, 129, 88), (255, 228, 155)))
            a, b = (round((px(part[key])-36)*S) for key in ("time", "end"))
            if b > a:
                pen.rectangle((a, 0, b-1, size[1]-1), color)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, size[0]-1, size[1]-1), size[1]//2, fill=255)
        c.image.paste(bar, xy(36,y), mask)
    for t, _ in moon["events"]:
        x = px(t)
        c.line(x, y - 2, x, y + 13, WHITE, 1.2)

    events = "  ·  ".join(event_time(t, report) + " " + name for t, name in moon["events"])
    dark_seconds = sum((end - start).total_seconds() for start, end in moon["dark"])
    if moon["eclipse"]:
        events = "月食  ·  " + (events or "月亮整夜在地平线上方")
    if not events:
        events = "整夜无月光干扰" if dark_seconds else "月亮整夜在地平线上方"
    c.tx(35, top + 251, events, 13.5, INK, True, limit=289)
    detail = ("无月 " + duration_text(dark_seconds) if dark_seconds
              else f"最高仰角约 {max(0, moon['maxAltitude']):.0f}°")
    c.tx(485, top + 251, detail, 12.5, TEAL if dark_seconds else "#ffda99", True, "rm", 158)
    c.box(35, top + 276, 49, top + 284, 2, dark)
    c.tx(56, top + 280, "无月", 11.5, MUTED)
    c.box(105, top + 276, 119, top + 284, 2, "#efc98c")
    c.tx(126, top + 280, "有月，越亮干扰越强", 11.5, MUTED)


def verdict(report):
    halves = report["halves"]
    incomplete = any(r.get("missing") or r.get("score") is None for r in report["rows"])
    if incomplete:
        return "部分预报缺失，建议临近时复查"
    a, b = halves
    if not a or not b:
        return "可用预报时段有限"
    if a["wet"] and b["wet"]:
        return "有雨雪或雾的风险，留意临近预报"
    if a["risk"] > 55 and b["risk"] > 55:
        return "云层遮挡较多，晴空难以持续"
    hint = moon_hint(report)
    if hint:
        return hint
    if b["score"] - a["score"] >= 5:
        if b["area"] + 8 < a["area"]:
            return "后半夜云量减少，观测条件更好"
        return "后半夜观星条件更好"
    if a["score"] - b["score"] >= 5:
        if a["area"] + 8 < b["area"]:
            return "后半夜云量增多，前半夜更好"
        return "前半夜观星条件更好"
    if max(a["maxGust"], b["maxGust"]) >= 10:
        return "阵风较强，长曝光容易受影响"
    if min(a["dew"], b["dew"]) < 55:
        return "空气湿度较高，留意结露"
    if min(a["transparency"], b["transparency"]) < 65:
        return "通透度偏低，暗星较难辨认"
    if min(a["score"], b["score"]) >= 70:
        return "整夜观测条件较稳定"
    return "观测条件有波动，留意短时来云"


def overview(c, report):
    style = night_style(report)
    if style.label not in ("较差", "不宜"):
        c.header_stars()
    score = report["score"]
    best = report["best"]
    start, _, end = map(minute, report["night"])
    name = report["place"]["name"].split("·")
    c.brand(18, 22, "观星指数")
    c.tx(
        502,
        22,
        f"{start:%Y.%m.%d}   星期{'一二三四五六日'[start.weekday()]}",
        12.5,
        MUTED,
        True,
        "rm",
    )
    c.tx(17, 59, name[-1] + " · 观星指数", 27, INK, True, limit=486)
    c.tx(18, 91, " · ".join(name[:-1]) or "观星天气预报", 12.5, MUTED, limit=270)
    c.tx(
        502,
        91,
        "北京时间  ·  UTC+8",
        12.5,
        MUTED,
        False,
        "rm",
        224,
    )
    top = 114
    draw_sky(c.image, xy(14, top, 492, 161), style, radius=18 * S)
    accent = PALETTES[style.label][-1]
    soft = "#c1d2ea"
    moon = report.get("moon")
    c.tx(35, top + 27, "整夜评分" if moon else "天气评分", 13, soft, True)
    c.tx(
        31,
        top + 70,
        score if score is not None else "—",
        54,
        accent,
        True,
        limit=72,
        mono=score is not None,
    )
    c.tx(139, top + 81, "/100", 13, soft, False, "rm", mono=True)
    c.line(159, top + 23, 159, top + 95, "#4b6288", 0.8)
    if best:
        best = tuple(map(minute, best))
        label = "推荐观星时段" + ("  ·  次日" if best[0].date() != start.date() else "")
        window = f"{best[0]:%H:%M}–{best[1]:%H:%M}"
        if best[0].date() != best[1].date():
            window = f"{best[0]:%H:%M}–次日 {best[1]:%H:%M}"
        c.tx(181, top + 27, label, 13, soft, True)
        c.tx(179, top + 67, window, 26, WHITE, True, limit=212, mono="次" not in window)
    else:
        c.tx(181, top + 27, "观测建议", 13, soft, True)
        headline = {
            "较差": "观测条件不稳定",
            "不宜": "不建议观星",
            "缺测": "仅供逐时参考",
        }.get(style.label, "暂无稳定观星时段")
        if moon_limited(report):
            headline = "暗星较难观测" if not report["moon"]["eclipse"] else "留意月食时段"
        c.tx(
            180,
            top + 58,
            headline,
            20,
            WHITE,
            True,
        )
        c.tx(
            181,
            top + 85,
            (
                "余下时间不足两小时"
                if end - report["issued"] < 2 * H
                else "月光让夜空变亮" if moon_limited(report)
                else "没有连续两小时达到 60 分"
            )
            if score is not None
            else "可用时段不足",
            12.5,
            soft,
        )
    label = style.label
    c.box(
        35,
        top + 110,
        90,
        top + 137,
        7,
        accent,
    )
    c.tx(62, top + 123, label, 14, "#48361d", True, "mm")
    c.tx(102, top + 123, verdict(report), 13.5, WHITE, False, limit=260)
    if moon:
        c.tx(485, top + 123, f"{moon['phase']}  {moon['lit']:.0%}", 13.5,
             "#f7e8c5", True, "rm", 105)


def timeline(c, top, report):
    dusk, mid, dawn = report["night"]
    duration = duration_text((dawn - dusk).total_seconds())
    c.card(top, 302, "01", "天文夜", duration)
    for t, title, x, anchor in [
        (dusk, "天文昏影终", 35, "lm"),
        (mid, "夜间中点", 260, "mm"),
        (dawn, "天文晨光始", 485, "rm"),
    ]:
        c.tx(x, top + 65, title, 13, MUTED, anchor=anchor)
        c.tx(x, top + 91, clock(t), 21, INK, True, anchor, mono=True)
    x0, x1 = 36, 484
    y0 = top + 185

    def px(u):
        return x0 + (x1 - x0) * ((u - dusk) / (dawn - dusk))

    for x in [x0, (x0 + x1) / 2, x1]:
        for y in range(top + 112, y0, 6):
            c.line(x, y, x, y + 2, "#455b79", 0.7)
    c.line(x0, y0, x1, y0, "#40536d")
    for r in report["rows"]:
        a = max(dusk, r["time"])
        b = min(dawn, r["time"] + H)
        left, right = px(a), px(b)
        margin = min((right - left) / 6, 2)
        bottom = y0 - 2
        if r["score"] is None:
            if right - left > 10:
                c.tx((left + right) / 2, bottom - 20, "—", 11, MUTED, False, "mm")
            continue
        score = r.get("observingScore", r["score"])
        col = "#73dac8" if score >= 70 else "#eac17d" if score >= 55 else "#a47c85"
        y = bottom - 5 - 0.63 * score
        if right - left > 1:
            c.box(
                left + margin,
                y,
                right - margin,
                bottom,
                min(3, (right - left) / 4),
                col,
            )
    if report["best"]:
        a, b = report["best"]
        c.box(px(a), y0 + 3, px(b), y0 + 6, 1.5, "#cfbcff")
    tick = 2 if dawn - dusk <= 13 * H else 3
    for r in report["rows"]:
        t = r["time"]
        if t.hour % tick == 0 and x0 + 17 < px(t) < x1 - 17:
            c.tx(px(t), top + 204, t.strftime("%H时"), 10.5, MUTED, False, "mm")
    moon_strip(c, top, report, px)
    if report["best"]:
        c.line(316, top + 280, 332, top + 280, "#cfbcff", 2.5)
        c.tx(340, top + 280, "推荐", 11.5, "#cfbcff")
    c.tx(485, top + 280, "柱越高越适宜", 11.5, MUTED, False, "rm")
    return top + 316


def polar(c, x, y, coverage, area):
    colors = CLOUD_COVER.rgba(coverage)[..., :3].tolist()
    for ring, bins in enumerate(colors):
        for sector, rgb in enumerate(bins):
            r1 = 22 + ring * 12
            r2 = r1 + 11.1
            a = sector * 45 - 90
            theta = [math.radians(a + k * 2.15) for k in range(-10, 11)]
            path = [xy(x + r2 * math.cos(t), y + r2 * math.sin(t)) for t in theta]
            path.extend(
                xy(x + r1 * math.cos(t), y + r1 * math.sin(t)) for t in reversed(theta)
            )
            c.draw.polygon(path, fill=tuple(rgb))
    c.tx(x, y, fmt(area) + "%", 13, INK, True, "mm", 40, True)
    for j, direction in enumerate("北东南西"):
        angle = j * math.pi / 2
        c.tx(
            x + 82 * math.sin(angle),
            y - 81 * math.cos(angle),
            direction,
            11.5,
            MUTED,
            True,
            "mm",
        )


def draw_cloud(c, field, x, y, size, radius_km):
    # Local distance guides and a central pin. No geographic or political features.
    span = round(size * S)
    with heatmap(field, span) as tile, Image.new("L", (span, span)) as mask:
        ImageDraw.Draw(mask).rounded_rectangle(
            (0, 0, span - 1, span - 1), radius=round(11 * S), fill=255
        )
        c.image.paste(tile, xy(x, y), mask)
    c.draw.rounded_rectangle(
        xy(x, y, x + size, y + size), radius=11 * S, outline="#465b78", width=2
    )
    cx, cy = x + size / 2, y + size / 2
    guide = ImageDraw.Draw(c.image, "RGBA")
    for r in (0.25 * size, 0.498 * size):
        guide.ellipse(
            xy(cx - r, cy - r, cx + r, cy + r), outline=(198, 222, 248, 89), width=2
        )
    for k in range(4):
        angle = k * math.pi / 2
        for l in range(14, int(size / 2) - 4, 7):
            guide.line(
                [
                    xy(cx + r * math.cos(angle), cy + r * math.sin(angle))
                    for r in (l, l + 3)
                ],
                fill=(213, 236, 255, 84),
                width=2,
            )
    c.draw.ellipse(
        xy(cx - 7, cy - 7, cx + 7, cy + 7), fill="#0e203b", outline="#fff1c4", width=3
    )
    c.draw.ellipse(xy(cx - 3, cy - 3, cx + 3, cy + 3), fill="#ffcc74")
    # Direction and distance belong to the diagram rather than the data field.
    c.box(x + 8, y + 8, x + 29, y + 32, 5, "#172941")
    c.tx(x + 18.5, y + 20, "北", 11, INK, True, "mm")
    length = size / 4
    c.box(x + 8, y + size - 24, x + length + 18, y + size - 6, 4, "#15253f")
    c.tx(
        x + 13 + length / 2,
        y + size - 15,
        f"{radius_km // 2} km",
        10.5,
        INK,
        True,
        "mm",
        mono=True,
    )
    c.line(x + 13, y + size - 6, x + 13 + length, y + size - 6, WHITE, 1.3)


def cloud_legend(c, y):
    left, width = 76, 264
    c.tx(34, y - 5, "少云", 12, INK)
    with Image.fromarray(CLOUD_COVER.table()[None, :, :3]) as ramp:
        with ramp.resize(xy(width, 8), Image.Resampling.NEAREST) as strip:
            c.image.paste(strip, xy(left, y - 9))
    for pct in (0, 25, 50, 75, 100):
        x = left + width * pct / 100
        c.tx(x, y + 10, f"{pct}%", 11, MUTED, anchor="mm", mono=True)
    c.tx(355, y - 5, "多云", 12, INK)
    c.draw.ellipse(xy(432, y - 3, 438, y + 3), fill="#ffcc74")
    c.tx(484, y, "观测点", 12, MUTED, False, "rm")


def cloud_card(c, top, report, clouds):
    source = (
        clouds["source"] + "  ·  半径 100 km"
        if clouds
        else "81 点分区示意  ·  半径 100 km"
    )
    c.card(top, 370, "02", "周边云量预报", source)
    night = report["night"]
    for i, (a, b) in enumerate(itertools.pairwise(night)):
        x = 30 + i * 236
        t = top + 89
        c.tx(x + 4, top + 64, ("前半夜", "后半夜")[i], 15, INK, True)
        c.tx(
            x + 218,
            top + 64,
            clock(a) + "–" + clock(b),
            13,
            MUTED,
            False,
            "rm",
            mono=True,
        )
        if clouds:
            draw_cloud(c, clouds["mean"][i], x, t, 224, 100)
        else:
            values = weighted_rows(report["rows"], a, b)
            duration = sum(dt for _, dt in values)
            if report["halves"][i] is None or not duration:
                c.tx(x + 112, t + 112, "云量资料不足", 13, MUTED, False, "mm")
                continue
            means = [
                [
                    sum(r["cloud"]["coverage"][k][j] * dt for r, dt in values)
                    / duration
                    for j in range(8)
                ]
                for k in range(4)
            ]
            polar(c, x + 112, t + 112, means, report["halves"][i]["area"])
    if clouds:
        cloud_legend(c, top + 341)
    else:
        c.tx(
            260,
            top + 340,
            "网格图暂缺，改用分区统计。黄褐色少云，灰白色多云。",
            12,
            MUTED,
            False,
            "mm",
        )
    return top + 384


def condition_level(score, cuts=(80, 55)):
    return 0 if score >= cuts[0] else 1 if score >= cuts[1] else 2


def describe(half, key):
    if not half or half[key] is None:
        return "资料不足", MUTED
    n = half[key]
    if key == "risk":
        if half["wet"]:
            return "有雨雪或雾的风险", "#ffb29b"
        n = 100 - n
    cuts, labels = {
        "risk": ((80, 55), ("少云", "时有遮挡", "遮挡明显")),
        "transparency": ((80, 60), ("通透", "略有影响", "通透度低")),
        "wind": ((80, 55), ("风小", "留意阵风", "阵风较强")),
        "dew": ((80, 50), ("风险低", "可能结露", "易结露")),
    }[key]
    level = condition_level(n, cuts)
    return labels[level], CONDITION_COLORS[level]


def seeing_forecast(half):
    rank = half.get("seeingRank") if half else None
    if rank is None:
        return "暂无预报", MUTED
    level = condition_level(SEEING[rank - 1])
    label = ("稳定", "一般", "抖动明显")[level]
    return f"{label}  {SEEING_LABELS[rank - 1]}", CONDITION_COLORS[level]


def air_value(half, key):
    value = half.get(key) if half else None
    if value is None:
        return "暂无预报", MUTED
    # Rate each half-night mean on its own observing curve, independently of AQI.
    level = condition_level(curve(key, value))
    text = f"{value:.1f} μg/m³" if key == "pm" else f"{value:.2f}"
    return text, CONDITION_COLORS[level]


def condition_rows(halves, clouds=None, moon=None):
    keys = [
        ("risk", "云层遮挡"),
        ("transparency", "大气透明度"),
        ("wind", "风力影响"),
        ("dew", "结露风险"),
    ]
    changed = []
    shared = []
    if clouds and all(halves):
        changed.append(
            (
                "周边云量",
                *((fmt(square_mean(field)) + "%", INK) for field in clouds["mean"]),
            )
        )
    for key, title in keys:
        if key == "wind" and all(halves) and max(h["maxGust"] for h in halves) >= 8:
            changed.append(
                (
                    "最大阵风",
                    *(
                        (
                            fmt(h["maxGust"], 1) + " m/s",
                            "#f5cf8f" if h["maxGust"] >= 10 else INK,
                        )
                        for h in halves
                    ),
                )
            )
            continue
        a, b = (describe(h, key) for h in halves)
        if a != b or a[0] == "资料不足":
            changed.append((title, a, b))
        elif key == "risk":
            shared.append(
                {
                    "少云": "少云",
                    "时有遮挡": "云层时有遮挡",
                    "遮挡明显": "云层遮挡明显",
                }.get(a[0], a[0])
            )
        elif key == "wind" and a[0] != "风小":
            shared.append(a[0])
        else:
            shared.append(
                {"transparency": "大气", "wind": "", "dew": ""}[key]
                + a[0]
                if key != "dew"
                else {"风险低": "不易结露", "可能结露": "可能结露", "易结露": "易结露"}[
                    a[0]
                ]
            )
    if not changed:
        changed = [("周边云量", *((fmt(h["area"]) + "%", INK) for h in halves))]
    if moon:
        changed.append(("月光干扰", *(moon_label(v) for v in moon["halves"])))
    changed.append(("视宁度预报", *(seeing_forecast(h) for h in halves)))
    air = [
        ("PM2.5", *(air_value(h, "pm") for h in halves)),
        ("气溶胶光学厚度 AOD", *(air_value(h, "aod") for h in halves)),
    ]
    sections = [
        (("观测条件", "前半夜", "后半夜"), changed),
        (("空气质量", "前半夜均值", "后半夜均值"), air),
    ]
    height = 80 + sum(40 + 28 * len(rows) for _, rows in sections)
    return sections, shared, height + (42 if shared else 11)


def details(c, top, report, conditions):
    halves = report["halves"]
    sections, shared, h = conditions
    if not all(halves):
        note = "部分资料缺失，半夜汇总仅展示覆盖充分的时段。"
    elif any(h["wet"] for h in halves):
        note = "预报有降水或低能见度风险，临近观测请先复查。"
    elif any((r.get("cloud", {}).get("difference") or 0) > 40 for r in report["rows"]):
        note = "两套云量预报分歧明显，出发前再看一次云图。"
    elif max(h["maxGust"] for h in halves) >= 8:
        note = "长曝光留意阵风，尽量选背风处架设三脚架。"
    elif min(h["dew"] for h in halves) < 60:
        note = "接近露点，长时间拍摄请注意镜头结露。"
    elif max(h["risk"] for h in halves) > 55:
        note = "云层可能中断连续观测，优先选择少云时段。"
    elif moon_limited(report):
        note = "背向月亮观测，避开有路灯的方向。"
    else:
        note = "观测暗星时，尽量选择背离月亮的方向。" if report.get("moon") and any(
            r["up"] for r in report["moon"]["parts"]) else "注意周围灯光和观测方向上的遮挡。"
    c.card(top, h, "04", "观测条件", "前半夜与后半夜对比")
    c.tx(34, top + 60, note, 13.5, INK, True, limit=451)
    y0 = top + 80
    for (heading, first, second), rows in sections:
        c.box(30, y0, 490, y0 + 28, 7, "#213650")
        c.tx(44, y0 + 14, heading, 12.5, INK, True)
        c.tx(253, y0 + 14, first, 12, MUTED, True, "mm")
        c.tx(409, y0 + 14, second, 12, MUTED, True, "mm")
        for j, (key, left, right) in enumerate(rows):
            y = y0 + 46 + 28 * j
            if j:
                c.line(39, y - 14, 481, y - 14, LIGHT, 0.6)
            c.tx(44, y, key, 13.5, INK, limit=132)
            for x, (label, col) in zip((253, 409), (left, right)):
                c.tx(x, y, label, 14, col, True, "mm", 145)
        y0 += 40 + 28 * len(rows)
    if shared:
        c.line(34, top + h - 43, 486, top + h - 43, LIGHT, 0.6)
        c.tx(34, top + h - 23, "整夜", 12, TEAL, True)
        c.tx(78, top + h - 23, "   ·   ".join(shared), 12.5, MUTED, limit=407)
    return top + h + 14


def light_card(c, top, mag):
    c.card(top, 166, "03", "光污染", "独立参考  ·  不计分")
    reading = pollution(mag)
    if reading is None:
        c.tx(35, top + 88, "暂无本地夜空亮度模型数据", 15, MUTED)
        return top + 180
    idx, lpi = reading
    _, zone, desc = ZONES[idx]
    c.tx(34, top + 69, zone + " 级区", 24, TEAL, True)
    c.tx(134, top + 70, desc, 15, INK, True)
    c.tx(486, top + 69, f"LPI  {lpi:.2f}", 15, INK, True, "rm", mono=True)
    for k, (_, z, _) in enumerate(ZONES):
        x = 34 + k * 56.8
        if k == idx:
            c.box(x - 3, top + 91, x + 55, top + 120, 6, "#15243b", TEAL)
        c.box(x, top + 94, x + 52, top + 117, 5, PALETTE[k])
        c.tx(x + 26, top + 105, z, 12, WHITE, True, "mm", mono=True)
    c.tx(34, top + 141, "波特尔参考等级，级数越小越暗", 11, MUTED)
    c.tx(486, top + 141, f"天顶亮度 {mag:.2f} mag/arcsec²", 11, MUTED, False, "rm")
    return top + 180


def render(report, clouds=None):
    conditions = condition_rows(report["halves"], clouds, report.get("moon"))
    c = Canvas(289 + 316 + 384 + conditions[2] + 14 + 180 + 66)
    try:
        overview(c, report)
        y = timeline(c, 289, report)
        y = cloud_card(c, y, report, clouds)
        y = light_card(c, y, report["light"])
        y = details(c, y, report, conditions)
        foot = "月面照亮比例取夜间中点  ·  月出月落未计山体遮挡" if report.get("moon") else "月光资料暂缺  ·  仅评估天气"
        c.tx(18, y + 8, foot, 11.5, MUTED, limit=326)
        c.tx(
            502, y + 8, f"{report['issued']:%m-%d %H:%M} 生成", 11.5, MUTED, False, "rm"
        )
        c.line(18, y + 25, 502, y + 25, "#2c3d55")
        c.tx(
            18,
            y + 44,
            "Open-Meteo  /  ECMWF  /  GFS  /  CAMS  /  7Timer!  /  Lorenz 2025  /  Astronomy Engine",
            11,
            MUTED,
            limit=481,
        )
        with io.BytesIO() as buf:
            c.image.save(buf, format="PNG", compress_level=5)
            return buf.getvalue()
    finally:
        c.image.close()


def whole_night(report, clouds):
    """The central half-width crop of the same forecasts as the two card panels."""
    if clouds is None:
        raise ValueError("STAR_CLOUD_MAP")
    c = Canvas(674)
    try:
        c.header_stars()
        dusk, _, dawn = report["night"]
        name = report["place"]["name"].split("·")[-1]
        c.brand(22, 25, "观星天气")
        c.tx(
            498, 25, minute(dusk).strftime("%Y.%m.%d"), 12, MUTED, True, "rm", mono=True
        )
        c.tx(21, 64, name + " · 整夜云图", 26, INK, True, limit=480)
        c.tx(
            22,
            102,
            f"{clock(dusk)} — {'次日 ' if minute(dawn).date() != minute(dusk).date() else ''}{clock(dawn)}  北京时间",
            14,
            MUTED,
        )
        c.tx(498, 102, "100 × 100 km", 14, INK, True, "rm")
        # The precise night halves have identical durations.
        side = clouds["mean"].shape[-1]
        q = side // 4
        field = clouds["mean"].mean(axis=0)[q:-q, q:-q]
        draw_cloud(c, field, 22, 122, 476, 50)
        cloud_legend(c, 618)
        c.line(24, 640, 496, 640, LIGHT)
        c.tx(24, 655, "整夜平均云量预报", 11.5, MUTED)
        c.tx(496, 655, clouds["source"] + "  /  Open-Meteo", 11.5, MUTED, False, "rm")
        with io.BytesIO() as buf:
            c.image.save(buf, format="PNG", compress_level=5)
            return buf.getvalue()
    finally:
        c.image.close()


def stargazing_card(city, day, request_id, now, view="summary"):
    from light_pollution import resolve

    place = resolve(city)
    if view == "clouds":
        bounds = astronomical_night(now, place["latitude"], place["longitude"], day)
        if not bounds:
            raise ValueError("STAR_NO_NIGHT")
        report = {
            "night": bounds,
            "issued": now.astimezone(TZ),
            "place": place,
            "rows": [{"time": t} for t in night_hours(bounds)],
        }
        data = whole_night(report, night_clouds(report))
    elif view == "summary":
        report = forecast(place, now, day)
        data = render(report, night_clouds(report))
    else:
        raise ValueError("STAR_VIEW")
    return {"text": "", **publish(request_id, "png", data)}
