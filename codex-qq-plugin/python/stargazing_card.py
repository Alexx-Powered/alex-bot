"""Render a square observing-weather card from the public forecast, without a basemap."""

import io
import math
import random
from functools import lru_cache

from PIL import Image, ImageDraw, ImageFont
from render_fonts import font_path
from stargazing_data import forecast
from stargazing_score import SEEING_LABELS, H, grade
from worker_artifacts import publish

S = 2
INK = "#ebf2ff"
SOFT = "#adbed8"
MUTED = "#8ea8c7"
MINT = "#7feaCE"
GOLD = "#ffcd81"
LINE = "#314563"


def tone(score):
    if score is None:
        return MUTED
    return (
        "#75e1cf"
        if score >= 70
        else GOLD
        if score >= 55
        else "#ff978d"
        if score < 40
        else "#ffc28e"
    )


@lru_cache(maxsize=60)
def font(px, bold):
    return ImageFont.truetype(font_path(bold), px * S)


def explanation(r):
    c = r["cloud"]
    if r["reason"] and r["reason"] != "资料不全":
        return r["reason"] + "，限制本时段评分。"
    if (c["difference"] or 0) >= 30:
        return "两套云量预报分歧较大，出发前宜复查云图。"
    if c["local"] > 70:
        return "目标点云层遮挡明显，连续晴空机会较少。"
    if (c["upwind"] or 0) > 55 and c["upwind"] > c["near"] + 15:
        return "上风向有较多云，需留意云带移入。"
    if c["pulse"] >= 35 and c["pulse"] > c["near"] + 12:
        return "周边有间歇性云层，头顶晴也可能短时受遮挡。"
    if c["regional"] > c["local"] + 12:
        return "周边云较多，目标点短暂放晴仍有遮挡风险。"
    if c["risk"] >= 32:
        return "云量影响明显，观测窗口可能中断。"
    if r["transparency"] < 70:
        return "透明度偏低，暗星和银河细节容易受到影响。"
    if r["windScore"] < 65:
        return "风力影响较大，长曝光容易受扰。"
    if r["dewScore"] < 55:
        return "温度接近露点，镜头容易结露或结霜。"
    if r["seeingScore"] is not None and r["seeingScore"] < 65:
        return "视宁度一般，行星高倍观测容易受扰。"
    return "天气条件较好，观测前还需留意月光与现场遮挡。"


