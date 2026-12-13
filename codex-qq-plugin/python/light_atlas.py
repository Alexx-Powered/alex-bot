"""Annual zenith sky brightness. Cache numeric data only, never external basemaps.

Grid and physical units follow the public Light Pollution Atlas by David Lorenz.
https://djlorenz.github.io/astronomy/lp/overlay/dark.html
https://djlorenz.github.io/astronomy/lp/colors.html
"""

from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
import gzip
import hashlib
import io
import json
import math
import os
from pathlib import Path
import tempfile
from urllib.request import Request, build_opener

from outdoor_places import NoRedirect

ROOT = Path(__file__).resolve().parents[1]
INDEX = json.loads((ROOT / "data/light-pollution-2025.json").read_bytes())
YEAR = 2025
RES = 120
CELLS = 600
LIMIT = 155000
CACHE = Path(".private") / "map-cache" / "lorenz" / str(YEAR)
SITES = (
    "https://djlorenz.github.io/astronomy/",
    "https://raw.githubusercontent.com/djlorenz/djlorenz.github.io/"
    + INDEX["version"]
    + "/astronomy/",
)


class AtlasError(ValueError):
    pass


@lru_cache(maxsize=1)
def numpy_module():
    try:
        import numpy as np
    except ImportError:
        from native_forecast import libraries

        np, _ = libraries()
    return np


def expand(key, raw):
    # The Git blob digest pins every tile to a single published edition.
    size, expected = INDEX["tiles"][key]
    if (
        len(raw) != size
        or hashlib.sha1(b"blob " + str(size).encode("ascii") + b"\0" + raw).hexdigest()
        != expected
    ):
        raise AtlasError("ATLAS_CHECKSUM")
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
        block = stream.read(CELLS * CELLS + 2)
    if len(block) != CELLS * CELLS + 1:
        raise AtlasError("ATLAS_SHAPE")
    np = numpy_module()
    # Signed horizontal deltas. The first column is delta-coded vertically
    # starting at the southwest corner. The first value has a high byte.
    values = (
        np.frombuffer(block, dtype="i1", offset=1).reshape(CELLS, CELLS).astype("i4")
    )
    values[0, 0] += block[0] * 128
    values[:, 0] = values[:, 0].cumsum(dtype="i4")
    values.cumsum(axis=1, dtype="i4", out=values)
    if values.min() < 0 or values.max() > 1024:
        raise AtlasError("ATLAS_BOUNDS")
    return values.astype("uint16")


def download(key, site):
    suffix = f"binary_tiles/{YEAR}/binary_tile_{key}.dat.gz"
    request = Request(site + suffix, headers={"Accept-Encoding": "identity"})
    with build_opener(NoRedirect()).open(request, timeout=7) as response:
        if response.status != 200:
            raise AtlasError("ATLAS_RESPONSE")
        return response.read(LIMIT + 1)


def tile(key, cache=CACHE):
    if key not in INDEX["tiles"]:
        raise AtlasError("ATLAS_BOUNDS")
    path = cache / (key + ".gz")
    try:
        with path.open("rb") as f:
            return expand(key, f.read(LIMIT + 1))
    except (OSError, ValueError, EOFError):
        pass
    for origin in SITES:
        try:
            raw = download(key, origin)
            result = expand(key, raw)
            break
        except (OSError, ValueError, EOFError):
            continue
    else:
        raise AtlasError("ATLAS_UNAVAILABLE")
    # Never replace a validated tile with an interrupted response.
    temp = None
    try:
        cache.mkdir(parents=True, exist_ok=True, mode=0o700)
        with tempfile.NamedTemporaryFile(dir=cache, delete=False) as f:
            temp = Path(f.name)
            f.write(raw)
        os.replace(temp, path)
    except OSError:
        if temp is not None:
            try:
                temp.unlink(missing_ok=True)
            except OSError:
                pass
    return result


def ratio_from_code(code):
    return math.expm1(0.0195 * int(code)) / 39.0


def measurement(ratio):
    if not math.isfinite(ratio) or ratio < 0:
        raise AtlasError("ATLAS_BOUNDS")
    return dict(
        ratio=ratio,
        mag=22 - 2.5 * math.log10(1 + ratio),
        share=100 * ratio / (1 + ratio),
    )


def sample_axes(view, n):
    np = numpy_module()
    pos = (np.arange(n) + 0.5) * view["size"] / n
    lon = 360 * (view["left"] + pos) / view["world"] - 180
    lat = np.degrees(
        np.arctan(np.sinh(math.pi * (1 - 2 * (view["top"] + pos) / view["world"])))
    )
    return (lon + 180) * RES - 0.5, (lat + 65) * RES - 0.5


def raster(view, lon, lat, cache=CACHE):
    """Return a georegistered square and the model value in the requested cell."""
    if not (-65 <= lat < 75 and -180 <= lon <= 180):
        raise AtlasError("ATLAS_BOUNDS")
    np = numpy_module()
    # This is the same Mercator camera as the ordinary weather maps.
    n = min(1024, max(256, math.ceil(view["size"] / view["world"] * 360 * RES)))
    gx, gy = sample_axes(view, n)
    if gy.min() < 0 or gy.max() >= 28 * CELLS - 1:
        raise AtlasError("ATLAS_BOUNDS")
    x0 = np.floor(gx).astype("i4")
    y0 = np.floor(gy).astype("i4")
    west, east = int(x0.min()) // CELLS, (int(x0.max()) + 1) // CELLS
    south, north = int(y0.min()) // CELLS, (int(y0.max()) + 1) // CELLS
    tasks = [(x, y) for x in range(west, east + 1) for y in range(south, north + 1)]
    if len(tasks) > 12:
        raise AtlasError("ATLAS_BOUNDS")
    grid = np.empty(
        ((north - south + 1) * CELLS, (east - west + 1) * CELLS), dtype="uint16"
    )

    def load(pair):
        x, y = pair
        a = (x - west) * CELLS
        b = (y - south) * CELLS
        grid[b : b + CELLS, a : a + CELLS] = tile(f"{x % 72 + 1}_{y + 1}", cache)

    with ThreadPoolExecutor(max_workers=min(3, len(tasks))) as pool:
        list(pool.map(load, tasks))
    px = math.floor((lon + 180) * RES) - west * CELLS
    py = math.floor((lat + 65) * RES) - south * CELLS
    point = measurement(ratio_from_code(grid[py, px]))
    fx = (gx - x0).astype("float32")
    fy = (gy - y0).astype("float32")[:, None]
    ix = x0 - west * CELLS
    iy = (y0 - south * CELLS)[:, None]
    # Interpolate the physical brightness for display only. The header
    # always reports the cell containing the requested coordinate.
    table = np.expm1(np.arange(1025, dtype="float32") * 0.0195) / 39

    def band(offset):
        a = table[grid[iy + offset, ix]]
        return a + (table[grid[iy + offset, ix + 1]] - a) * fx

    lo = band(0)
    ratios = lo + (band(1) - lo) * fy
    return 22 - 2.5 * np.log10(1 + ratios), point
