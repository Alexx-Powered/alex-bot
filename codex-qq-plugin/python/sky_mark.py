"""Small sunrise and two waves, matching the report artwork at any scale."""
from PIL import Image, ImageDraw, ImageFilter

# Keep the dark-background palette in sync with mapSunrise in report-art.mjs.
SUN = "#ee9f49"
WATER = "#329988"


def sunrise(image, x, y, width, ratio=1, *, shadow=False):
    n = round(width * ratio)
    unit = 4 * n / 36
    with Image.new("RGBA", (n * 4, n * 4)) as mark:
        pen = ImageDraw.Draw(mark)
        pen.ellipse(tuple(round(v*unit) for v in (7.5, 6.5, 28.5, 27.5)), fill=SUN)
        for offset in (0, 6):
            points = []
            for i in range(61):
                t, s = i / 60, 1 - i / 60
                u = 3*s**3 + 39*s*s*t + 63*s*t*t + 33*t**3
                v = 20*s**3 + 45*s*s*t + 78*s*t*t + 19*t**3
                points.append((round(u*unit),round((v+offset)*unit)))
            if offset == 0:
                # Clip the disc to the same crest we stroke next, as in report-art.mjs.
                pen.polygon([*points, (points[-1][0], mark.height),
                             (points[0][0], mark.height)], fill=(0, 0, 0, 0))
            r = 1.65*unit
            pen.line(points, fill=WATER, width=round(2*r))
            # Round every join to avoid one-pixel cuts along the outer curve.
            for u,v in points:
                pen.ellipse((u-r,v-r,u+r,v+r),fill=WATER)
        with mark.resize((n,n), Image.Resampling.LANCZOS) as icon:
            left, top = round(x*ratio), round(y*ratio)
            if shadow:
                # The field behind a video overlay can pass through the logo colours.
                pad = max(2, round(n * .1))
                span = n + 2 * pad
                with Image.new("RGBA", (span, span), (2, 15, 27, 0)) as shade, \
                        Image.new("L", (span, span)) as opacity:
                    opacity.paste(icon.getchannel("A"), (pad, pad + round(.015*n)))
                    with opacity.filter(ImageFilter.GaussianBlur(.031*n)) as blur:
                        shade.putalpha(blur.point(lambda p: round(.78*p)))
                    image.alpha_composite(shade, (left-pad, top-pad))
            if image.mode == "RGBA":
                image.alpha_composite(icon, (left, top))
            else:
                image.paste(icon, (left, top), icon)
