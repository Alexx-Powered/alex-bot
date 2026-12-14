"""Long, phone-readable observing report. Polar plots are charts of model samples."""

import io
import math
import random
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from render_fonts import font_path
from stargazing_data import forecast
from stargazing_score import AREA, SEEING_LABELS, H, grade
from worker_artifacts import publish

S = 3
WIDTH = 520
INK = "#ecf3ff"
MUTED = "#afc0d9"
TEAL = "#83e2cd"
LIGHT = "#31445e"
BG = "#0b1529"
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
CLOUD_COLORS = ("#273d59", "#396286", "#548db2", "#92c3da", "#def3f7")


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


def cloud_tone(value):
    return CLOUD_COLORS[sum(value >= stop for stop in (10, 25, 50, 75))]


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


def sky_art(c, top):
    # A decorative ridgeline, independent of location and of forecast data.
    w, h = 492, 161
    with Image.new("RGB", xy(w, h)) as sky, Image.new("L", xy(w, h)) as mask:
        draw = ImageDraw.Draw(sky)
        for x in range(w * S):
            f = x / (w * S)
            draw.line(
                (x, 0, x, h * S),
                fill=(22 + round(34 * f), 44 + round(37 * f), 79 + round(53 * f)),
            )
        rng = random.Random(26)
        for _ in range(130):
            x, y = rng.uniform(0, w), rng.uniform(0, h)
            if (x < 372 and y < 96) or y > 138:
                continue
            r = rng.uniform(0.28, 0.84)
            draw.ellipse(
                xy(x - r, y - r, x + r, y + r),
                fill=rng.choice(["#7993bf", "#a1b4dc", "#c7d9f2"]),
            )
        # One small, decorative constellation outside the reading area.
        stars = [
            (368, 38),
            (389, 45),
            (401, 33),
            (420, 35),
            (431, 31),
            (451, 39),
            (442, 51),
            (420, 35),
        ]
        draw.line([xy(*pt) for pt in stars], fill="#778db7", width=1)
        for x, y in stars:
            draw.ellipse(xy(x - 1.35, y - 1.35, x + 1.35, y + 1.35), fill="#dce7fb")
        for x, y, a in ((431, 31, 4), (389, 45, 3), (454, 60, 2.4), (341, 89, 2.6)):
            draw.polygon(
                [
                    xy(
                        x + math.cos(i * math.pi / 4) * (1 if i % 2 else a),
                        y + math.sin(i * math.pi / 4) * (1 if i % 2 else a),
                    )
                    for i in range(8)
                ],
                fill="#ffeec8",
            )

        def poly(p, color):
            draw.polygon([xy(x, y) for x, y in p], fill=color)

        poly(
            [
                (0, 142),
                (102, 119),
                (149, 124),
                (190, 106),
                (238, 126),
                (299, 97),
                (340, 115),
                (370, 92),
                (431, 110),
                (492, 64),
                (492, h),
                (0, h),
            ],
            "#445b82",
        )
        poly(
            [
                (230, 143),
                (315, 115),
                (345, 119),
                (383, 90),
                (394, 92),
                (421, 67),
                (435, 85),
                (440, 84),
                (468, 108),
                (492, 95),
                (492, h),
                (230, h),
            ],
            "#7792af",
        )
        poly(
            [
                (310, 145),
                (383, 90),
                (394, 92),
                (421, 67),
                (451, 103),
                (474, 115),
                (492, 108),
                (492, h),
                (310, h),
            ],
            "#344868",
        )
        poly(
            [
                (359, 109),
                (383, 90),
                (394, 92),
                (421, 67),
                (405, 94),
                (395, 98),
                (399, 91),
                (383, 103),
                (385, 96),
            ],
            "#a2b9d3",
        )
        poly(
            [
                (383, 90),
                (394, 92),
                (421, 67),
                (411, 81),
                (414, 82),
                (403, 87),
                (406, 82),
                (394, 95),
            ],
            "#e6e4cf",
        )
        poly(
            [
                (421, 67),
                (435, 85),
                (440, 84),
                (453, 96),
                (444, 93),
                (439, 90),
                (434, 91),
                (432, 85),
                (422, 79),
                (426, 90),
                (416, 81),
            ],
            "#bccae3",
        )
        poly(
            [
                (0, 137),
                (60, 123),
                (101, 135),
                (132, 125),
                (154, 128),
                (213, 116),
                (270, 138),
                (317, 119),
                (352, 122),
                (400, 102),
                (421, 110),
                (460, 91),
                (492, 107),
                (492, h),
                (0, h),
            ],
            "#1d3256",
        )
        poly(
            [
                (0, 131),
                (90, 144),
                (158, 132),
                (243, 140),
                (318, 133),
                (356, 136),
                (423, 119),
                (465, 122),
                (492, 114),
                (492, h),
                (0, h),
            ],
            "#142848",
        )
        # A gradient keeps white type sharp while the mountains remain visible.
        with Image.new("L", (w * S, 1)) as strip:
            strip.putdata(
                [max(0, min(233, round((374 - x / S) * 2.6))) for x in range(w * S)]
            )
            with strip.resize(xy(w, h)) as fade:
                sky.paste((25, 48, 85), (0, 0, w * S, h * S), fade)
        ImageDraw.Draw(mask).rounded_rectangle(
            (0, 0, w * S - 1, h * S - 1), radius=18 * S, fill=255
        )
        c.image.paste(sky, xy(14, top), mask)