def render(report):
    rows = report["rows"]
    score = report["score"]
    focus = report["focus"]
    best = report["best"]
    start = rows[0]["time"]
    end = rows[-1]["time"] + H
    v = focus["met"]
    image = Image.new("RGB", (1000 * S, 1000 * S), "#0a1428")
    draw = ImageDraw.Draw(image)

    def xy(*vals):
        return tuple(round(x * S) for x in vals)

    def tx(x, y, s, size=18, color=INK, bold=False, anchor="lm", limit=None):
        face = font(size, bold)
        if limit:
            while size > 11 and draw.textlength(s, font=face) > limit * S:
                size -= 1
                face = font(size, bold)
            if draw.textlength(s, font=face) > limit * S:
                while s and draw.textlength(s + "…", font=face) > limit * S:
                    s = s[:-1]
                s += "…"
        draw.text(xy(x, y), s, fill=color, font=face, anchor=anchor)

    def line(x, y, z, h, color=LINE, w=1):
        draw.line(xy(x, y, z, h), fill=color, width=w * S)

    def box(x, y, z, h, r, color):
        draw.rounded_rectangle(xy(x, y, z, h), radius=round(r * S), fill=color)

    # Small decorative star field, not a sky chart.
    for y in range(270):
        p = (1 - y / 270) ** 1.4
        line(
            0, y, 1000, y, (10 + round(10 * p), 20 + round(24 * p), 40 + round(46 * p))
        )
    rng = random.Random(731)
    for i in range(95):
        x = rng.randrange(4, 996)
        y = rng.randrange(4, 240)
        if x < 790 and y > 32:
            continue
        rad = rng.choice((0.5, 0.7, 0.9, 1.2))
        draw.ellipse(
            xy(x - rad, y - rad, x + rad, y + rad),
            fill=rng.choice(("#6789bb", "#5379a6", "#a3bde4")),
        )
    for x, y, k in [(903, 142, 12), (866, 195, 6), (932, 107, 5)]:
        draw.polygon(
            [
                xy(x, y - k),
                xy(x + 0.18 * k, y - 0.18 * k),
                xy(x + 0.8 * k, y),
                xy(x + 0.18 * k, y + 0.18 * k),
                xy(x, y + k),
                xy(x - 0.18 * k, y + 0.18 * k),
                xy(x - 0.8 * k, y),
                xy(x - 0.18 * k, y - 0.18 * k),
            ],
            fill="#b9e5ff",
        )
    name = report["place"]["name"]
    tx(44, 52, name + "  ·  观星指数", 33, INK, True, limit=600)
    tx(956, 49, "观星天气   /   V1.0", 17, SOFT, True, "rm")
    tx(
        45,
        96,
        f"{start:%m月%d日 %H:%M} — {end:%m月%d日 %H:%M}   ·   北京时间",
        18,
        SOFT,
    )
    tx(42, 177, str(score) if score != None else "—", 90, tone(score), True, limit=174)
    tx(218, 192, "/ 100", 21, SOFT, True)
    line(304, 138, 304, 217, "#425b80", 1)
    tx(
        338,
        153,
        grade(score) if score is not None else "仅供逐时参考",
        29,
        tone(score),
        True,
    )
    if best:
        txt = f"推荐时段   {best[0]:%H:%M} — {best[1]:%H:%M}"
    elif score is not None:
        txt = "没有连续两小时都达到 60 分"
    else:
        txt = "完整时段不足，暂不评整夜指数"
    tx(338, 199, txt, 24, INK, True, limit=490)
    box(25, 250, 975, 651, 22, "#121f36")
    tx(50, 286, "逐时观星条件", 23, INK, True)
    tx(948, 287, "分数越高越好   ·   云量单位为 %", 16, SOFT, False, "rm")
    n = len(rows)
    x0 = 214
    step = 734 / n
    for y in (337, 399, 461):
        line(x0, y, 948, y, "#2a3a53")
    for y, s in [(336, "100"), (398, "50"), (460, "0")]:
        tx(194, y, s, 14, MUTED, False, "rm")
    tx(51, 393, "时段分数", 17, SOFT, True)
    for j, lbl in enumerate(("目标点  IFS", "目标点  GFS", "周边 100 km", "周边峰值")):
        tx(51, 529 + 32 * j, lbl, 17, SOFT, False)
    for i, row in enumerate(rows):
        left = x0 + i * step
        x = left + step / 2
        t = row["time"]
        value = row["score"]
        active = best and best[0] <= t < best[1]
        if active:
            box(left + 1, 483, left + step - 1, 509, 6, "#214b50")
        if t.hour == 0 and i:
            line(left, 325, left, 636, "#52698a")
        width = min(step * 0.62, 42)
        if value is not None:
            y = 461 - max(2, value * 1.21)
            box(
                x - width / 2, y, x + width / 2, 461, min(5, (461 - y) / 2), tone(value)
            )
            tx(
                x,
                y - 14,
                str(value),
                min(19, int(step * 0.49)),
                tone(value),
                True,
                "mm",
            )
        else:
            tx(x, 442, "—", 15, MUTED, False, "mm")
        tx(
            x,
            496,
            f"{t:%H}",
            min(18, int(step * 0.49)),
            MINT if active else INK,
            True,
            "mm",
        )
        cl = row.get("cloud", {})
        m = cl.get("pointForecasts", {})
        for j, num in enumerate(
            (m.get("ecmwf_ifs"), m.get("gfs_seamless"), cl.get("area"), cl.get("pulse"))
        ):
            y = 529 + 32 * j
            if num is not None:
                color = (
                    "#172f42"
                    if num < 20
                    else "#233753"
                    if num < 50
                    else "#39425c"
                    if num < 75
                    else "#514358"
                )
                box(left + 2, y - 15, left + step - 2, y + 15, 5, color)
            tx(
                x,
                y,
                str(math.floor(num + 0.5)) if num is not None else "—",
                min(17, int(step * 0.4)),
                INK if num is not None else MUTED,
                False,
                "mm",
            )
    tx(50, 496, "时段起点", 16, MUTED)
    tx(
        47,
        675,
        "点位取整点云量，周边取该小时面积均值。周边峰值取前后 4 个整点各处最大云量，再按距离加权。",
        15,
        SOFT,
        limit=915,
    )
    box(25, 704, 975, 899, 22, "#121f36")
    tx(49, 737, f"{focus['time']:%H:%M} — {focus['time'] + H:%H:%M}", 21, INK, True)
    tx(239, 737, explanation(focus), 17, SOFT, limit=700)
    line(49, 766, 949, 766)
    seeing = SEEING_LABELS[v["seeing"] - 1] if v["seeing"] else "缺测"

    def fmt(key, digits):
        return "缺测" if v[key] is None else f"{v[key]:.{digits}f}"

    values = [
        ("PM2.5  ·  µg/m³", fmt("pm", 1)),
        ("AOD  ·  550 nm", fmt("aod", 3)),
        ("能见度  ·  km", fmt("vis", 1)),
        ("视宁度预报", seeing),
        ("风 / 阵风  ·  m/s", fmt("wind", 1) + " / " + fmt("gust", 1)),
    ]
    for i, (key, value) in enumerate(values):
        x = 136 + 182 * i
        tx(x, 793, key, 15, SOFT, False, "mm")
        tx(x, 828, value, 23, INK, True, "mm", 158)
    gap = any(r.get("missing") or r.get("score") is None for r in rows)
    tx(
        49,
        870,
        f"降水概率 {v['pop']:.0f}%    ·    湿度 {v['rh']:.0f}%    ·    温度与露点差 {v['spread']:.1f} °C",
        16,
        SOFT,
        limit=615,
    )
    tx(
        949,
        870,
        "部分资料缺失" if gap else "双模式云量  ·  81 个点",
        16,
        GOLD if gap else MINT,
        False,
        "rm",
    )
    light = (
        "暂无数据" if report["light"] is None else f"{report['light']:.2f} mag/arcsec²"
    )
    tx(
        44,
        928,
        "光污染参考   " + light + "   ·   Lorenz 2025   ·   不计分",
        17,
        SOFT,
        limit=680,
    )
    tx(955, 928, "月光未计入", 16, MUTED, False, "rm")
    line(45, 950, 954, 950)
    tx(
        44,
        973,
        "Open-Meteo  /  ECMWF IFS  /  NOAA GFS  /  CAMS  /  7Timer!",
        15,
        MUTED,
        limit=692,
    )
    tx(955, 973, f"{report['issued']:%m-%d %H:%M} 生成", 15, MUTED, False, "rm")
    with io.BytesIO() as buf:
        image.save(buf, format="PNG", compress_level=5)
        image.close()
        return buf.getvalue()


def stargazing_card(city, day, request_id, now):
    from light_pollution import resolve

    report = forecast(resolve(city), now, day)
    return {"text": "", **publish(request_id, "png", render(report))}
