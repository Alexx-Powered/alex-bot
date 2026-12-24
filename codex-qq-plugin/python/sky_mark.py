"""Small sunrise and two waves, matching the report artwork at any scale."""
from PIL import Image, ImageDraw

def sunrise(image, x, y, width, ratio=1):
    n = round(width * ratio)
    unit = 4 * n / 36
    with Image.new("RGBA", (n * 4, n * 4)) as mark:
        pen = ImageDraw.Draw(mark)
        pen.pieslice(tuple(round(v*unit) for v in (7.5, 6.5, 28.5, 27.5)),
                     start=180, end=360, fill="#ffb456")
        for offset in (0, 6):
            points = []
            for i in range(61):
                t, s = i / 60, 1 - i / 60
                u = 3*s**3 + 39*s*s*t + 63*s*t*t + 33*t**3
                v = 20*s**3 + 45*s*s*t + 78*s*t*t + 19*t**3
                points.append((round(u*unit),round((v+offset)*unit)))
            r = 1.65*unit
            pen.line(points, fill="#92f4db", width=round(2*r))
            for u,v in (points[0],points[-1]):
                pen.ellipse((u-r,v-r,u+r,v+r),fill="#92f4db")
        with mark.resize((n,n), Image.Resampling.LANCZOS) as icon:
            image.paste(icon,(round(x*ratio),round(y*ratio)),icon)
