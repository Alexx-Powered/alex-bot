"""Cloud-cover composites over a site-centred 200 km square.

Only forecast fields and distance guides. No imagery, basemap or borders.
"""

import math
import time
from pathlib import Path

from PIL import Image
from stargazing_score import H

CACHE = Path(".private/stargazing/grids")
DOMAINS = (("ecmwf_ifs", "IFS"), ("ncep_gfs013", "GFS"))
SIDE = 160


def time_weights(times, start, end):
    """Integrate linear hourly values exactly, including fractions of the edge hours."""
    if not times or not times[0] <= start < end <= times[-1]:
        raise ValueError("CLOUD_INTERVAL_OUTSIDE_FORECAST")
    weights = [0.0] * len(times)
    for i, t in enumerate(times[:-1]):
        if times[i + 1] - t != H:
            raise ValueError("CLOUD_TIME_GAP")
        lo = max(0.0, (start - t) / H)
        hi = min(1.0, (end - t) / H)
        if hi <= lo:
            continue
        right = (hi * hi - lo * lo) / 2
        weights[i] += hi - lo - right
        weights[i + 1] += right
    return [w / ((end - start) / H) for w in weights]


def composite(frames, times, night):
    import numpy as np

    if (
        len(frames) != len(times)
        or frames.ndim != 3
        or not np.all(np.isfinite(frames))
        or frames.min() < 0
        or frames.max() > 100
    ):
        raise ValueError("CLOUD_BAD_FRAME")
    dusk, mid, dawn = night
    weights = np.array(
        [time_weights(times, dusk, mid), time_weights(times, mid, dawn)],
        dtype=np.float32,
    )
    return np.tensordot(weights, frames, axes=(1, 0)).clip(0, 100)


def cloud_view(latitude, longitude):
    # Local kilometres per projected pixel, using the existing projection.
    from weather_map import xy

    world = 2 * math.pi * 6371.0088 * math.cos(math.radians(latitude))
    x, y = xy(longitude, latitude, world)
    return {"world": world, "left": x - 100, "top": y - 100, "size": 200}


def fetch_grid(view, times, now, domain, deadline):
    from native_forecast import libraries, native_forecast

    np, _ = libraries()
    try:
        CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
    except OSError:
        pass
    # The existing reader supports 24-hour and 48-hour numeric cache entries.
    count = 24 if len(times) <= 24 else 48
    stamps = [int((times[0] + i * H).timestamp()) for i in range(count)]
    frames, _, _ = native_forecast(
        "cloud_cover", view, stamps, now, deadline, cache_dir=CACHE, domain=domain
    )
    try:
        if len(frames) < len(times):
            raise ValueError("CLOUD_TIME_GAP")
        planes = []
        for field in frames[: len(times)]:
            with field.resize((SIDE, SIDE), Image.Resampling.BILINEAR) as plane:
                planes.append(np.array(plane, dtype="float32"))
        return np.stack(planes)
    finally:
        for frame in frames:
            frame.close()


def night_clouds(report):
    """Never let a failed optional image layer change a weather score."""
    from weather_video_codec import VideoFailure

    lat = report["place"]["latitude"]
    if abs(lat) > 80:
        return None
    view = cloud_view(lat, report["place"]["longitude"])
    times = [row["time"] for row in report["rows"]]
    times.append(times[-1] + H)
    sources = []
    deadline = time.monotonic() + 22
    combined = None
    for domain, name in DOMAINS:
        if deadline - time.monotonic() < 1:
            break
        try:
            grid = fetch_grid(
                view,
                times,
                int(report["issued"].timestamp()),
                domain,
                min(deadline, time.monotonic() + 13),
            )
            import numpy as np

            if (
                grid.shape != (len(times), SIDE, SIDE)
                or not np.all(np.isfinite(grid))
                or grid.min() < -0.001
                or grid.max() > 100.001
            ):
                continue
            # Bounds of the raw data were checked in native_forecast. Float32 bilinear rounding can give 100.00001.
            grid = grid.clip(0, 100)
            if combined is None:
                combined = grid
            else:
                combined = 0.65 * np.maximum(grid, combined) + 0.35 * np.minimum(
                    grid, combined
                )
            sources.append(name)
        except (VideoFailure, ValueError, ImportError, KeyError, RuntimeError, OSError):
            continue
    if not sources:
        return None
    return {
        "source": " + ".join(sources),
        "mean": composite(combined, times, report["night"]),
    }


def square_mean(field):
    import numpy as np

    n = field.shape[0]
    x = (np.arange(n) + 0.5) / n * 2 - 1
    return float(field[x[:, None] ** 2 + x**2 <= 1].mean())


def heatmap(field, size):
    """Use the same colour key across both halves and the whole-night detail."""
    import numpy as np

    levels = [0, 8, 20, 40, 60, 80, 100]
    palette = np.array(
        [
            (10, 22, 45),
            (19, 44, 78),
            (33, 77, 124),
            (63, 127, 168),
            (121, 176, 202),
            (191, 217, 230),
            (249, 251, 252),
        ]
    )
    rgb = np.stack([np.interp(field, levels, c) for c in palette.T], axis=-1)
    with Image.fromarray(rgb.round().astype("uint8")) as im:
        return im.resize((size, size), Image.Resampling.BILINEAR)
