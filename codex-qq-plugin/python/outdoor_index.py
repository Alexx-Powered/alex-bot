"""Deterministic outdoor index based on hourly forecast data."""
from __future__ import annotations

from datetime import date as calendar_date, datetime
import json
from math import fsum, isclose
import sys
from typing import Annotated, Literal

from langchain_core.tools import tool
from pydantic import BaseModel, ConfigDict, Field, StrictInt


RULES = {
    "version": "outdoor-v12-20261202",
    "observationDecayHours": 12,
    "cloudKnots": [[0, 0], [10, 3], [20, 6], [50, 10], [100, 15]],
    "pm25Knots": [[0, 0], [60, 5], [100, 25], [150, 65], [200, 100]],
    "windLoss": {"none": 0, "blue": 22, "yellow": 70, "orange": 100},
    "rainLoss": {"none": 0, "brief": 20, "light": 35, "more": 50, "zero": 100},
    "rainZero": {"hourlyAboveMm": 2.5, "periodAtLeastMm": 5},
    "gold": {"scoreAtLeast": 95, "cloudMeanAtMost": 5, "pm25PeakAtMost": 25,
             "windPeakAtMostMs": 5.4, "gustPeakAtMostMs": 7.9, "requiresNoRain": True},
    "periods": [["上午", 6, 12], ["下午", 12, 18]],
    "dailyPm25Above": 220,
}

Cloud = Annotated[float, Field(ge=0, le=100, strict=True)]
Pm = Annotated[float, Field(ge=0, le=5000, strict=True)]
Wind = Annotated[float, Field(ge=0, le=150, strict=True)]
Rain = Annotated[float, Field(ge=0, le=1000, strict=True)]


class OutdoorHour(BaseModel):
    model_config = ConfigDict(extra="forbid")
    time: str
    cloud: Cloud | None
    pm25: Pm | None
    observed: Pm | None = None
    # Optional, co-timed samples for the card illustration only.
    humidityPct: Cloud | None = None
    visibilityM: Annotated[float, Field(ge=0, le=2_000_000, strict=True)] | None = None
    camsPm25: Pm | None = None
    pm10: Annotated[float, Field(ge=0, le=10000, strict=True)] | None = None
    dust: Annotated[float, Field(ge=0, le=10000, strict=True)] | None = None
    aod: Annotated[float, Field(ge=0, le=30, strict=True)] | None = None
    wind: Wind | None
    gust: Wind | None
    rain: Rain | None
    snowfallCm: Rain | None = None
    precipitationMm: Rain | None = None
    code: Annotated[StrictInt, Field(ge=0, le=99)] | None


class OutdoorInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    date: str
    hours: Annotated[list[OutdoorHour], Field(max_length=48)]
    snow_source: Literal["Open-Meteo", "Visual Crossing"] | None = None
    daily_weather_code: Annotated[StrictInt, Field(ge=0, le=99)] | None = None
    red_hazards: Annotated[list[Annotated[str, Field(min_length=1, max_length=40, pattern=r'^[\u3400-\u9fffA-Za-z0-9（）()·、-]+$')]], Field(max_length=96)] = Field(default_factory=list)


def haze_strength(row):
    """One forecast hour. None means insufficient data, zero means no visible layer."""
    if (row is None or row.code is None or row.precipitationMm is None
            or row.humidityPct is None or row.pm25 is None
            or row.visibilityM is None or row.visibilityM <= 0):
        return None
    if (row.code not in (0, 1, 2, 3) or row.precipitationMm > 0
            or row.rain not in (0, None) or row.snowfallCm not in (0, None)
            or row.humidityPct >= 80 or row.pm25 < 35):
        return 0

    # Compare particle sizes within one model. A winter GEFS selection only
    # changes the forecast PM2.5, never the denominator of a CAMS ratio.
    fine = row.camsPm25 if row.camsPm25 is not None else row.pm25
    if ((row.pm10 is not None and row.pm10 > fine * 2)
            or (row.dust is not None and row.dust >= fine * 0.5)
            or (row.aod is not None and row.aod < 0.1)):
        return 0

    # These are presentation bands for forecast data, not official observed
    # haze grades or AQI. In clear air require corroborating column aerosols.
    if row.visibilityM >= 10000:
        if row.pm25 < 75 or row.aod is None or row.aod < 0.2:
            return 0
        return 2 if row.visibilityM < 15000 and row.pm25 >= 150 else 1
    if row.visibilityM < 3000 or row.pm25 >= 150:
        return 3
    if row.visibilityM < 5000 or row.pm25 >= 75:
        return 2
    return 1


