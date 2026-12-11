"""Offline providers with a start barrier. Keep production stdio, files and H.264 encoding."""
from io import BytesIO
import os
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))
from PIL import Image
import media_worker
import worker_dynamic_weather
import worker_radar
from weather_video_codec import frame_folder, finish_video, output_directory


def radar(target):
    data = BytesIO()
    Image.new("RGB", (1080, 1370), (32, 72, 101)).save(data, "PNG")
    return data.getvalue(), target + " · 全球雷达拼图"


def forecast(args, emit):
    region = worker_dynamic_weather.REGIONS[args["region_id"]]
    start = args["start"]
    hours = args.get("hours", 24)
    times = [start + 3600*i for i in range(hours)]
    count = 1 + (hours-1)*(3 if hours == 48 else 6)
    metadata = {
        "ok":True, "format_version":2, "width":1080, "height":1080, "fps":12,
        "layer":args["layer"], "start":start, "end":times[-1], "source_times":times,
        "frames":count, "generated_at":int(time.time()), "forecast_detail":"sampled" if args["layer"] == "pm25" else "native",
        "region_id":region["id"], "view_bounds":region["bounds"],
    }
    output = output_directory(Path(".private"))
    with frame_folder(output) as frames:
        # Reuse compressed input pixels to keep this an encoding/concurrency test.
        data = BytesIO()
        Image.new("RGB", (1080, 1080), (51, 74, 93)).save(data, "PNG")
        for i in range(count):
            (frames / f"frame-{i:03d}.png").write_bytes(data.getvalue())
        return finish_video(frames, metadata, output, time.monotonic()+60)


original = media_worker.execute


def controlled(name, args, packet, performance, grant):
    kind = "video" if name.endswith("_video") else "image"
    (Path("started") / f"{kind}-{os.getpid()}-{packet['id']}").touch()
    deadline = time.monotonic()+45
    while not Path("release").exists():
        if time.monotonic() > deadline:
            raise TimeoutError()
        time.sleep(.02)
    if name == "weather_image":
        return {"text":"请补充地名", "location_error":"LOCATION_NOT_FOUND"}
    return original(name, args, packet, performance, grant)


worker_radar.global_image = radar
worker_dynamic_weather.generate = forecast
media_worker.execute = controlled
media_worker.main()
