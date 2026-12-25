"""Choose the first day's weather artwork from an explicit Beijing-time window.

Only older callers without a window use the provider's daily (worst) code.
No lookup, account access or model call takes place in this tool.
"""
from datetime import date as calendar_date, datetime, timedelta, timezone
from statistics import mean

from langchain_core.tools import tool
from pydantic import BaseModel, ConfigDict, Field, StrictInt

from stargazing_score import solar_altitude

TZ = timezone(timedelta(hours=8))


class ForecastHour(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    time: str = Field(max_length=35)
    weatherCode: int | None = Field(ge=0, le=99)
    cloudCoverPct: float | None = Field(ge=0, le=100)


class SummaryWindow(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    now: int = Field(ge=0, lt=253402185600)  # Unix seconds from the calling request
    morning: bool = False
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    hours: list[ForecastHour] = Field(min_length=24, max_length=24)


class WeatherSummaryInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    date: str
    code: StrictInt | None = None
    window: SummaryWindow | None = None


CONDITIONS = {
    0: ("sunny", "晴"), 1: ("mostly-sunny", "少云"),
    2: ("partly-cloudy", "晴间多云"), 3: ("overcast", "阴"),
    45: ("fog", "雾"), 48: ("fog", "雾凇"),
    51: ("drizzle", "毛毛雨"), 53: ("drizzle", "毛毛雨"), 55: ("drizzle", "密集毛毛雨"),
    56: ("freezing-rain", "冻毛毛雨"), 57: ("freezing-rain", "冻毛毛雨"),
    61: ("light-rain", "小雨"), 63: ("moderate-rain", "中雨"), 65: ("heavy-rain", "大雨"),
    66: ("freezing-rain", "冻雨"), 67: ("freezing-rain", "强冻雨"),
    71: ("light-snow", "小雪"), 73: ("snow", "中雪"), 75: ("heavy-snow", "大雪"),
    77: ("light-snow", "米雪"),
    80: ("showers", "阵雨"), 81: ("showers", "中等阵雨"), 82: ("heavy-showers", "强阵雨"),
    85: ("snow-showers", "阵雪"), 86: ("snow-showers", "强阵雪"),
    95: ("thunderstorm", "雷阵雨"),
    # IFS can derive 96 from instability alone. Do not infer hail from that signal.
    96: ("severe-thunderstorm", "强雷暴"), 97: ("severe-thunderstorm", "强雷暴"),
    99: ("severe-thunderstorm", "雷暴伴冰雹"),
}


# Display priorities within a group, not a meteorological severity scale.
# A one-hour light shower can be noted while retaining the main sky scene.
EVENTS = (
    (99, 97, 96, 95), (67, 66, 57, 56), (75, 86, 82, 65),
    (73, 85, 63, 81, 48), (71, 77, 61, 80, 45, 55, 53, 51),
)
PRIORITY = {code: rank for rank, group in enumerate(EVENTS) for code in group}
BRIEF = {51, 53, 55, 61, 71, 77, 80}


def _sky(hours):
    # Apply Open-Meteo's cloud bands to the window mean, not the cloudiest hour.
    # https://github.com/open-meteo/open-meteo/blob/main/Sources/App/Helper/WeatherCode.swift
    clouds = [row.cloudCoverPct for _, row in hours if row.cloudCoverPct is not None]
    if not clouds or len(clouds) * 2 < len(hours):
        return None
    cover = mean(clouds)
    return sum(cover >= threshold for threshold in (20, 50, 80))


def _event(hours):
    by_code = {}
    for h, row in hours:
        if row.weatherCode in PRIORITY:
            by_code.setdefault(row.weatherCode, []).append(h)
    if not by_code:
        return None
    def order(code):
        return PRIORITY[code], -len(by_code[code]), EVENTS[PRIORITY[code]].index(code)
    chosen = min(by_code, key=order)
    return chosen, by_code[chosen][0], sum(map(len, by_code.values()))


def _note(event, period):
    code = event[0]
    name = {61: "雨", 71: "雪", 95: "雷雨"}.get(code, CONDITIONS[code][1])
    return period + "有" + name


def _select(day, window):
    now = datetime.fromtimestamp(window.now, TZ)
    if day < now.date():
        raise ValueError("INVALID_SUMMARY_DATE")
    start = 0 if day > now.date() else 7 if window.morning else max(0, now.hour - 1)
    midnight = datetime.combine(day, datetime.min.time(), TZ)
    hours, daylight = [], []
    for h, row in enumerate(window.hours):
        t = midnight + timedelta(hours=h)
        parsed = datetime.fromisoformat(row.time)
        if parsed.utcoffset() != TZ.utcoffset(None) or parsed != t:
            raise ValueError("INVALID_SUMMARY_HOUR")
        if h < start:
            continue
        hours.append((h, row))
        if solar_altitude(t, window.latitude, window.longitude) >= -0.833:
            daylight.append((h, row))

    # At dusk the look-back hour can be the sole daylight sample. It must
    # participate in the evening, not take precedence over the entire night.
    if day == now.date() and not window.morning and daylight and daylight[-1][0] < now.hour:
        daylight = []
    focus = daylight or hours
    other = [(h, row) for h, row in hours if (h, row) not in focus]
    code = _sky(focus)
    primary, secondary = _event(focus), _event(other)
    note = None
    if primary:
        event, hour, count = primary
        if event in BRIEF and count == 1 and code is not None and len(focus) >= 3 and not secondary:
            note = _note(primary, f"{hour:02d}时")
        else:
            code = event
    if secondary:
        period = "清晨" if secondary[1] < focus[0][0] else "夜间"
        if period == "清晨" and secondary[1] < 6:
            period = "凌晨"
        note = _note(secondary, period)
    elif not primary and other and code in (0, 1, 3):
        evening = [(h, row) for h, row in other if h > focus[-1][0]]
        if len(evening) >= 2:
            night = _sky(evening)
            if code in (0, 1) and night == 3:
                note = "夜间转阴"
            elif code == 3 and night == 0:
                note = "夜间转晴"
    # Neither a stale daily code nor missing clouds imply a clear sky.
    if code is None and secondary:
        code = secondary[0]
    return code, start, note


def card_summary(day, code, rows, place, now, *, morning=False):
    """Bound the static worker input to the same fields as the Node bridge."""
    return weather_summary.invoke(dict(date=day, code=code, window=dict(
        now=int(now.timestamp()), morning=morning, latitude=place["latitude"], longitude=place["longitude"],
        hours=[{k: row[k] for k in ("time", "weatherCode", "cloudCoverPct")} for row in rows[:24]])))


@tool(args_schema=WeatherSummaryInput)
def weather_summary(date: str, code: int | None = None, window: SummaryWindow | None = None) -> dict:
    """Select a weather scene and optional timed event from bounded public forecast samples."""
    day = calendar_date.fromisoformat(date)
    if day.isoformat() != date:
        raise ValueError("INVALID_SUMMARY_DATE")
    extra = {}
    if window is not None:
        code, start, note = _select(day, SummaryWindow.model_validate(window))
        extra["fromHour"] = start
        if note:
            extra["note"] = note
    icon, label = CONDITIONS.get(code, (None, "天气类型缺数据"))
    return {"date": date, "code": code if icon else None, "icon": icon, "label": label, **extra}