def haze_layer(by_hour, daily_code, hazards):
    """Strongest sustained layer in the card's first day, independent of scoring."""
    if daily_code is None or daily_code in (45, 48) or any(
        word in hazard for hazard in hazards for word in ("沙尘", "扬沙", "浮尘", "烟幕", "吹雪", "大雾")
    ):
        return None
    rows = [by_hour.get(h) for h in range(6, 18)]
    levels = [haze_strength(row) for row in rows]
    windows = [levels[i:i+3] for i in range(len(levels)-2)]
    level = max((min(w) for w in windows if None not in w), default=None)
    if level and daily_code in (0, 1, 2, 3):
        return level
    # A missing forecast, fog or persistent poor visibility does not justify
    # describing the day as clear simply because no haze layer was drawn.
    clear_hours = sum(v == 0 and row.visibilityM >= 10000 for row, v in zip(rows, levels))
    return 0 if level is not None and clear_hours >= 6 else None


def crystal_sky(by_hour, daily_code):
    """Reserve the clearest label for sustained, nearly cloudless daylight."""
    if daily_code not in (0, 1):
        return False
    rows = [by_hour.get(h) for h in range(6, 18)]
    for row in rows:
        if (not row or row.code not in (0, 1) or row.cloud is None or row.cloud > 20
                or row.pm25 is None or row.pm25 > 15
                or row.visibilityM is None or row.visibilityM < 15000
                or row.humidityPct is None or row.humidityPct >= 80
                or row.precipitationMm != 0 or row.rain not in (0, None)
                or row.snowfallCm not in (0, None)
                or (row.aod is not None and row.aod > 0.15)
                or (row.dust is not None and row.dust > 10)):
            return False
    return (fsum(r.pm25 for r in rows) / len(rows) <= 10
            and fsum(r.cloud for r in rows) / len(rows) <= 10)


def interpolate(value, knots):
    if value >= knots[-1][0]:
        return knots[-1][1]
    for (x0, y0), (x1, y1) in zip(knots, knots[1:]):
        if x0 <= value <= x1:
            return y0 + (value - x0) * (y1 - y0) / (x1 - x0)
    raise ValueError("INVALID_SCORING_VALUE")


RAIN_CODES = {51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 97, 99}
MODERATE_RAIN_CODES = {63, 65, 67, 81, 82}
SNOW_CODES = {71, 73, 75, 77, 85, 86}
SUPPORTED_CODES = {0, 1, 2, 3, 45, 51, 53, 55, 61, 63, 65, 67, 80, 81, 82} | SNOW_CODES

DEDUCTION_LABELS = {"pm25": "PM2.5 偏高", "wind": "大风", "rain": "降雨", "snow": "暴雪", "cloud": "云量较多"}


def snow_notice(rows, daily_code=None):
    if any((row.snowfallCm or 0) > 0 for row in rows):
        return "有降雪"
    if daily_code in SNOW_CODES or any(row.code in SNOW_CODES for row in rows):
        return "有概率降雪"
    return None


