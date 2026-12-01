"""Sample the default Windy.com weather scales in their native physical units.

Reference: https://www.windy.com/v/51.4.4.ind.c444/index.js
"""
from dataclasses import dataclass
from functools import lru_cache

import numpy as np


@dataclass(frozen=True)
class Palette:
    stops: tuple
    steps: int
    opaque: bool = True

    @lru_cache(maxsize=32)
    def table(self):
        values, colors = zip(*self.stops)
        rgba = np.array([(*c, 255) if len(c) == 3 else c for c in colors], dtype=np.float64) / 255
        red, green, blue, alpha = rgba.T
        luma = .299 * red + .587 * green + .114 * blue
        u, v = .565 * (blue - luma), .713 * (red - luma)
        magnitude = np.hypot(u, v)
        samples = np.linspace(values[0], values[-1], self.steps)
        y, u_mix, v_mix, target, alpha_mix = (
            np.interp(samples, values, channel) for channel in (luma, u, v, magnitude, alpha)
        )
        # Keep chroma strength across a transition between two saturated colors.
        segment = np.searchsorted(values[1:-1], samples)
        mixed = np.hypot(u_mix, v_mix)
        saturated = (magnitude[segment] > .05) & (magnitude[segment+1] > .05) & (mixed > .01)
        gain = np.divide(target, mixed, out=np.ones_like(mixed), where=saturated)
        u_mix *= gain
        v_mix *= gain
        channels = np.column_stack((y + 1.403*v_mix, y - .344*u_mix - .714*v_mix,
                                    y + 1.77*u_mix, np.ones_like(y) if self.opaque else alpha_mix))
        table = np.floor(np.clip(channels * 256, 0, 255) + .5).astype(np.uint8)
        table.setflags(write=False)
        return table

    def rgba(self, values):
        """Sample the RGBA table using Windy's value-bin boundaries."""
        low, high = self.stops[0][0], self.stops[-1][0]
        index = np.array(values, dtype=np.float64, copy=True)
        missing = np.isnan(index)
        np.copyto(index, low, where=missing)
        index -= low
        index /= (high - low) / self.steps
        np.clip(index, 0, self.steps - 1, out=index)
        result = self.table()[index.astype(np.uint16)]
        if np.any(missing):
            return np.where(missing[..., None], np.array([128, 128, 128, 255], dtype=np.uint8), result)
        return result


WIND = Palette((
    (0, (98,113,183)), (1, (57,97,159)), (3, (74,148,169)), (5, (77,141,123)),
    (7, (83,165,83)), (9, (53,159,53)), (11, (167,157,81)), (13, (159,127,58)),
    (15, (161,108,92)), (17, (129,58,78)), (19, (175,80,136)), (21, (117,74,147)),
    (24, (109,97,163)), (27, (68,105,141)), (29, (92,144,152)), (36, (125,68,165)),
    (46, (231,215,215)), (51, (219,212,135)), (77, (205,202,112)), (104, (128,128,128)),
), 2048)

# Temperature scale uses Kelvin. The PM2.5 scale uses particle mass in µg/m³.
TEMPERATURE = Palette((
    (203, (115,70,105)), (218, (202,172,195)), (233, (162,70,145)), (248, (143,89,169)),
    (258, (157,219,217)), (265, (106,191,181)), (269, (100,166,189)), (273.15, (93,133,198)),
    (274, (68,125,99)), (283, (128,147,24)), (294, (243,183,4)), (303, (232,83,25)),
    (320, (71,14,0)),
), 2048)
PM25 = Palette((
    (0, (0,102,151)), (10, (125,182,209)), (15, (170,183,189)), (25, (194,195,125)),
    (150, (232,83,25)), (200, (189,52,19)), (300, (75,12,0)),
), 4096)

CLOUD_COVER = Palette((
    (0, (146,130,70)), (10, (132,119,70)), (50, (116,116,116)),
    (95, (171,180,179)), (98, (198,201,201)), (100, (213,213,205)),
), 800)
