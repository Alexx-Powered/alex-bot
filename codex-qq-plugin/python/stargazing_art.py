"""Decorative night landscapes for the existing whole-night forecast grades."""

from math import cos, pi, sin
from random import Random
from typing import NamedTuple

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps
from outdoor_index import SNOW_CODES
from stargazing_score import grade, weighted_rows


class Night(NamedTuple):
    label: str
    cover: float = 0
    haze: float = 0
    rain: bool = False
    snow: bool = False
    fog: bool = False
    wind: bool = False
    weather: str = ""
    lunar_fraction: float = 0
    waxing: bool = True
    moonlight: float = 0


# Text backing, zenith, horizon, soft cloud highlights, scattered stars, score ink.
PALETTES = {
    "极佳": ("#112445", "#102149", "#7198da", "#8cabdc", 310, "#ffd48c"),
    "适宜": ("#102c42", "#0b2946", "#61a7aa", "#86b1c5", 202, "#96e9d4"),
    "一般": ("#1d2946", "#242c54", "#a78fae", "#a3a3c0", 118, "#ffda8d"),
    "较差": ("#39331d", "#2b2a30", "#f4d878", "#e6d4a1", 0, "#ffbc69"),
    "不宜": ("#3a212a", "#302131", "#a36d79", "#98a9be", 0, "#ff969a"),
    "缺测": ("#1a2c42", "#1b293e", "#566a7e", "#677e93", 0, "#bdccdc"),
}


def night_style(report):
    """Grade selects a landscape. Only forecast data adds wind, rain, snow or fog."""
    if report["score"] is None:
        return Night("缺测")
    label = grade(report["score"])
    start, _, end = report["night"]
    rows = weighted_rows(report["rows"], start, end)
    hours = sum(dt for _, dt in rows)
    if not hours:
        return Night(label)

    def mean(read):
        return sum(read(row) * dt for row, dt in rows) / hours

    # Only an illustration. The numerical forecast remains on the cloud cards.
    cover = mean(lambda r: (2*r["cloud"]["total"] + r["cloud"]["risk"]) / 300)
    haze = mean(lambda r: 1 - r["transparency"] / 100)
    # A passing shower should not turn the whole night into a rain scene.
    def sustained(predicate):
        return mean(predicate) >= .25

    def snowy(row):
        return bool(SNOW_CODES.intersection(row["met"]["codes"]))

    def rainy(row):
        met = row["met"]
        return not snowy(row) and (
            met["rain"] >= .1 or any(51 <= v <= 99 for v in met["codes"])
        )

    moon = report.get("moon")
    # A bright night can earn a low score despite almost cloudless weather.
    # Keep the reviewed grade colours, but draw the weather-only landscape.
    weather = grade(report.get("weatherScore", report["score"]))
    strength = 0.0
    if moon and not moon["eclipse"]:
        strength = max(v or 0 for v in moon["halves"])
    return Night(
        label, cover, haze,
        weather=weather,
        lunar_fraction=moon["lit"] if strength > .001 else 0,
        waxing=moon["waxing"] if moon else True,
        moonlight=min(1, strength / .48),
        rain=sustained(rainy),
        snow=sustained(snowy),
        fog=sustained(lambda r: r["reason"] == "浓雾或低能见度" or r["met"]["vis"] < 1),
        wind=sustained(lambda r: r["reason"] == "风力过强"),
    )


def _stars(draw, rng, dot, style, budget):
    bright = style.label in ("极佳", "适宜")
    for _ in range(budget):
        x, y = rng.uniform(200, 670), rng.uniform(-2, 158)
        radius = rng.uniform(.22, 1.06)
        color = rng.choice(("#7092c5", "#86a8d6", "#b7cde4", "#edf5fc"))
        draw.ellipse([dot(x-radius,y-radius), dot(x+radius,y+radius)], color)
    if not bright or style.moonlight > .68:
        return
    # A faint diagonal star band and an ornamental constellation, not a star chart.
    for _ in range(int(budget*3*(1-style.moonlight)**3)):
        y = rng.uniform(-8, 143)
        x = 574 - 1.23*y + rng.gauss(0, 21)
        draw.ellipse([dot(x-.46,y-.46),dot(x+.46,y+.46)], (215,228,255,rng.randrange(28,130)))
    points = [(397,39),(441,28),(476,40),(508,28),(532,37),(559,17)]
    draw.line([dot(*p) for p in points], fill=(198,220,245,104),width=2)
    for i,(x,y) in enumerate(points):
        r = 3.8 if i in (1,4) else 1.8
        draw.ellipse([dot(x-r*2,y-r*2),dot(x+r*2,y+r*2)],(164,205,253,18))
        draw.polygon([dot(x+cos(k*pi/4)*(1 if k%2 else r),
                          y+sin(k*pi/4)*(1 if k%2 else r)) for k in range(8)],"#fff6dc")


