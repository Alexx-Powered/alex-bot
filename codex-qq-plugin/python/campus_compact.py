"""Compact deterministic classroom cards; no skill, network or QQ access."""
import uuid
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
from render_fonts import font_path
from campus_recommendations import timestamp, verified_explanation
from campus_planner import grade_label, window_label, SIZE_POLICY


def render_compact(report, private_root, explanation='', *,demo=False):
    if not report.get('ok') or not 1<=len(report.get('candidates',[]))<=12:
        raise ValueError('CAMPUS_RENDER_FAILED')
    image=Image.new('RGB',(1080,8400),'#f1f4f1');draw=ImageDraw.Draw(image)
    fonts={s:ImageFont.truetype(font_path(),s) for s in (22,26,30,36,44)}
    palette = {'S':('#155644','#d9eee4'), 'A':('#24546b','#e0eef5'),
               'B':('#55457e','#eae5f5'), 'C':('#8f5015','#fbe7c9'), 'D':('#655c54','#eeebe6')}
    def text(value,x,y,width=960,size=26,fill='#193739'):
        for paragraph in str(value).split('\n'):
            line=''
            for char in paragraph:
                if line and draw.textlength(line+char,font=fonts[size])>width:
                    draw.text((x,y),line,font=fonts[size],fill=fill);y+=size+10;line=''
                line+=char
            draw.text((x,y),line,font=fonts[size],fill=fill);y+=size+10
        return y
    from campus_art import campus_header
    best=report['candidates'][0]
    room=best['room']
    region=best.get('region') or best.get('building','三号楼')
    caption=report['date']+'  /  '+report['session']+('  /  按目标时段评级' if report.get('planned') else '  /  按当前时间评级')+('  /  示例数据' if demo else '')
    top=campus_header(image,report.get('building','三号楼')+' · 教室推荐',caption,
                      headline=room if room.startswith(region) else region+' '+room,window=window_label(best))
    current=timestamp(report['now']);fetched=timestamp(report['fetched_at'])
    y=text(f'推荐时间 {current:%m-%d %H:%M}    数据采集 {fetched:%m-%d %H:%M}',45,top,size=22)
    if report.get('regions'):y=text('区域：'+'、'.join(report['regions']),45,y,size=22)+8
    if report.get('missing_regions'):y=text('接口暂无教室数据：'+'、'.join(report['missing_regions']),45,y,size=22,fill='#a85b26')+12
    if any(item.get('small') for item in report['candidates']):
        y=text(SIZE_POLICY + '。字母表示空闲时长和覆盖范围。',45,y,size=22,fill='#695749')+10
    for rank,item in enumerate(report['candidates'],1):
        start=y
        region=item.get('region') or item.get('building','三号楼')
        display=item['room'] if item['room'].startswith(region) else region+' '+item['room']
        title=f"{rank}. {display}"+(' · 小教室' if item['small'] else '')
        count=1;line=''
        for char in title:
            if line and draw.textlength(line+char,font=fonts[30])>950:count+=1;line=''
            line+=char
        # Drawing the card before text keeps dynamic wrapped content within it.
        draw.rounded_rectangle((30,y,1050,y+125+count*40),radius=16,fill='white')
        color,pale=palette.get(item.get('grade'),('#a85b26','#fbe3ca'))
        draw.rounded_rectangle((46,y+18,1034,y+57),radius=8,fill=pale)
        label=grade_label(item)
        if item.get('just_released'):label+=' · 刚下课'
        if item.get('release_pending') and item.get('grade')!='C':label+=' · 需等下课'
        text(label,60,y+20,size=22,fill=color)
        y=text(title,60,y+68,width=950,size=30)
        state='按课表现在可用' if item['available_now'] else '稍后可用'
        y=text(f"{window_label(item)}  /  {state}",60,y,size=26,fill=color)
        y=max(start+182,y+24)
    explanation=verified_explanation(report,explanation)
    if explanation:
        y=text('选择建议',45,y+10,size=30)
        y=text(explanation,45,y,size=26)+16
    y=text('空闲时段仅依据课表，实际开放和座位以现场为准。',45,y+15,size=22,fill='#695749')
    y=text('来源：北航学院路空教室接口',45,y+4,size=22,fill='#8b705d')
    y=text('亚历克斯',45,y,size=22,fill='#8b705d')+25
    output=Path(private_root)/'campus-output';output.mkdir(parents=True,exist_ok=True)
    artifact=uuid.uuid4().hex
    target=output/(artifact+'.png');image.crop((0,0,1080,y)).save(target,optimize=True)
    if target.stat().st_size>1_500_000:target.unlink();raise ValueError('CAMPUS_RENDER_FAILED')
    return artifact
