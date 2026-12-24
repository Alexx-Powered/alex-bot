"""Decorative night landscapes for the existing whole-night forecast grades."""

from math import cos, pi, sin
from random import Random
from typing import NamedTuple

from PIL import Image, ImageDraw, ImageFilter, ImageOps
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


# Text backing, zenith, horizon, soft cloud highlights, star budget, score ink.
PALETTES = {
    "极佳": ("#112445", "#102149", "#7198da", "#8cabdc", 310, "#ffd48c"),
    "适宜": ("#102c42", "#0b2946", "#61a7aa", "#86b1c5", 202, "#96e9d4"),
    "一般": ("#1d2946", "#242c54", "#a78fae", "#a3a3c0", 118, "#ffda8d"),
    "较差": ("#25283f", "#1d2744", "#986875", "#8a859e", 58, "#ffba8c"),
    "不宜": ("#222436", "#131e32", "#744953", "#746d82", 26, "#ffacaa"),
    "缺测": ("#1a2c42", "#1b293e", "#566a7e", "#677e93", 0, "#bdccdc"),
}


def night_style(report):
    """Grade sets the palette. Actual weather, never the score, adds obscuration."""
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

    return Night(
        label, cover, haze,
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
    if not bright:
        return
    # A faint diagonal star band and an ornamental constellation, not a star chart.
    for _ in range(budget*3):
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


def _clouds(sky, style, tint):
    # Blend several scales of seeded noise. Soft edges occlude the stars
    # themselves, while the amount of cloud varies continuously with the inputs.
    cover = max(style.cover, .83 if style.rain or style.snow else 0, .9 if style.fog else 0)
    if cover <= .015 and style.haze <= .05:
        return
    rng = Random(635)
    with Image.new("L", (668,224), 128) as field:
        for i,weight in enumerate((1,.33,.17,.08,.04)):
            x,y = 8 << i, 6 << i
            with Image.frombytes("L",(x,y),rng.randbytes(x*y)) as noise:
                with noise.resize(field.size,Image.Resampling.BICUBIC) as scaled:
                    with Image.new("L",field.size,round(255*weight)) as opacity:
                        field.paste(scaled,mask=opacity)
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


def _mountains(draw, dot, style):
    # Mountain, ridge and foreground are lit separately. The silhouette is
    # decorative and does not imply that the location is a mountain site.
    snow = style.snow or style.label in ("极佳","适宜")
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
           (494,144),(500,117),(471,139)],"#6688b5" if snow else "#4b5771")
    facet([(557,57),(539,99),(530,97),(537,85),(510,103),(523,88)],
          "#d2e5f7" if snow else "#7e8298")
    facet([(557,57),(573,73),(585,92),(605,99),(613,112),(583,100),
           (575,88),(574,97),(566,80),(568,92)],"#a4bddf" if snow else "#697189")
    facet([(558,59),(568,87),(566,102),(586,127),(554,111),(540,133)],"#20375a")
    ridge([(0,188),(340,161),(410,128),(466,157),(525,123),(576,152),
           (622,115),(669,102)],"#1b3253")
    ridge([(0,179),(348,198),(405,183),(459,193),(542,164),(603,170),(669,139)],
          "#10243e",trees=True)


def draw_sky(image, box, style, radius):
    """Paint the same scalable header in the daily bulletin and interactive report."""
    x,y,w,h = box
    base, dark, light, cloud_ink, budget, _ = PALETTES[style.label]
    def dot(a,b):
        return round(a*w/668), round(b*h/224)

    with Image.linear_gradient("L").resize((w,h)) as gradient:
        # Reach the horizon behind the mountains, below the constellation.
        with gradient.point(lambda v: min(255,round(v*1.55))) as ramp:
            sky=ImageOps.colorize(ramp,dark,light)
    with sky, Image.new("L",(w,h)) as mask:
        draw=ImageDraw.Draw(sky,"RGBA")
        _stars(draw,Random(214),dot,style,budget)
        _clouds(sky,style,cloud_ink)
        _mountains(draw,dot,style)
        if style.rain:
            rng=Random(93)
            for _ in range(105):
                a,b=rng.uniform(390,688),rng.uniform(-18,171)
                draw.line([dot(a,b),dot(a-6,b+rng.uniform(9,22))],(215,232,246,89),width=2)
        if style.snow:
            rng=Random(31)
            for _ in range(119):
                a,b=rng.uniform(365,678),rng.uniform(-3,224)
                r=rng.uniform(.55,2.1)
                draw.ellipse([dot(a-r,b-r),dot(a+r,b+r)],(224,237,249,rng.randint(85,230)))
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