def blizzard_hours(by_hour, source):
    # GB/T 28592-2012, table 2. Compare liquid equivalent, never snow depth or WMO intensity.
    wet = {}
    for h, row in by_hour.items():
        if not row.snowfallCm:
            continue
        if source == "Open-Meteo":
            wet[h] = row.snowfallCm / 0.7  # ECMWF API: 0.7 cm of snow per mm of water.
        elif source == "Visual Crossing" and row.rain == 0 and row.precipitationMm is not None:
            wet[h] = row.precipitationMm  # This provider gives total liquid equivalent for a pure snow hour.
    affected = set()
    for width, threshold in ((12, 6), (24, 10)):
        for start in range(25 - width):
            window = [h for h in wet if start <= h < start + width and wet[h] > 0]
            total = fsum(wet[h] for h in window)
            if total >= threshold or isclose(total, threshold, rel_tol=0, abs_tol=1e-9):
                affected.update(window)
    return affected


def main_deduction_causes(period_deductions):
    totals = {key: sum(losses[key] for losses in period_deductions) for key in DEDUCTION_LABELS}
    largest = max(totals.values())
    return [DEDUCTION_LABELS[key] for key, loss in totals.items()
            if loss > 0 and isclose(loss, largest, rel_tol=0, abs_tol=1e-9)]