def _moon(sky, dot, style):
    """Stylized lunar disk. Lit area follows the phase, position is illustrative."""
    if not style.lunar_fraction:
        return
    import numpy as np

    x, y = dot(610, 46)
    radius = max(5, x * 25 // 610)
    # Atmospheric glow and a tighter aureole behind the limb.
    for scale, alpha, color in (
        (11, .46*style.moonlight, "#92b4e0"),
        (4, .18+.30*style.moonlight, "#d0e5ff"),
        (2, .20+.15*style.moonlight, "#fff6d6"),
    ):
        r = radius * scale
        with Image.radial_gradient("L") as fade:
            with fade.point(lambda v: round(alpha * 255 * (1-v/255)**2)) as mask:
                with mask.resize((2*r, 2*r), Image.Resampling.BILINEAR) as aura:
                    sky.paste(color, (x-r, y-r, x+r, y+r), aura)

    # Draw a sphere with a curved terminator, subtle earthshine and lunar maria.
    size = 4 * radius
    v, u = (np.indices((size, size), dtype=np.float32) + .5) / (size/2) - 1
    d2 = u*u + v*v
    z = np.sqrt(np.maximum(0, 1 - d2))
    cz = 2 * style.lunar_fraction - 1
    cx = (1 if style.waxing else -1) * (1-cz*cz)**.5
    incidence = cx*(.966*u - .259*v) + cz*z
    earth = np.array([39, 58, 87]) + z[..., None]*np.array([15, 21, 25])
    with _texture(942, ((7,8,255),(16,13,96),(35,41,60),(88,87,35))) as field:
        with field.resize((size,size), Image.Resampling.BICUBIC) as grain:
            relief = np.asarray(grain, dtype=np.float32) / 255 - .5
    seas = np.zeros_like(z)
    for a,b,w,h in ((-.38,-.38,.42,.32),(-.61,.02,.23,.42),(.25,-.3,.22,.22),
                    (.48,-.05,.25,.22),(.67,-.38,.13,.12),(.2,.4,.19,.12)):
        mask = ((u-a)/w)**2 + ((v-b)/h)**2
        seas += np.clip(1.6 - mask + 2*relief, 0, 1)
    albedo = 1 - .15*np.minimum(1, seas) + .15*relief
    light = (.79 + .24*np.sqrt(np.maximum(incidence, 0))) * albedo
    rgb = np.where((incidence > 0)[...,None], light[...,None]*[255,249,224], earth)
    rgba = np.dstack((np.clip(rgb,0,255), (d2 <= 1)*255)).astype(np.uint8)
    with Image.fromarray(rgba) as disk:
        with disk.resize((radius*2,radius*2), Image.Resampling.LANCZOS) as moon:
            sky.paste(moon, (x-radius,y-radius), moon)


def _texture(seed, bands):
    """Reproducible cloud detail at several scales for both report sizes."""
    field = Image.new("L", (668, 224), 128)
    rng = Random(seed)
    for x, y, alpha in bands:
        with Image.frombytes("L", (x, y), rng.randbytes(x*y)) as noise:
            with noise.resize(field.size, Image.Resampling.BICUBIC) as scaled:
                with Image.new("L", field.size, alpha) as opacity:
                    field.paste(scaled, mask=opacity)
    return field


def _clouds(sky, style, tint):
    # Blend several scales of seeded noise. Soft edges occlude the stars
    # themselves, while the amount of cloud varies continuously with the inputs.
    cover = max(style.cover, .83 if style.rain or style.snow else 0, .9 if style.fog else 0)
    if cover <= .015 and style.haze <= .05:
        return
    bands = ((8,6,255), (16,12,84), (32,24,43), (64,48,20), (128,96,10))
    with _texture(635, bands) as field:
        # Two distinct levels of cloud, backlit wisps and darker nearer banks.
        edge = 239 - 230*cover
        for cutoff,ink,alpha in ((edge-19,tint,172),(edge+23,"#19293f",196)):
            table = [round(alpha*min(1,max(0,(v-cutoff+18)/47))) for v in range(256)]
            with field.point(table) as opacity, opacity.resize(sky.size,Image.Resampling.BILINEAR) as mask:
                sky.paste(ink, (0,0,*sky.size), mask)
    mist = .64 if style.fog else min(.47,max(0,style.haze-.06))
    if mist:
        with Image.linear_gradient("L").resize(sky.size) as gradient:
            with gradient.point(lambda v: round(mist*(v+82))) as mask:
                sky.paste("#b4becd",(0,0,*sky.size),mask)


def _broken_clouds(sky, dot, style):
    # Only three faint points behind the cloud layers. Do not add a random star field.
    draw = ImageDraw.Draw(sky, "RGBA")
    for x, y, r in ((531, 53, 1.0), (552, 26, 1.3), (607, 62, 1.15)):
        draw.ellipse([dot(x-2*r,y-2*r),dot(x+2*r,y+2*r)], (202,222,255,20))
        draw.ellipse([dot(x-r,y-r),dot(x+r,y+r)], "#e1eeff")
    _clouds(sky, style._replace(cover=.42+.24*style.cover), PALETTES[style.label][3])


def _overcast(sky, style):
    # No exposed stars. A diffuse second deck fills the gaps in the nearer clouds.
    with _texture(364, ((8,6,255), (16,12,100), (32,24,55), (64,48,32), (128,96,12))) as field:
        with ImageOps.colorize(field, "#111a28", "#94a4b8", "#39475a") as distant:
            with distant.resize(sky.size, Image.Resampling.BICUBIC) as cloud:
                # Let the underlying night gradient tint the cloud openings.
                with Image.blend(sky, cloud, .36) as background:
                    sky.paste(background)
                _clouds(sky, style._replace(cover=.59+.15*style.cover), PALETTES[style.label][3])
                # Keep soft variations even where the nearer bank is fully opaque.
                with Image.blend(sky, cloud, .3) as layered:
                    sky.paste(layered)


def _veiled_ridges(sky, draw, dot, style):
    # The same summit stays visible behind thin drifting cloud. The valley and
    # the foreground trees are progressively clearer towards the bottom.
    with sky.copy() as cloud, Image.new("L", (1, 224)) as strip:
        _mountains(draw, dot, style)
        strip.putdata([round(140 * min(1, max(0, (166-y)/61))) for y in range(224)])
        with strip.resize(sky.size, Image.Resampling.BILINEAR) as veil:
            sky.paste(cloud, (0, 0), veil)


def _mountains(draw, dot, style):
    # Mountain, ridge and foreground are lit separately. The silhouette is
    # decorative and does not imply that the location is a mountain site.
    snow = style.snow or style.label in ("极佳","适宜")
    silver = snow and style.moonlight > .5
    rng = Random(386)
    def ridge(points, color, trees=False):
        profile=[]
        for (a,b),(u,v) in zip(points,points[1:]):
            for x in range(a,u):
                y = b+(v-b)*(x-a)/(u-a)+sin(x/5)*.85+sin(x/13)*1.5+rng.uniform(-1,1)
                profile.append(dot(x,y))
                if trees and x>348 and rng.random()<.27:
                    ht=rng.uniform(5,21)
                    lean=ht*.28 if style.wind else 0
                    for branch in (.0,.22,.45):
                        t=y-ht*(1-branch)
                        draw.polygon([dot(x+lean*(1-branch),t),dot(x-ht*.19,t+ht*.59),
                                      dot(x+ht*.19,t+ht*.59)],color)
        draw.polygon(profile+[dot(669,230),dot(0,230)],color)
    ridge([(0,153),(300,140),(354,110),(385,129),(442,82),(494,125),
           (526,106),(602,127),(669,76)],"#4c6388" if snow else "#404e69")
    ridge([(0,161),(306,154),(374,127),(438,145),(489,107),(512,100),
           (557,59),(572,74),(585,92),(603,98),(633,132),(669,118)],
          "#2a436b" if snow else "#293956")
    def facet(points,ink):
        draw.polygon([dot(x,y) for x,y in points],ink)
    facet([(440,144),(490,106),(514,98),(558,57),(540,98),(526,106),
           (494,144),(500,117),(471,139)],"#93aed2" if silver else "#6688b5" if snow else "#4b5771")
    facet([(557,57),(539,99),(530,97),(537,85),(510,103),(523,88)],
          "#f8f9ec" if silver else "#d2e5f7" if snow else "#7e8298")
    facet([(557,57),(573,73),(585,92),(605,99),(613,112),(583,100),
           (575,88),(574,97),(566,80),(568,92)],"#dce6fa" if silver else "#a4bddf" if snow else "#697189")
    facet([(558,59),(568,87),(566,102),(586,127),(554,111),(540,133)],"#20375a")
    ridge([(0,188),(340,161),(410,128),(466,157),(525,123),(576,152),
           (622,115),(669,102)],"#1b3253")
    ridge([(0,179),(348,198),(405,183),(459,193),(542,164),(603,170),(669,139)],
          "#10243e",trees=True)


def draw_sky(image, box, style, radius):
    """Paint the same scalable header in the daily bulletin and interactive report."""
    x,y,w,h = box
    base = PALETTES[style.label][0]
    style = style._replace(label=style.weather or style.label)
    _, dark, light, cloud_ink, budget, _ = PALETTES[style.label]
    def dot(a,b):
        return round(a*w/668), round(b*h/224)

    with Image.linear_gradient("L").resize((w,h)) as gradient:
        # Reach the horizon behind the mountains, below the constellation.
        with gradient.point(lambda v: min(255,round(v*1.55))) as ramp:
            sky=ImageOps.colorize(ramp,dark,light)
    with sky, Image.new("L",(w,h)) as mask:
        draw=ImageDraw.Draw(sky,"RGBA")
        if style.label == "不宜":
            _overcast(sky, style)
            _veiled_ridges(sky, draw, dot, style)
        else:
            if style.label == "较差":
                _broken_clouds(sky, dot, style)
            else:
                _stars(draw, Random(214), dot, style, round(budget*(1-.92*style.moonlight)))
                if not (style.fog or style.rain or style.snow or style.cover > .55):
                    _moon(sky, dot, style)
                _clouds(sky, style, cloud_ink)
            _mountains(draw, dot, style)
        if style.rain:
            rng=Random(93)
            for _ in range(105):
                a,b=rng.uniform(390,688),rng.uniform(-18,171)
                draw.line([dot(a,b),dot(a-6,b+rng.uniform(9,22))],(215,232,246,89),width=2)
        if style.snow:
            rng=Random(31)
            for _ in range(19):
                a, b = rng.uniform(420, 675), rng.uniform(137, 216)
                r = rng.uniform(3.4, 5.6)
                for angle in (pi/2, pi/6, -pi/6):
                    dx, dy = cos(angle)*r, sin(angle)*r
                    draw.line([dot(a-dx,b-dy), dot(a+dx,b+dy)], (224,237,249,187), width=2)
        if style.fog or style.haze>.24:
            # A soft-edged valley inversion in front of the distant ridges.
            strength=.88 if style.fog else min(.55,style.haze)
            rng=Random(36)
            with Image.new('L',(334,112)) as bank:
                pen=ImageDraw.Draw(bank)
                for j in range(44):
                    a,b=rng.uniform(150,359),rng.uniform(45,85)
                    width=rng.uniform(18,84)
                    pen.ellipse((a-width,b-8,a+width,b+8),fill=round(strength*rng.uniform(136,255)))
                with bank.filter(ImageFilter.GaussianBlur(6)) as soft:
                    with soft.resize(sky.size,Image.Resampling.BILINEAR) as veil:
                        sky.paste('#a9bbce',(0,0,w,h),veil)
        if style.wind:
            rng=Random(45)
            for _ in range(32):
                a,b=rng.uniform(361,669),rng.uniform(33,156)
                draw.line([dot(a,b),dot(a+rng.uniform(24,98),b-1)],(211,226,242,64),
                          width=round(rng.uniform(1,3)))
        with Image.new("L",(w,1)) as strip:
            strip.putdata([round(252*min(1,max(0,(.83-i/w)/.34))) for i in range(w)])
            with strip.resize((w,h)) as fade:
                sky.paste(base,(0,0,w,h),fade)
        ImageDraw.Draw(mask).rounded_rectangle((0,0,w-1,h-1),radius=radius,fill=255)
        image.paste(sky,(x,y),mask)
