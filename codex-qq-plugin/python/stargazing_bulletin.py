"""One scheduled stargazing card. The caller resolves the location and owns delivery."""

import base64
import json
import sys
from datetime import datetime

from langchain_core.tools import tool
from pydantic import BaseModel, ConfigDict, Field
from stargazing_score import TZ, grade


class Observation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    name: str = Field(min_length=1, max_length=100)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    at: int = Field(gt=0, lt=253370764800000)


@tool(args_schema=Observation)
def tonight_card(name: str, latitude: float, longitude: float, at: int) -> dict:
    """为已定位地点生成北京时间当日晚间的完整观星卡，包含低分夜晚。"""
    from stargazing_card import forecast, minute, night_clouds, render

    now = datetime.fromtimestamp(at / 1000, TZ)
    place = dict(name=name, latitude=latitude, longitude=longitude)
    # Before dawn, the default manual query could still mean yesterday's night.
    report = forecast(place, now, "today")
    score = report["score"]
    if score is None:
        raise ValueError("STAR_NO_DATA")
    dusk, _, dawn = report["night"]
    png = render(report, night_clouds(report))
    return dict(ok=True, date=now.date().isoformat(), score=score, grade=grade(score),
                dusk=minute(dusk).isoformat(), dawn=minute(dawn).isoformat(),
                image=base64.b64encode(png).decode("ascii"))


def main():
    try:
        payload = json.loads(sys.stdin.buffer.read(4097))
        result = tonight_card.invoke(payload)
    except ValueError as exc:
        result = dict(ok=False, code="STAR_NO_NIGHT" if str(exc) == "STAR_NO_NIGHT" else "STAR_UNAVAILABLE")
    except Exception:
        result = dict(ok=False, code="STAR_UNAVAILABLE")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