def assess_period(name, start, end, rows, latest=None, blizzard=False, ignore_rain=False):
    result = {"name": name, "startHour": start, "endHour": end, "status": "unknown",
              "score": None, "grade": "unknown", "character": None, "gold": False}
    required = ("cloud", "wind", "gust", "code") if ignore_rain else ("cloud", "wind", "gust", "rain", "code")
    if len(rows) != end - start or any(any(getattr(row, field) is None for field in required) for row in rows):
        return {**result, "reason": "逐小时气象预报不完整"}
    scoring_pm25 = []
    for row in rows:
        value = row.pm25
        if row.observed is not None:
            value = row.observed if value is None else (value + row.observed) / 2
        elif latest and value is not None:
            gap = (datetime.fromisoformat(row.time) - datetime.fromisoformat(latest.time)).total_seconds() / 3600
            duration = RULES["observationDecayHours"]
            if 0 < gap < duration:
                observation_weight = 0.5 * (1 - gap / duration)
                value = observation_weight * latest.observed + (1 - observation_weight) * value
        if value is None and row.wind >= 3.4:
            value = 30.0
        scoring_pm25.append(value)
    if None in scoring_pm25:
        return {**result, "reason": "逐小时PM2.5数据不足"}
    if any(row.code not in SUPPORTED_CODES for row in rows):
        return {**result, "reason": "该天气类型暂不评级"}
    cloud = sum(row.cloud for row in rows) / len(rows)
    pm = 0.8 * sum(scoring_pm25)/len(rows) + 0.2 * max(scoring_pm25)
    forecast_peak = max((row.pm25 for row in rows if row.pm25 is not None), default=None)
    wind, gust = max(row.wind for row in rows), max(row.gust for row in rows)
    rain = rain_peak = wet_hours = None
    rain_level = "unknown"
    if all(row.rain is not None for row in rows):
        rain, rain_peak = sum(row.rain for row in rows), max(row.rain for row in rows)
        wet_hours = sum(row.rain > 0 or row.code in RAIN_CODES for row in rows)
        heavy_rain = rain >= 5 or rain_peak > 2.5 or any(row.code in MODERATE_RAIN_CODES for row in rows)
        rain_level = "zero" if heavy_rain else "none" if not wet_hours else "brief" if wet_hours <= 2 and rain <= 0.5 and rain_peak <= 0.2 else "light" if rain <= 2 and rain_peak <= 0.5 else "more"
    wind_level = "orange" if wind >= 24.5 or gust >= 28.5 else "yellow" if wind >= 17.2 or gust >= 20.8 else "blue" if wind >= 10.8 or gust >= 13.9 else "none"
    rain_loss = 0 if ignore_rain else RULES["rainLoss"][rain_level]
    deductions = {
        "cloud": interpolate(cloud, RULES["cloudKnots"]),
        "pm25": interpolate(pm, RULES["pm25Knots"]),
        "wind": RULES["windLoss"][wind_level],
        "rain": rain_loss,
        "snow": 100 if blizzard else 0,
    }
    zero_reasons = []
    if blizzard:
        zero_reasons.append("预报降雪量达暴雪标准，本时段清零")
    if pm >= 200:
        zero_reasons.append("PM2.5达到清零门槛")
    if wind_level == "orange":
        zero_reasons.append("预报风力达橙色大风门槛，本时段清零")
    if rain_loss == 100:
        zero_reasons.append("中雨以上或雨量达到清零门槛")
    score = 0 if zero_reasons else max(0, 100 - sum(deductions.values()))
    gold = score >= 95 and cloud <= 5 and max(scoring_pm25) <= 25 and wind <= 5.4 and gust <= 7.9 and rain_loss == 0
    grade = "gold" if gold else "excellent" if score >= 80 else "fair" if score >= 60 else "poor"
    character = {"gold": "夯", "excellent": "夯", "fair": "可", "poor": "拉"}[grade]
    rain_label = {"none": "无雨", "brief": "零星小雨", "light": "持续小雨" if (wet_hours or 0) >= 3 else "小雨", "more": "小雨偏多", "zero": "中雨及以上", "unknown": "雨量数据不全"}[rain_level]
    snowy = snow_notice(rows)
    precip_labels = [rain_label] if rain_level != "none" or not snowy else []
    if snowy:
        precip_labels.append(snowy)
    reasons = zero_reasons or [*precip_labels, "云量较多" if cloud >= 70 else "云量适中" if cloud >= 30 else "少云"]
    if grade == "fair":
        causes = main_deduction_causes([deductions])
        reasons = ["主要扣分：" + "、".join(causes)] + [detail for detail in reasons if detail not in causes]
    if wind_level in {"blue", "yellow"} and not zero_reasons:
        level = "蓝色" if wind_level == "blue" else "黄色"
        reasons.append(f"预报风力达{level}大风门槛，扣{deductions['wind']}分")
    if latest:
        reasons.append(f"{latest.time[11:16]}实测站点最高 {latest.observed:g} μg/m³")
    reason = " · ".join(reasons)
    return {**result, "status": "complete", "score": score, "displayScore": round(score, 1), "grade": grade,
            "character": character, "gold": gold, "reason": reason, "deductions": deductions,
            "conditions": {"cloudMean": cloud, "pm25Peak": forecast_peak, "windPeak": wind, "gustPeak": gust,
                           "rainTotal": rain, "rainPeak": rain_peak, "wetHours": wet_hours,
                           "rainLevel": rain_level, "rainLabel": rain_label, "windLevel": wind_level}}