def overview(c, report):
    rows = report["rows"]
    score = report["score"]
    best = report["best"]
    start, end = rows[0]["time"], rows[-1]["time"] + H
    name = report["place"]["name"].split("·")
    c.tx(18, 22, "亚历克斯  /  观星天气", 12, MUTED, True)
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
    c.tx(18, 91, " · ".join(name[:-1]) or "天文夜观测时段", 12.5, MUTED, limit=270)
    c.tx(
        502,
        91,
        f"{start:%H:%M} — {'次日 ' if end.date() != start.date() else ''}{end:%H:%M}  北京时间",
        12.5,
        MUTED,
        False,
        "rm",
        224,
    )
    top = 114
    sky_art(c, top)
    soft = "#c1d2ea"
    c.tx(35, top + 27, "综合评分", 13, soft, True)
    c.tx(
        31,
        top + 70,
        score if score is not None else "—",
        54,
        "#ffe0a2",
        True,
        limit=72,
        mono=score is not None,
    )
    c.tx(139, top + 81, "/100", 13, soft, False, "rm", mono=True)
    c.line(159, top + 23, 159, top + 95, "#4b6288", 0.8)
    if best:
        label = "推荐观星时段" + ("  ·  次日" if best[0].date() != start.date() else "")
        window = f"{best[0]:%H:%M}–{best[1]:%H:%M}"
        if best[0].date() != best[1].date():
            window = f"{best[0]:%H:%M}–次日 {best[1]:%H:%M}"
        c.tx(181, top + 27, label, 13, soft, True)
        c.tx(179, top + 67, window, 26, WHITE, True, limit=212, mono="次" not in window)
    else:
        c.tx(181, top + 27, "观测建议", 13, soft, True)
        c.tx(
            180,
            top + 58,
            "暂无稳定观星时段" if score is not None else "仅供逐时参考",
            20,
            WHITE,
            True,
        )
        c.tx(
            181,
            top + 85,
            "没有连续两小时达到 60 分" if score is not None else "完整的逐时预报不足",
            12.5,
            soft,
        )
    label = grade(score) if score is not None else "缺测"
    c.box(
        35,
        top + 110,
        90,
        top + 137,
        7,
        "#f8d997" if score is not None and score >= 70 else "#f8ebe0",
    )
    c.tx(62, top + 123, label, 14, "#48361d", True, "mm")
    valid = [r for r in rows if r["score"] is not None]
    first = valid[0]
    last = valid[-1]
    focus = report["focus"]
    if len(valid) < len(rows) or any(r["missing"] for r in valid):
        summary = "部分资料缺失，评分已作限制"
    elif focus["reason"]:
        summary = focus["reason"] + "，观星条件受限"
    elif any((r["cloud"]["difference"] or 0) >= 35 for r in valid):
        summary = "云量预报分歧较大，出发前复查云图"
    elif last["cloud"]["area"] + 12 < first["cloud"]["area"]:
        summary = f"周边云量从 {fmt(first['cloud']['area'])}% 降至 {fmt(last['cloud']['area'])}%"
    elif first["cloud"]["area"] + 12 < last["cloud"]["area"]:
        summary = "后半夜周边云量增多"
    elif focus["cloud"]["risk"] > 40:
        summary = "云层遮挡较多，观测可能中断"
    elif focus["windScore"] < 70:
        summary = "阵风较强，留意长曝光抖动"
    elif focus["dewScore"] < 65:
        summary = "温度接近露点，镜头易结露或结霜"
    else:
        summary = "观测前请留意月光与现场遮挡"
    c.tx(102, top + 123, summary, 13.5, WHITE, False, limit=270)


