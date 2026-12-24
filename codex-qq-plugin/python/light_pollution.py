"""A fixed-input LangChain tool for a square zenith sky-brightness map."""

from functools import lru_cache
import base64
import io
import json
import math
import re
import sys
import unicodedata
from langchain_core.tools import tool
from pydantic import BaseModel, ConfigDict, Field
from PIL import Image, ImageDraw, ImageFont
from light_atlas import YEAR, AtlasError, raster, numpy_module
from render_fonts import font_path
from static_forecast import catalogue, key, resolve_place
from weather_video import area
from sky_mark import sunrise
from weather_map import overlay, viewport_data

N = 1920
R = N // 640
# Magnitudes get larger in a darker sky. Interpolate the same knots for
# the map, its labelled legend and the selected-cell pointer.
KNOTS = (22, 21.9, 21.7, 21.4, 21, 20, 19, 18, 17)
COLORS = (
    "#070e20",
    "#26316b",
    "#2154bc",
    "#088d9e",
    "#4cbd7c",
    "#f1da58",
    "#fc8a38",
    "#ed404e",
    "#fff4e9",
)


class Query(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    query: str = Field(min_length=1, max_length=60)


def resolve(query):
    query = unicodedata.normalize("NFKC", query).strip()
    if not re.fullmatch(r"[\w ·（）(),，.'’\-]{1,60}", query):
        raise ValueError("LOCATION_INPUT_INVALID")
    # Do not refresh the online geocoder for a locally known site.
    normalized = key(query)
    known = catalogue().get(normalized) or catalogue().get(
        re.sub("[市区县旗]$", "", normalized), []
    )
    matches = {p["id"]: p for p in known}
    if len(matches) == 1:
        return next(iter(matches.values()))
    if len(matches) > 1:
        # A bare prefecture/city name can also be a county in the same area.
        # Keep ambiguous districts ambiguous, especially with an explicit 区.
        if not query.endswith(("县", "区", "旗")):
            cities = [
                p
                for p in matches.values()
                if p["name"].endswith("市")
                and normalized.removesuffix("市").endswith(
                    key(p["name"].split("·")[-1][:-1])
                )
            ]
            if len(cities) == 1:
                return cities[0]
        raise ValueError("LOCATION_AMBIGUOUS")
    return resolve_place(query)


def colour(mag):
    np = numpy_module()
    anchors = np.array([list(bytes.fromhex(c[1:])) for c in COLORS], dtype="float32")
    return np.stack(
        [
            np.interp(mag, KNOTS[::-1], c[::-1]).round().astype("uint8")
            for c in anchors.T
        ],
        -1,
    )


@lru_cache(maxsize=64)
def font(size, bold=False):
    return ImageFont.truetype(font_path(bold), round(size * R))


def text(
    draw, x, y, content, px, bold=False, ink="white", anchor="lm", limit=None, stroke=0
):
    face = font(px, bold)
    if limit:
        while draw.textlength(content, font=face) > limit * R and px > 12:
            px -= 1
            face = font(px, bold)
        if draw.textlength(content, font=face) > limit * R:
            raise ValueError("LOCATION_INPUT_INVALID")
    draw.text(
        (round(x * R), round(y * R)),
        content,
        font=face,
        fill=ink,
        anchor=anchor,
        stroke_width=round(stroke * R),
        stroke_fill="#0c192e",
    )


def shade(image, compact):
    np = numpy_module()
    values = np.interp(
        np.arange(N) / R,
        [0, 40, 56, 65, 82, 464, 490, 515, 542, 640]
        if compact
        else [0, 45, 72, 95, 123, 464, 490, 515, 542, 640],
        [216, 190, 132, 40, 0, 0, 32, 96, 125, 178],
    )
    with (
        Image.fromarray(values.astype("uint8")[:, None]) as stripe,
        stripe.resize((N, N)) as faded,
    ):
        image.paste((6, 16, 34), (0, 0, N, N), faded)


def coord(value, positive, negative):
    return f"{abs(value):.3f}°{positive if value >= 0 else negative}"


def pinpoint(draw, focus):
    x, y = 320, 320
    for radius, outline, width in [
        (10, "#071c2f", 4),
        (9, "#fff", 2),
        (4, "#051629", 3),
        (3, "#fff", 1.5),
    ]:
        draw.ellipse(
            ((x - radius) * R, (y - radius) * R, (x + radius) * R, (y + radius) * R),
            outline=outline,
            width=round(width * R),
            fill=outline if radius <= 4 else None,
        )
    text(draw, x + 16, y - 1, focus, 17, True, limit=245, stroke=2)


def cartouche(image, p, focus, point, view, compact=False):
    draw = ImageDraw.Draw(image)
    muted = "#c9d8eb"
    title = p["name"] + " · 光污染地图"
    y1, y2 = (25, 52) if compact else (31, 61)
    sunrise(image, 22, y1-11, 49, R)
    text(draw, 82, y1, title, 28, True, limit=324)
    lon, lat = p["longitude"], p["latitude"]
    text(
        draw,
        83,
        y2,
        coord(lat, "N", "S") + "    " + coord(lon, "E", "W"),
        13.3,
        ink=muted,
    )
    text(draw, 616, y1, f"{point['mag']:.2f}", 30, True, anchor="rm")
    text(draw, 516, y1 + 2, "天顶亮度", 14, True, muted, "rm")
    text(draw, 616, y2, f"人工光占比  {point['share']:.1f}%", 14, False, muted, "rm")
    pinpoint(draw, focus)
    # Local horizontal scale for the central latitude of this Mercator view.
    km_px = (
        40075.016686 * math.cos(math.radians(lat)) * view["size"] / view["world"] / 640
    )
    distance = max(v for v in (1, 2, 5, 10, 20, 25, 50, 100, 200) if v / km_px <= 105)
    length = distance / km_px
    draw.line(
        [
            (24 * R, 498 * R),
            (24 * R, 503 * R),
            ((24 + length) * R, 503 * R),
            ((24 + length) * R, 498 * R),
        ],
        fill="#e0ecf8",
        width=4,
    )
    text(draw, 32 + length, 499, f"{distance} km", 11.7, True, stroke=0.9)
    text(draw, 615, 499, "北 ↑", 12, True, "#e0ecf8", "rm", stroke=0.9)
    return draw


def legend(image, draw, point):
    np = numpy_module()
    x, y, w = 25, 553, 590
    # Keep the original raster and centre marker. Float the scale above them.
    with Image.new("RGBA", (N, 82 * R)) as key:
        ImageDraw.Draw(key).rounded_rectangle(
            (10 * R, 0, 630 * R, 81 * R), radius=15 * R,
            fill=(7, 22, 38, 170), outline=(211, 237, 255, 82), width=2,
        )
        image.paste(key, (0, 513 * R), key)
    text(draw, 24, 534, "暗", 15, True)
    text(draw, 616, 534, "亮", 15, True, anchor="rm")
    text(
        draw,
        320,
        533,
        "天顶亮度   ·   mag/arcsec²   ·   数值越大越暗",
        13,
        ink="#dce8f4",
        anchor="mm",
    )
    data = np.interp(
        np.linspace(0, len(KNOTS) - 1, w * R), np.arange(len(KNOTS)), KNOTS
    )
    with (
        Image.fromarray(colour(data[None, :])) as strip,
        strip.resize((R * w, R * 11)) as bar,
    ):
        image.paste(bar, (x * R, y * R))
    draw.rectangle(
        [x * R, y * R, (x + w) * R, (y + 11) * R], outline="#8c9db1", width=2
    )
    px = round(
        (x + w * np.interp(point["mag"], KNOTS[::-1], np.linspace(1, 0, len(KNOTS))))
        * R
    )
    draw.line([(px, (y - 2) * R), (px, (y + 13) * R)], fill="#062139", width=11)
    draw.line([(px, (y - 2) * R), (px, (y + 13) * R)], fill="white", width=5)
    draw.polygon(
        [(px - 5 * R, (y - 7) * R), (px + 5 * R, (y - 7) * R), (px, (y - 1) * R)],
        fill="#fff",
    )
    for i, v in enumerate(KNOTS):
        text(draw, x + w * i / (len(KNOTS) - 1), 579, str(v), 13, True, anchor="mm")
    draw.line([(24 * R, 599 * R), (616 * R, 599 * R)], fill="#2c4058", width=2)
    text(draw, 24, 618, f"{YEAR}  ·  David Lorenz  /  EOG VIIRS", 12.3, ink="#ebf2fc", stroke=0.65)
    text(
        draw, 616, 618, "约 1 公里网格  ·  年度模型估算", 12, ink="#ebf2fc", stroke=0.65, anchor="rm"
    )


def render(p):
    lat, lon = p["latitude"], p["longitude"]
    if not (
        math.isfinite(lat)
        and math.isfinite(lon)
        and -65 <= lat < 75
        and -180 <= lon <= 180
    ):
        raise AtlasError("ATLAS_BOUNDS")
    view = area(lat, lon)
    values, point = raster(view, lon, lat)
    focus = p["name"].split("·")[-1]
    if len(focus) > 12:
        focus = "查询点"
    with Image.fromarray(colour(values)) as raw:
        image = raw.resize((N, N), Image.Resampling.BILINEAR)
    with image:
        # No third-party boundaries, town names or coastlines are imported.
        with overlay(view, N, "light", focus) as base:
            # Keep the existing boundary legend legible in western views.
            compact = bool(base.info.get("registered_boundary_ink")) and any(
                kind in {"review_ceasefire", "review_region"}
                for _, kind, _, _ in viewport_data(view)[0]
            )
            image.paste(base, (0, 0), base)
            shade(image, compact)
        draw = cartouche(image, p, focus, point, view, compact)
        legend(image, draw, point)
        buf = io.BytesIO()
        image.save(buf, format="PNG", compress_level=5)
        if buf.tell() > 5 * 1024**2:
            buf = io.BytesIO()
            image.save(buf, format="JPEG", quality=96, subsampling=0)
        if buf.tell() > 5 * 1024**2:
            raise AtlasError("MAP_TOO_LARGE")
        return buf.getvalue(), point


@tool(args_schema=Query)
def light_pollution_map(query):
    """生成地点周边的天顶光污染地图，只使用年度光污染图集、项目地点与行政底图。"""
    place = resolve(query)
    data, point = render(place)
    return dict(
        ok=True,
        year=YEAR,
        place=place["name"],
        mag=round(point["mag"], 2),
        share=round(point["share"], 1),
        image=base64.b64encode(data).decode("ascii"),
    )


if __name__ == "__main__":
    try:
        payload = Query.model_validate_json(sys.stdin.buffer.read(1024))
        result = light_pollution_map.invoke(payload.model_dump())
    except Exception as exc:
        reason = str(exc)
        code = (
            reason
            if reason
            in {
                "LOCATION_NOT_FOUND",
                "LOCATION_INPUT_INVALID",
                "LOCATION_AMBIGUOUS",
                "ATLAS_BOUNDS",
            }
            else "ATLAS_UNAVAILABLE"
        )
        result = dict(ok=False, code=code)
    print(json.dumps(result, separators=(",", ":")))
