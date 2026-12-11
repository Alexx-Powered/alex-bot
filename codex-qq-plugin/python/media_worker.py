"""Render only host-authorized public weather jobs. No chat state, model or QQ client."""
import contextlib
import os
import sys
import time

from performance_metrics import PerformanceRecorder
from weather_video_worker import read_packet, write_packet
from worker_business import PUBLIC_MEDIA, error_reply, execute


def render(packet, emit):
    received = time.time()*1000
    name = packet.get("name")
    if (packet.get("type") != "media_render" or name not in PUBLIC_MEDIA
            or not isinstance(packet.get("args"), dict)):
        raise ValueError("INVALID_MEDIA_JOB")
    performance = PerformanceRecorder(enabled=True)
    performance.video_event = lambda event: emit({**event, "type":"video_stage", "id":packet["id"]})
    try:
        reply = execute(name, packet["args"], packet, performance, {})
    except Exception as exc:
        reply = {"text":error_reply(name, exc)}
    return {"type":"result", "id":packet["id"], "kind":"attachment", "tool":name,
            "startupMs":max(0, received-packet["_sentAtMs"]), "timings":performance.finish(), **reply}


def main():
    output = sys.stdout.buffer
    with open(os.devnull, "w") as quiet, contextlib.redirect_stdout(quiet):
        while packet := read_packet(sys.stdin.buffer):
            try:
                result = render(packet, lambda event: write_packet(output, event))
            except Exception:
                result = {"type":"result", "id":packet.get("id"), "kind":"error", "code":"WORKER_FAILED"}
            write_packet(output, result)


if __name__ == "__main__":
    main()