def hourly_table(c, top, rows, best):
    h = 141 + 33 * len(rows)
    c.card(top, h, "01", "逐时观星条件", "每行代表接下来 1 小时")
    xs = (63, 132, 221, 319, 399, 464)
    c.box(28, top + 53, 492, top + 99, 8, "#223450")
    for x, key, unit in zip(
        xs,
        ("时刻", "评分", "头顶云量", "周边云量", "阵风", "气温"),
        ("北京时间", "0–100", "IFS / GFS · %", "100 km · %", "m/s", "°C"),
    ):
        c.tx(x, top + 67, key, 13, INK, True, "mm")
        c.tx(x, top + 86, unit, 10.5, MUTED, False, "mm")
    for i, r in enumerate(rows):
        t = r["time"]
        y = top + 117 + 33 * i
        recommended = best and best[0] <= t < best[1]
        if recommended:
            c.box(28, y - 16, 492, y + 16, 5, "#1d3a4a")
            c.box(28, y - 14, 31, y + 14, 1.5, TEAL)
        elif i % 2:
            c.box(28, y - 16, 492, y + 16, 4, "#1a2a43")
        if i and t.hour == 0:
            c.line(29, y - 16, 491, y - 16, "#435b77")
        c.tx(
            xs[0],
            y,
            f"{t:%H:%M}",
            14,
            TEAL if recommended else INK,
            True,
            "mm",
            mono=True,
        )
        bg, ink = tone(r["score"])
        c.box(106, y - 12, 158, y + 12, 6, bg)
        c.tx(xs[1], y, fmt(r["score"]), 15, ink, True, "mm", mono=True)
        if r["score"] is None:
            c.tx(xs[2], y, "资料不全", 12, MUTED, False, "mm")
            continue
        cl = r["cloud"]
        met = r["met"]
        a = cl["pointForecasts"].get("ecmwf_ifs")
        b = cl["pointForecasts"].get("gfs_seamless")
        split = a is not None and b is not None and abs(a - b) >= 40
        c.tx(
            xs[2],
            y,
            fmt(a) + " / " + fmt(b),
            13.5,
            "#ffc07a" if split else INK,
            split,
            "mm",
            92,
            True,
        )
        c.box(286, y - 10, 351, y + 10, 5, "#24354f")
        n = cl["area"]
        if n >= 2:
            c.box(
                286,
                y - 10,
                286 + 0.65 * n,
                y + 10,
                min(4, n * 0.3),
                "#3a5875" if n < 50 else "#654c40",
            )
        c.tx(xs[3], y, fmt(n), 13.5, INK, True, "mm", mono=True)
        c.tx(xs[4], y, fmt(met["gust"], 1), 13.5, INK, False, "mm", mono=True)
        c.tx(xs[5], y, fmt(met["temp"], 1), 13.5, INK, False, "mm", 55, True)
    note = "浅色高亮行为推荐时段。" if best else ""
    note += "头顶两列为整点预报，周边为该小时平均云量。"
    if any(
        abs(max(v) - min(v)) >= 40
        for r in rows
        if (v := list(r.get("cloud", {}).get("pointForecasts", {}).values()))
    ):
        note = "橙色表示头顶云量相差至少 40 个百分点，模式分歧较大。" + (
            "浅色高亮行为推荐时段。" if best else ""
        )
    c.tx(33, top + h - 21, note, 11.5, MUTED, limit=452)
    return top + h + 14


