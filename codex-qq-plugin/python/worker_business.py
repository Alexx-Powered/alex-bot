"""Bindings for host-authorized LangChain tools that return completed QQ replies."""
from datetime import datetime, timezone

from group_features import TOOL_FEATURES

PUBLIC_MEDIA = frozenset({
    'stargazing_image', 'weather_image', 'air_quality_image', 'radar_image', 'satellite_video', 'cloud_video',
    'pm25_video', 'precipitation_video', 'temperature_video', 'wind_video',
})


def execute(name, args, packet, performance, grant):
    feature = TOOL_FEATURES[name]
    if name == "stargazing_image":
        from stargazing_card import stargazing_card
        now = datetime.fromisoformat(packet["now"].replace("Z","+00:00")) if packet.get("now") else datetime.now(timezone.utc)
        return stargazing_card(args["city"], args.get("day"), packet["id"], now, args.get("view","summary"))
    if name == "weather_image":
        from static_weather_card import static_weather_card
        now = datetime.fromisoformat(packet["now"].replace("Z","+00:00")) if packet.get("now") else datetime.now(timezone.utc)
        try:
            return static_weather_card(args["city"], args.get("day","today"), packet["id"], now, performance)
        except ValueError as error:
            if str(error) in {"LOCATION_NOT_FOUND","LOCATION_INPUT_INVALID"}:
                return {"text": error_reply(name, error), "location_error": str(error)}
            raise
    if feature == "status":
        from worker_status import status_reply
        return status_reply(name, args, packet["id"])
    if feature == "campus":
        from worker_campus import execute as run
    elif feature == "radar":
        from worker_radar import execute as run
    elif feature in {"weather","air"}:
        from worker_dynamic_weather import execute as run
    else:
        raise ValueError("UNKNOWN_TOOL")
    return run(name,args,packet,performance,grant)


def error_reply(name, error):
    reason = str(error)
    if reason in {"LOCATION_INPUT_INVALID","LOCATION_NOT_FOUND"}:
        return "未找到该地点，请补充省市或地名全称。"
    if reason == "LOCATION_AMBIGUOUS":
        return "有多个同名地点，请补充省市，例如「发 观星指数 北京朝阳区」。"
    if name == "stargazing_image" and reason != "LOCATION_SOURCE_UNAVAILABLE":
        return {
            "STAR_NO_NIGHT": "所选日期没有完整的一对天文昏影终和晨光始，暂不提供夜间评分。",
            "STAR_CLOUD_MAP": "整夜云量网格暂不可用，可以改发「观星指数 地点」查看时段建议。",
            "STAR_CLOUD_GAP": "方圆 100 公里的云量资料不全，暂不提供观星评分。",
            "STAR_AIR_GAP": "PM2.5 和气溶胶资料不全，暂不提供观星评分。",
            "STAR_POINT_GAP": "当地逐时气象资料不全，暂不提供观星评分。",
        }.get(reason,"观星预报暂不可用，请稍后再试。")
    if reason == "LOCATION_SOURCE_UNAVAILABLE":
        return "地点查询暂不可用，请稍后查询。"
    return {"weather":"天气预报或绘图服务暂不可用，请稍后查询。","air":"空气质量预报暂不可用，请稍后查询。",
            "status":"状态查询暂不可用，请稍后查询。","radar":"雷达查询暂不可用，请稍后查询。",
            "campus":"教室查询暂不可用，请稍后查询。"}[TOOL_FEATURES[name]]