@tool(args_schema=OutdoorInput)
def outdoor_index(date: str, hours: list[OutdoorHour], red_hazards: list[str] | None = None, snow_source: str | None = None,
                  daily_weather_code: int | None = None) -> dict:
    """Score two fixed daytime windows from bounded public forecast samples, without I/O or model calls."""
    if calendar_date.fromisoformat(date).isoformat() != date:
        raise ValueError("INVALID_REPORT_DATE")
    by_hour = {}
    for item in hours:
        row = item if isinstance(item, OutdoorHour) else OutdoorHour.model_validate(item)
        stamp = datetime.fromisoformat(row.time)
        if stamp.tzinfo is None or stamp.utcoffset().total_seconds() != 8 * 3600 or stamp.minute or stamp.second or stamp.microsecond:
            raise ValueError("INVALID_FORECAST_HOUR")
        if stamp.date().isoformat() != date:
            continue
        if stamp.hour in by_hour:
            raise ValueError("DUPLICATE_FORECAST_HOUR")
        by_hour[stamp.hour] = row
    latest = next((by_hour[h] for h in sorted(by_hour, reverse=True) if by_hour[h].observed is not None), None)
    storm = blizzard_hours(by_hour, snow_source)
    notice = snow_notice(by_hour.values(), daily_weather_code)
    periods = [assess_period(name, start, end, [by_hour[h] for h in range(start, end) if h in by_hour], latest,
                             blizzard=not storm.isdisjoint(range(start, end)), ignore_rain=bool(notice))
               for name, start, end in RULES["periods"]]
    report = {"date": date, "version": RULES["version"], "periods": periods}
    if notice:
        report["snowNotice"] = notice
    level = haze_layer(by_hour, daily_weather_code, red_hazards or [])
    if level is not None and not (notice and level):
        report["hazeLevel"] = level
        if not notice and level == 0 and crystal_sky(by_hour, daily_weather_code):
            report["crystalSky"] = True
    polluted = len(by_hour) == 24 and all(row.pm25 is not None and row.pm25 > RULES["dailyPm25Above"] for row in by_hour.values())
    pollution_names = {'重污染', '重污染天气', '空气重污染', '空气重污染天气'}
    hazards = sorted({'重污染天气' if h in pollution_names else h for h in red_hazards or []})
    if polluted or hazards:
        reasons = [h+'红色预警' for h in hazards]
        if polluted and '重污染天气' not in hazards:
            reasons.append('全天PM2.5高于220 μg/m³')
        for p in periods:
            p.update(status='complete', score=0, displayScore=0, grade='poor', character='拉', gold=False, reason='应当避免外出')
        return {**report, 'status':'complete', 'score':0,
                'displayScore':0, 'grade':'poor', 'character':'拉', 'gold':False,
                'dailyDanger':{'reasons':reasons},
                'recommendation':{'word':'全天', 'suffix':'应当避免外出'}}
    complete = all(p["status"] == "complete" for p in periods)
    if not complete:
        return {**report, "status": "unknown",
                "recommendation": {"word": "数据不足", "suffix": "暂不评级"}}
    best = max(periods, key=lambda p: (p["score"], p["gold"]))
    ideal = [p for p in periods if p["score"] >= 80]
    fair = [p for p in periods if p["score"] >= 60]
    if ideal:
        recommendation = {"word": "全天" if len(ideal) == 2 else ideal[0]["name"], "suffix": "宜户外活动"}
    elif fair:
        recommendation = {"word": "全天" if len(fair) == 2 else fair[0]["name"], "suffix": "户外条件尚可"}
    else:
        recommendation = {"word": "全天", "suffix": "不宜户外活动"}
    rated_periods = periods if recommendation["word"] == "全天" else [best]
    if best["grade"] in {"fair", "poor"}:
        recommendation["causes"] = main_deduction_causes([p["deductions"] for p in rated_periods])
    score = sum(p["score"] for p in rated_periods) / len(rated_periods)
    gold = all(p["gold"] for p in rated_periods)
    grade = "excellent" if best["gold"] and not gold else best["grade"]
    return {**report, "status": "complete",
            "bestPeriod": best["name"], "score": score, "displayScore": round(score, 1),
            "grade": grade, "character": best["character"], "gold": gold,
            "recommendation": recommendation}



if __name__ == "__main__":
    try:
        packet = json.loads(sys.stdin.buffer.readline(65537))
        place = packet.pop("observationPlace", None)
        if place:
            from pm25_observations import observations
            start = datetime.fromisoformat(packet["date"] + "T00:00:00+08:00")
            measured = observations(place, start, datetime.now(start.tzinfo))
            for row in packet["hours"]:
                row["observed"] = measured.get(datetime.fromisoformat(row["time"]).hour)
        print(json.dumps(outdoor_index.invoke(packet), ensure_ascii=False, allow_nan=False))
    except Exception:
        print(json.dumps({"error": "OUTDOOR_INDEX_UNAVAILABLE"}))