def polar(c, x, y, coverage, area):
    for ring, bins in enumerate(coverage):
        for sector, v in enumerate(bins):
            r1 = 22 + ring * 12
            r2 = r1 + 11.1
            a = sector * 45 - 90
            theta = [math.radians(a + k * 2.15) for k in range(-10, 11)]
            path = [xy(x + r2 * math.cos(t), y + r2 * math.sin(t)) for t in theta]
            path.extend(
                xy(x + r1 * math.cos(t), y + r1 * math.sin(t)) for t in reversed(theta)
            )
            c.draw.polygon(path, fill=cloud_tone(v))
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


def cloud_card(c, top, valid, focus):
    c.card(top, 328, "02", "周边云况", "半径 100 km  ·  每圈 25 km")
    a, b = valid[0], focus
    if a is b and len(valid) > 1:
        b = valid[-1]
    c.line(260, top + 61, 260, top + 246)
    for x, r in zip((142, 378), (a, b)):
        if x == 378 and a is b:
            c.tx(x, top + 140, "其余时段资料不足", 13, MUTED, False, "mm")
            break
        t = r["time"]
        cloud = r["cloud"]
        c.tx(
            x,
            top + 62,
            f"{'次日 ' if t.date() != a['time'].date() else ''}{t:%H:%M} — {t + H:%H:%M}",
            13,
            INK,
            True,
            "mm",
        )
        polar(c, x, top + 162, cloud["coverage"], cloud["area"])
        means = [
            sum(a * v for a, v in zip(AREA, bins)) for bins in zip(*cloud["coverage"])
        ]
        direction = max(range(8), key=means.__getitem__)
        label = (
            "各方向云量均较少"
            if max(means) < 10
            else "各方向云量相近"
            if max(means) - min(means) < 8
            else ("北", "东北", "东", "东南", "南", "西南", "西", "西北")[direction]
            + "侧云量最高  "
            + fmt(means[direction])
            + "%"
        )
        c.tx(x, top + 264, label, 12.5, TEAL, True, "mm")
    c.tx(34, top + 295, "少云", 11.5, MUTED)
    c.tx(258, top + 295, "多云", 11.5, MUTED, False, "rm")
    for i, color in enumerate(CLOUD_COLORS):
        c.box(68 + i * 32, top + 290, 96 + i * 32, top + 300, 3, color)
    c.tx(486, top + 295, "中心数值为周边平均云量", 11.5, MUTED, False, "rm")
    return top + 342


def details(c, top, valid, focus):
    choices = {r["time"]: r for r in (valid[0], valid[-1], focus)}
    if len(choices) < 3 and len(valid) > 2:
        mid = min(valid[1:-1], key=lambda r: abs(r["time"].hour))
        choices[mid["time"]] = mid
    selected = sorted(choices.values(), key=lambda r: r["time"])
    labels = [
        (
            "视宁度预报",
            "",
            lambda v: SEEING_LABELS[v["seeing"] - 1] if v["seeing"] else "—",
        ),
        ("AOD 光学厚度", "550 nm", lambda v: fmt(v["aod"], 3)),
        ("PM2.5", "µg/m³", lambda v: fmt(v["pm"], 1)),
        ("能见度", "km", lambda v: fmt(v["vis"], 1)),
        ("风速", "m/s", lambda v: fmt(v["wind"], 1)),
        ("相对湿度", "%", lambda v: fmt(v["rh"])),
        ("温度与露点差", "°C", lambda v: fmt(v["spread"], 1)),
        ("降水概率", "%", lambda v: fmt(v["pop"])),
    ]
    c.card(top, 334, "03", "观测条件对比", "高亮列为重点参考时段")
    c.box(28, top + 49, 492, top + 82, 6, "#223450")
    c.tx(37, top + 65, "气象指标", 13, MUTED, True)
    width = 302 / len(selected)
    for i, r in enumerate(selected):
        t = r["time"]
        x = 188 + (i + 0.5) * width
        active = r is focus
        if active:
            c.box(
                x - width / 2 + 1, top + 49, x + width / 2 - 1, top + 312, 6, "#1d3a4a"
            )
        c.tx(
            x,
            top + 65,
            f"{'次日 ' if t.date() != valid[0]['time'].date() else ''}{t:%H:%M}",
            12.5,
            TEAL if active else INK,
            True,
            "mm",
        )
        for j, (_, _, func) in enumerate(labels):
            val = func(r["met"])
            c.tx(
                x,
                top + 97 + 28.5 * j,
                val,
                13.5,
                TEAL if active else INK,
                active,
                "mm",
                width - 6,
                "″" not in val,
            )
    for j, (label, unit, _) in enumerate(labels):
        y = top + 97 + 28.5 * j
        c.tx(37, y, label, 13, INK, False, limit=99)
        c.tx(180, y, unit, 10.5, MUTED, False, "rm")
        if j < len(labels) - 1:
            c.line(35, y + 14, 486, y + 14, w=0.65)
    return top + 348


