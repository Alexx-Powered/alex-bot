"""Animate a 10 m vector field on the weather video's existing Mercator canvas."""
import math

import numpy as np
from PIL import Image, ImageDraw


def sample_grid(field, points, size):
    """Bilinear sampling of the same cell-centred raster used for the colour layer."""
    height, width = field.shape
    gx, gy = (points * (width, height) / size - .5).T
    gx, gy = np.clip(gx, 0, width-1), np.clip(gy, 0, height-1)
    x, y = gx.astype(int), gy.astype(int)
    right, below = np.minimum(x+1, width-1), np.minimum(y+1, height-1)
    dx, dy = gx-x, gy-y
    return ((field[y,x]*(1-dx) + field[y,right]*dx)*(1-dy)
            + (field[below,x]*(1-dx) + field[below,right]*dx)*dy)


class WindAnimation:
    def __init__(self, size, view):
        self.size = size
        self.rng = np.random.default_rng(731)
        self.points = self.rng.uniform(0, size, (max(90, size*2//3), 2))
        self.life = self.rng.integers(1, 44, len(self.points))
        self.trails = Image.new('L', (size,size))
        self.fade = [int(alpha*.83) for alpha in range(256)]
        self.top = view['top']/view['world']
        self.span = view['size']/view['world']
        self.center_scale = math.cosh(math.pi*(1-2*(self.top+self.span/2)))

    def advance(self, u, v):
        points = self.points
        east = sample_grid(u, points, self.size)
        north = sample_grid(v, points, self.size)
        mercator = np.cosh(math.pi*(1-2*(self.top + points[:,1]/self.size*self.span)))
        # Display-time velocity: preserve direction and local Mercator scale at every latitude.
        step = .68 * mercator/self.center_scale
        moved = points + np.column_stack((east*step,-north*step))
        inside = np.all((moved >= 0) & (moved < self.size), axis=1)
        faded = self.trails.point(self.fade)
        self.trails.close()
        self.trails = faded
        draw = ImageDraw.Draw(faded)
        visible = inside & (np.hypot(east,north) >= .3)
        for old,new in zip(points[visible], moved[visible]):
            draw.line((*old,*new), fill=200)
        self.life -= 1
        expired = ~inside | (self.life <= 0)
        moved[expired] = self.rng.uniform(0,self.size,(int(expired.sum()),2))
        self.life[expired] = self.rng.integers(22,50,int(expired.sum()))
        self.points = moved

    def paint(self, image):
        image.paste('#f2fbff',(0,0,self.size,self.size),self.trails)


def wind_sequence(size, view, times, vectors, steps):
    animation = WindAnimation(size, view)
    try:
        for _ in range(10):
            animation.advance(*vectors[0])
        for i, start in enumerate(times):
            u0, v0 = vectors[i]
            last = i == len(times)-1
            for tick in range(1 if last else steps):
                if tick:
                    t = tick/steps
                    u1, v1 = vectors[i+1]
                    u, v = u0*(1-t) + u1*t, v0*(1-t) + v1*t
                else:
                    u, v = u0, v0
                animation.advance(u,v)
                instant = start if last else start+(times[i+1]-start)*tick/steps
                yield Image.fromarray(np.hypot(u,v)), animation, instant
    finally:
        animation.trails.close()
