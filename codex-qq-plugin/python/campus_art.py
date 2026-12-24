"""Draw the shared sunset campus masthead at the card's native resolution."""
from PIL import Image, ImageDraw, ImageFont
from render_fonts import font_path


def campus_header(image, title, caption, *, headline='', window=''):
    w=image.width
    draw=ImageDraw.Draw(image)
    def text(x,y,value,size,ink='#17363a',bold=False,end=None):
        while True:
            face=ImageFont.truetype(font_path(bold),size)
            if end is None or draw.textlength(value,font=face)<=end-x or size<=16:break
            size-=1
        draw.text((x,y),value,font=face,fill=ink,anchor='lm')
    text(46,48,'亚历克斯   /   校园自习',26,'#376c65',True)
    text(46,112,title,47,bold=True,end=w-50)
    text(45,178,caption,26,'#536867',end=w-50)
    left,right,top,bottom=38,w-38,230,491
    with Image.new('RGB',(right-left,bottom-top)) as sky:
        field=ImageDraw.Draw(sky)
        for x in range(sky.width):
            t=(x/sky.width)**1.6
            field.line((x,0,x,sky.height),fill=tuple(round(a+(b-a)*t) for a,b in zip((120,57,45),(235,162,100))))
        x=sky.width-197
        field.ellipse((x-32,29,x+118,179),fill='#ffda9e')
        field.rectangle((x-179,167,sky.width,261),fill='#894635')
        for j in range(18):
            for y in (181,222):
                a=x-166+22*j
                field.rectangle((a,y,a+10,y+22),fill='#f2ad73')
        field.rectangle((x-81,115,x+81,261),fill='#73342a')
        field.rectangle((x-90,107,x+90,119),fill='#ffc47b')
        for j in range(-3,4):
            a=x+22*j
            field.rectangle((a-5,130,a+5,261),fill='#b97256')
        field.rectangle((x-35,39,x+35,106),fill='#883e30')
        field.rectangle((x-43,36,x+43,42),fill='#5b3027')
        field.ellipse((x-21,52,x+21,94),fill='#ffe4ac')
        field.line([(x-10,66),(x,74),(x,58)],fill='#743a29',width=4)
        for j in range(-5,6):
            a=x+j*41
            r=21+abs(j%3)*5
            field.ellipse((a-r,225-r,a+r,225+r),fill='#603024')
            field.rectangle((a-3,226,a+3,261),fill='#603024')
        with Image.new('L',sky.size) as mask:
            ImageDraw.Draw(mask).rounded_rectangle((0,0,sky.width-1,sky.height-1),34,fill=255)
            image.paste(sky,(left,top),mask)
    text(80,top+59,'时段首选' if window else '全天课表',28,'#ffe7d4',True)
    text(76,top+132,headline,56,'white',True,end=right-457)
    text(80,top+209,window or '按区域分列，同一行对应一间教室',26,'#fff0e3',end=right-440)
    return bottom + 36