def light_card(c, top, mag):
    c.card(top, 243, "04", "光污染", "独立参考  ·  不参与气象评分")
    reading = pollution(mag)
    if reading is None:
        c.tx(35, top + 102, "暂无该点的夜空亮度数据", 18, INK, True)
        c.tx(35, top + 156, "光污染缺测不会改变观星指数或推荐时段。", 13, MUTED)
        return top + 257
    i, lpi = reading
    _, zone, label = ZONES[i]
    fields = [
        (102, "波特尔参考等级", zone + " 级区"),
        (263, "天顶亮度", f"{mag:.2f}"),
        (419, "光污染指数 LPI", f"{lpi:.2f}"),
    ]
    for j, (x, key, value) in enumerate(fields):
        c.tx(x, top + 67, key, 12.2, MUTED, False, "mm")
        c.tx(x, top + 99, value, 24, TEAL if j == 0 else INK, True, "mm", 139, j != 0)
        c.tx(
            x,
            top + 127,
            (label, "mag/arcsec²", "人工光 / 自然光")[j],
            11.5,
            MUTED,
            False,
            "mm",
        )
        if j < 2:
            c.line(x + 81, top + 62, x + 81, top + 133)
    for k, (_, z, _) in enumerate(ZONES):
        x = 34 + k * 56.8
        if k == i:
            c.box(x - 3, top + 151, x + 55, top + 184, 7, "#15243b", TEAL)
        c.box(x, top + 154, x + 52, top + 181, 5, PALETTE[k])
        c.tx(x + 26, top + 167.5, z, 13, WHITE, True, "mm", mono=True)
    x = 60 + i * 56.8
    c.draw.polygon(
        [xy(x - 5, top + 142), xy(x + 5, top + 142), xy(x, top + 149)], fill=TEAL
    )
    c.tx(34, top + 201, "暗", 12, INK, True)
    c.tx(486, top + 201, "亮", 12, INK, True, "rm")
    c.tx(260, top + 201, "级数越小，夜空越暗", 11.5, MUTED, False, "mm")
    c.tx(
        260,
        top + 223,
        "Lorenz 2025 年度模型  ·  按天顶亮度估级，现场目视可能不同",
        11,
        MUTED,
        False,
        "mm",
        446,
    )
    return top + 257


def render(report):
    rows = report["rows"]
    valid = [r for r in rows if r["score"] is not None]
    n = len(rows)
    height = 289 + 141 + 33 * n + 14 + 342 + 348 + 257 + 67
    c = Canvas(height)
    try:
        overview(c, report)
        y = hourly_table(c, 289, rows, report["best"])
        y = cloud_card(c, y, valid, report["focus"])
        y = details(c, y, valid, report["focus"])
        y = light_card(c, y, report["light"])
        c.tx(18, y + 8, "天气评分未计月光  ·  观测前请复查云况", 11.5, MUTED, limit=285)
        c.tx(
            502, y + 8, f"{report['issued']:%m-%d %H:%M} 生成", 11.5, MUTED, False, "rm"
        )
        c.line(18, y + 25, 502, y + 25, "#2c3d55")
        c.tx(
            18,
            y + 44,
            "Open-Meteo   /   ECMWF IFS   /   NOAA GFS   /   CAMS   /   7Timer!",
            11,
            MUTED,
            limit=458,
        )
        with io.BytesIO() as buf:
            c.image.save(buf, format="PNG", compress_level=5)
            return buf.getvalue()
    finally:
        c.image.close()


def stargazing_card(city, day, request_id, now):
    from light_pollution import resolve

    report = forecast(resolve(city), now, day)
    return {"text": "", **publish(request_id, "png", render(report))}
