"""Time-labelled public weather maps encoded serially to bounded H.264 MP4."""
import io,json,math,time
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from datetime import datetime,timezone,timedelta
from urllib.parse import urlencode
from typing import Literal
from functools import lru_cache, partial
from pydantic import BaseModel,ConfigDict,Field,model_validator
from langchain_core.tools import tool
from PIL import Image,ImageDraw,ImageFont
from render_fonts import font_path
from sky_mark import sunrise
from video_text import draw_video_text, video_text_width
from weather_map import overlay as map_overlay
from weather_regions import REGIONS,regional_area
from native_forecast import native_forecast, native_wind, domain_for, DOMAINS, valid_update_time
from video_download import pooled_downloads, request
from video_trace import stage, sample

TZ=timezone(timedelta(hours=8));N=15;SIZE=640
from weather_video_codec import OUTPUT_SIZE, FPS, VideoFailure, output_directory, finish_video, FrameFiles, frame_folder
ENDPOINTS={'cloud_cover':'https://api.open-meteo.com/v1/forecast','cloud':'https://www.jma.go.jp/bosai/himawari/data/satimg/targetTimes_fd.json','pm25':'https://air-quality-api.open-meteo.com/v1/air-quality','temperature':'https://api.open-meteo.com/v1/forecast','precipitation':'https://api.open-meteo.com/v1/forecast'}
SATELLITE_SOURCE='日本气象厅 JMA · 葵花卫星 B13 红外观测'


def weather_source_label(source, detail=None):
    if not isinstance(source, str) or not source.strip():
        return '来源未记录'
    method = {'native': '原生格点', 'sampled': '点位 API'}.get(detail)
    return f'{source.strip()} {method}' if method else source.strip()


LABELS={'wind':'动态风力图','cloud_cover':'云量预报','cloud':'动态云图','pm25':'动态 PM2.5','temperature':'动态温度','precipitation':'动态降水'}
VARIABLES={'cloud_cover':'cloud_cover','pm25':'pm2_5','temperature':'temperature_2m','precipitation':'precipitation'}
# One-hour precipitation depth retains its own scale in millimetres.
PRECIPITATION_SCALE=[(0,'#293d4f'),(.1,'#374c83'),(.5,'#416bd6'),(1,'#4084c7'),(2.5,'#49a4a1'),(5,'#b9c745'),(10,'#e69b32'),(20,'#d25635'),(40,'#994d8c')]
FORECAST_TICKS={'wind':(0,3,5,10,15,20,30), 'temperature':(-20,-10,0,10,20,30,40),
                'pm25':(0,10,20,100,1000), 'cloud_cover':(0,25,50,75,100)}
UNITS={'wind':'m/s','cloud_cover':'%','pm25':'μg/m³','temperature':'°C','precipitation':'mm / 小时'}
class Args(BaseModel):
    model_config=ConfigDict(extra='forbid',strict=True)
    layer:Literal['cloud','cloud_cover','pm25','precipitation','temperature','wind']
    name:str=Field(min_length=1,max_length=100)
    latitude:float|None=Field(default=None,ge=-80,le=80,allow_inf_nan=False)
    longitude:float|None=Field(default=None,ge=-180,le=180,allow_inf_nan=False)
    hours:Literal[24,48]=24
    start:int|None=Field(default=None,ge=0,le=253402214400)
    region_id:str|None=Field(default=None,max_length=24)

    @model_validator(mode='after')
    def target_is_valid(self):
        if self.start is not None and self.start%3600:raise ValueError('Invalid forecast hour')
        if self.layer=='cloud' and (self.hours!=24 or self.start is not None):raise ValueError('Cloud uses observations')
        if self.region_id is None:
            if self.latitude is None or self.longitude is None:raise ValueError('Missing location')
        elif self.region_id not in REGIONS or self.latitude is not None or self.longitude is not None:
            raise ValueError('Invalid regional target')
        return self
def utc(ts):return datetime.fromtimestamp(ts,timezone.utc)
def stamp(ts):return datetime.fromtimestamp(ts,TZ).strftime('%m.%d %H:%M')
def xy(lat,lon,world):return (lon+180)/360*world,(1-math.asinh(math.tan(math.radians(lat)))/math.pi)/2*world
def latlon(x,y,world):return math.degrees(math.atan(math.sinh(math.pi*(1-2*y/world)))),(x/world*360-180+180)%360-180

def area(lat,lon,cloud=False):
    world=8192 if cloud else 32768;size=256 if cloud else 512
    cx,cy=xy(lat,lon,world)
    return {'world':world,'size':size,'left':cx-size/2,'top':cy-size/2}

def forecast_metadata(layer, view, now, fetch):
    host = ENDPOINTS[layer].split('/v1/', 1)[0]
    domain = domain_for(layer, view)
    try:
        metadata = json.loads(fetch(f'{host}/data/{domain}/static/meta.json', 16_384))
    except (VideoFailure, ValueError, TypeError):
        return None
    if not isinstance(metadata, dict):
        return None
    run=metadata.get('last_run_initialisation_time')
    updated=valid_update_time(metadata.get('last_run_availability_time'),run,now)
    if not updated or now-run>{'ecmwf_ifs':24,'cams_global':36,'cams_europe':48}[domain]*3600:
        return None
    end=metadata.get('data_end_time')
    return updated,end if type(end) is int and end>=run else None

def forecast_frames(layer,lat,lon,now,fetch=request,*,viewport=None,hours=24,start=None,domain=None):
    a=viewport if viewport is not None else area(lat,lon)
    points=[latlon(a['left']+j*a['size']/(N-1),a['top']+i*a['size']/(N-1),a['world']) for i in range(N) for j in range(N)]
    start=int(math.ceil(now/3600)*3600) if start is None else start;times=[start+i*3600 for i in range(hours)];v=VARIABLES[layer]
    params={'hourly':v,'timezone':'GMT','timeformat':'unixtime','start_hour':utc(times[0]).strftime('%Y-%m-%dT%H:00'),'end_hour':utc(times[-1]).strftime('%Y-%m-%dT%H:00')}
    params['domains' if layer=='pm25' else 'models']=domain or domain_for(layer,a)
    def read_batch(offset):
        batch=points[offset:offset+75]
        query={**params,'latitude':','.join(f'{p[0]:.5f}' for p in batch),'longitude':','.join(f'{p[1]:.5f}' for p in batch)}
        url=ENDPOINTS[layer]+'?'+urlencode(query)
        try:raw=fetch(url)
        except VideoFailure as error:
            if not error.transient:raise
            raw=fetch(url)
        with sample('video_decode_slowest'):result=json.loads(raw)
        if not isinstance(result,list) or len(result)!=len(batch):raise VideoFailure('VIDEO_SOURCE_INVALID')
        return result
    # Each batch covers distinct coordinates. Keep grid order even when the
    # last request finishes first.
    with ThreadPoolExecutor(max_workers=3) as pool:
        rows=[row for batch in pool.map(read_batch,range(0,len(points),75)) for row in batch]
    grids=[[None]*(N*N) for _ in times]
    unit={'cloud_cover':'%','pm25':'μg/m³','temperature':'°C','precipitation':'mm'}[layer]
    bounds={'cloud_cover':(0,100),'pm25':(0,5000),'temperature':(-100,70),'precipitation':(0,1000)}[layer]
    for n,row in enumerate(rows):
        h=row.get('hourly',{});tt=h.get('time');values=h.get(v)
        if row.get('utc_offset_seconds')!=0 or row.get('hourly_units',{}).get(v)!=unit or not isinstance(tt,list) or not isinstance(values,list) or len(tt)!=len(values) or len(tt)>100 or len(set(tt))!=len(tt) or tt!=sorted(tt):raise VideoFailure('VIDEO_SOURCE_INVALID')
        if any(type(x) is not int for x in tt):raise VideoFailure('VIDEO_SOURCE_INVALID')
        # API list order is the documented location order. Verify coordinates remain near requested grid points.
        if type(row.get('latitude')) not in (int,float) or type(row.get('longitude')) not in (int,float) or abs(row['latitude']-points[n][0])>1 or abs((row['longitude']-points[n][1]+180)%360-180)>1:raise VideoFailure('VIDEO_SOURCE_INVALID')
        for k,t in enumerate(times):
            if t not in tt:continue
            val=values[tt.index(t)]
            if val is None:continue
            if type(val) not in (int,float) or not math.isfinite(val) or not bounds[0]<=val<=bounds[1]:raise VideoFailure('VIDEO_SOURCE_INVALID')
            grids[k][n]=val
    while grids and all(value is None for value in grids[-1]):
        grids.pop();times.pop()
    if not times:raise VideoFailure('VIDEO_OUTSIDE_WINDOW')
    if any(sum(v is not None for v in g)<N*N*.8 or g[(N*N)//2] is None for g in grids):raise VideoFailure('VIDEO_DATA_MISSING')
    return a,times,grids

def cloud_times(rows,now):
    valid=[]
    if not isinstance(rows,list) or len(rows)>1000:raise VideoFailure('VIDEO_SOURCE_INVALID')
    for row in rows:
        try:
            b=row['basetime'];v=row['validtime']
            if not isinstance(b,str) or not isinstance(v,str) or len(b)!=14 or not b.isdigit() or b!=v:continue
            t=datetime.strptime(v,'%Y%m%d%H%M%S').replace(tzinfo=timezone.utc).timestamp()
            if now-8*3600<=t<=now+60:valid.append((t,row))
        except (ValueError,KeyError,TypeError):continue
    valid=sorted({x[0]:x for x in valid}.values())
    if not valid or now-valid[-1][0]>90*60:raise VideoFailure('VIDEO_SOURCE_STALE')
    end=valid[-1][0]
    chosen=[(int(t),row) for t,row in valid if end-21600<=t<=end and int(t)%600==0]
    check_cloud_times([t for t,_ in chosen])
    return chosen

def check_cloud_times(times):
    if not (2<=len(times)<=37 and 0<times[-1]-times[0]<=21600):
        raise VideoFailure('VIDEO_DATA_MISSING')
    if any(b<=a for a,b in zip(times,times[1:])):
        raise VideoFailure('VIDEO_DATA_MISSING')

def cloud_window(a):
    for zoom in range(5,0,-1):
        scale=(256 << zoom)/a['world']
        left,top,side=a['left']*scale,a['top']*scale,a['size']*scale
        right,bottom=left+side,top+side
        columns=range(math.floor(left/256),math.ceil(right/256))
        rows=range(math.floor(top/256),math.ceil(bottom/256))
        if side<=384 and len(columns)*len(rows)<=6:return zoom,left,top,side,columns,rows
    raise VideoFailure('VIDEO_NO_COVERAGE')


def cloud_frame(a,row,fetch=request):
    zoom,left,top,side,columns,rows=cloud_window(a)
    x0,y0=math.floor(left),math.floor(top)
    image=Image.new('L',(math.ceil(left+side)-x0,math.ceil(top+side)-y0))
    try:
        for y in rows:
            for x in columns:
                url=f"https://www.jma.go.jp/bosai/himawari/data/satimg/{row['basetime']}/fd/{row['validtime']}/B13/TBB/{zoom}/{x%(1<<zoom)}/{y}.jpg"
                raw=fetch(url,300000)
                with sample('video_decode_slowest'), Image.open(io.BytesIO(raw)) as tile:
                    if tile.format!='JPEG' or tile.size!=(256,256):raise VideoFailure('VIDEO_SOURCE_INVALID')
                    with tile.convert('L') as gray:image.paste(gray,(256*x-x0,256*y-y0))
        if image.getextrema()[1]<5:raise VideoFailure('VIDEO_NO_COVERAGE')
        size=max(1,round(side))
        return image.transform((size,size),Image.Transform.EXTENT,(left-x0,top-y0,left-x0+side,top-y0+side),Image.Resampling.BILINEAR)
    except (OSError, ValueError) as error:
        raise VideoFailure('VIDEO_SOURCE_INVALID') from error
    finally:image.close()

def cloud_sequence(area, selection, fetch, deadline, now):
    def get_tile(url,limit):
        for attempt in range(2):
            if time.monotonic()>=deadline:raise VideoFailure('VIDEO_TIMEOUT')
            try:return fetch(url,limit)
            except VideoFailure as error:
                if not error.transient or attempt:raise
    def capture(item):
        t,row=item
        try:return t,cloud_frame(area,row,get_tile),None
        except VideoFailure as error:return t,None,error.code
    with ThreadPoolExecutor(max_workers=4) as pool:
        records=list(pool.map(capture,selection))
    data=[(t,img) for t,img,_ in records if img is not None]
    try:
        if not data:
            code=records[0][2] if len({r[2] for r in records})==1 else 'VIDEO_SOURCE_UNAVAILABLE'
            raise VideoFailure(code)
        times=[t for t,_ in data];check_cloud_times(times)
        if now-times[-1]>5400:raise VideoFailure('VIDEO_SOURCE_STALE')
        return times,[img for _,img in data]
    except BaseException:
        for _,img in data:img.close()
        raise

def color(v,scale):
    if v is None:return (155,161,163)
    from PIL.ImageColor import getrgb
    if v<=scale[0][0]:return getrgb(scale[0][1])
    for (lo,lc),(hi,hc) in zip(scale,scale[1:]):
        if v<=hi:
            f=(v-lo)/(hi-lo);return tuple(round(a*(1-f)+b*f) for a,b in zip(getrgb(lc),getrgb(hc)))
    return getrgb(scale[-1][1])

@lru_cache(maxsize=1)
def precipitation_color_tables():
    scale=PRECIPITATION_SCALE;low=scale[0][0];high=scale[-1][0]
    tables=[bytearray(),bytearray(),bytearray()]
    for i in range(65536):
        for table,value in zip(tables,color(low+(high-low)*i/65535,scale)):
            table.append(value)
    return tables

def forecast_rgb(layer,values):
    import numpy as np
    from weather_palette import WIND, TEMPERATURE, PM25, CLOUD_COVER
    if layer=='temperature':
        return TEMPERATURE.rgba(np.asarray(values,dtype=np.float64)+273.15)[...,:3]
    return {'wind':WIND,'pm25':PM25,'cloud_cover':CLOUD_COVER}[layer].rgba(values)[...,:3]

def forecast_map(layer,grid):
    # Interpolate the physical field before applying the color ramp. RGB blending
    # across unrelated scale bands would invent colors unrelated to the value.
    raster=isinstance(grid,Image.Image)
    if raster:
        # GeoTIFF pixels fill the viewport edge to edge; legacy point samples sit on its edges.
        with grid.convert('F') as small:field=small.resize((SIZE,SIZE),Image.Resampling.BILINEAR)
    else:
        with Image.new('F',(N,N)) as small:
            small.putdata([0 if v is None else v for v in grid])
            field=small.resize((SIZE,SIZE),Image.Resampling.BILINEAR,box=(.5,.5,N-.5,N-.5))
    with field:
        if layer in FORECAST_TICKS:
            result=Image.fromarray(forecast_rgb(layer,field))
        else:
            low,high=PRECIPITATION_SCALE[0][0],PRECIPITATION_SCALE[-1][0]
            indexes=field.point(lambda v:(v-low)*(65535/(high-low))).convert('I')
            channels=[indexes.point(table,'L') for table in precipitation_color_tables()];indexes.close()
            result=Image.merge('RGB',channels)
            for channel in channels:channel.close()
    if not raster and any(v is None for v in grid):
        mask=Image.new('L',(N,N));mask.putdata([255 if v is None else 0 for v in grid])
        expanded=mask.resize((SIZE,SIZE),Image.Resampling.BILINEAR,box=(.5,.5,N-.5,N-.5)).point(lambda v:255 if v else 0)
        result.paste('#9ba1a3',(0,0),expanded);mask.close();expanded.close()
    return result

def interpolate_forecast_map(layer,first,second,fraction):
    # Interpolate the forecast value in time before applying its nonlinear palette.
    if isinstance(first,Image.Image):
        import numpy as np
        if first.size!=second.size:
            with second.resize(first.size,Image.Resampling.BILINEAR) as aligned:
                return interpolate_forecast_map(layer,first,aligned,fraction)
        values=np.asarray(first,dtype=np.float32)*(1-fraction)+np.asarray(second,dtype=np.float32)*fraction
        with Image.fromarray(values) as field:
            return forecast_map(layer,field)
    values=[None if a is None or b is None else a*(1-fraction)+b*fraction for a,b in zip(first,second)]
    return forecast_map(layer,values)

def mark_snow(image, precipitation, snow):
    # Stagger small six-armed crystals beneath the cartographic overlay. The
    # colour underneath keeps its original meaning (total precipitation).
    with precipitation.resize(image.size,Image.Resampling.BILINEAR) as total, snow.resize(image.size,Image.Resampling.BILINEAR) as frozen:
        draw=ImageDraw.Draw(image)
        for row,y in enumerate(range(8,image.height,16)):
            for x in range(8+(row%2)*8,image.width,16):
                tips=((x,y),(x-3,y),(min(x+3,image.width-1),y),(x,y-3),(x,min(y+3,image.height-1)))
                if any(total.getpixel(pt)<0.05 or frozen.getpixel(pt)<0.05 for pt in tips):
                    continue
                for dx,dy in ((0,3),(3,2),(3,-2)):
                    draw.line((x-dx,y-dy,x+dx,y+dy),fill='#f0f8ff')

def static_overlay(layer, name, area, times):
    size = OUTPUT_SIZE
    ratio = size/720
    focus = '' if 'members' in area else name.split('·')[-1][:12]
    image = map_overlay(area,size,layer,focus)
    # Leave the georeferenced field at its original 1:1 extent. Only alpha
    # changes under the labels, with a transparent centre and soft shoulders.
    lower = 548 if layer != 'cloud' else 592
    def opacity(y):
        top=max(0.,1-y/142)
        bottom=min(1.,max(0.,(y-lower+14)/120))
        return round(202*top*top + 64*bottom*bottom)
    with Image.new('RGBA',(1,size)) as strip:
        strip.putdata([(5,23,34,opacity(y/ratio)) for y in range(size)])
        with strip.resize((size,size)) as shade:image.alpha_composite(shade)
    # A single floating panel ties the ruler, playback and credits together.
    # Its alpha is independent of the underlying forecast colour.
    with Image.new('RGBA',(size,size)) as panel:
        ImageDraw.Draw(panel).rounded_rectangle(tuple(round(v*ratio) for v in (16,lower,704,704)),
                                                radius=round(21*ratio),fill=(6,25,37,198),
                                                outline=(225,255,253,82),width=max(1,round(ratio)))
        image.alpha_composite(panel)
    sunrise(image, 21, 14, 64, ratio, shadow=True)
    draw=ImageDraw.Draw(image)
    def caption(x, baseline, value, px, *, bold=False, ink='white', align='left'):
        point_size = round(px*ratio)
        left = round(x*ratio)
        if align != 'left':
            width = video_text_width(draw, value, point_size, bold)
            left -= round(width if align=='right' else width/2)
        draw_video_text(draw, (left, round(baseline*ratio)), value, point_size, bold,
                        anchor='ls', fill=ink, stroke_width=round(ratio) if baseline<lower else 0, stroke_fill='#23363c')
    title=name.rsplit('·',1)[-1] or name
    title_size=33
    while title_size>13 and video_text_width(draw,title,round(title_size*ratio),True)>size*.46:title_size-=1
    if video_text_width(draw,title,round(title_size*ratio),True)>size*.46:
        while len(title)>1 and video_text_width(draw,title+'…',round(title_size*ratio),True)>size*.46:title=title[:-1]
        title+='…'
    subtitle='历史卫星云图  /  近 6 小时' if layer=='cloud' else {'wind':'10 米风场','temperature':'温度预报','precipitation':'降水预报','pm25':'PM2.5 预报','cloud_cover':'云量预报'}[layer]+f'  /  {len(times)} 小时'
    if area.get('forecast_detail')=='sampled':subtitle+='  ·  简略版'
    caption(96,34,subtitle,16,bold=True,ink='#bcffed')
    caption(94,78,title,title_size,bold=True)
    if '·' in name:
        context=name.rsplit('·',1)[0]
        if video_text_width(draw,context,round(14*ratio))<size*.46:caption(96,103,context,14,ink='#e0f3f1')
    tibet='54' in area.get('members',())
    if area.get('members')==['71']:
        caption(96,104,'◎ 省级行政中心   • 地级行政中心   + 岛屿位置',14,ink='#edf4f4')
    detail={'wind':'流迹示风向 · 颜色示风速','cloud':'缺测时段跳过' if len(times)<37 else '红外观测',
            'precipitation':'雪花表示含雪区' if area.get('snow_available') else '降水相态暂无数据'}.get(layer)
    if detail:caption(684,663,detail,13,align='right',ink='#beffec')
    if focus:
        center=size//2; radius=round(6*ratio)
        draw.ellipse((center-radius,center-radius,center+radius,center+radius),fill='white',outline='#173842',width=round(2*ratio))
        draw.text((center+round(11*ratio),center-round(13*ratio)),focus,font=ImageFont.truetype(font_path(True),round(18*ratio)),
                  fill='white',stroke_fill='#152637',stroke_width=round(2*ratio))
    if layer!='cloud':
        if layer in FORECAST_TICKS:
            ticks=FORECAST_TICKS[layer]
            def legend_color(value):return tuple(forecast_rgb(layer,value))
        else:
            ticks=[value for value,_ in PRECIPITATION_SCALE]
            def legend_color(value):return color(value,PRECIPITATION_SCALE)
        width=round(540*ratio);step=width/(len(ticks)-1)
        for pixel in range(width+1):
            position=pixel/step;k=min(len(ticks)-2,int(position));f=position-k
            value=ticks[k]*(1-f)+ticks[k+1]*f
            draw.line((round(36*ratio)+pixel,round(565*ratio),round(36*ratio)+pixel,round(574*ratio)),fill=legend_color(value))
        for i,value in enumerate(ticks):
            caption(36+i*step/ratio,595,str(value),14,align='center' if i else 'left')
        caption(684,587,UNITS[layer],16,bold=True,align='right')
    caption(36,636,stamp(times[0]),14,ink='#edf3f3')
    caption(684,636,stamp(times[-1]),14,ink='#edf3f3',align='right')
    source=area.get('weather_source') or weather_source_label(area.get('forecast_source'),area.get('forecast_detail'))
    caption(36,663,'气象源  '+source,15,bold=True)
    credit='Natural Earth · geoBoundaries · CTAmap'
    if image.info.get('registered_boundary_ink'):
        credit+=' · 界线参考自然资源部监制《中国地图》'
    if tibet:
        credit+=' · 西藏自治区自然资源厅'
    credit='底图  '+credit
    credit_size=13 if video_text_width(draw,credit,round(13*ratio)) <= size-round(48*ratio) else 12
    full_credit=video_text_width(draw,credit,round(credit_size*ratio))>size-round(72*ratio)
    caption(360 if full_credit else 36,688,credit,credit_size,align='center' if full_credit else 'left',ink='#c4d6dd')
    freshness=''
    if layer=='cloud':
        freshness='最新观测 '+stamp(times[-1])
    elif (updated_at:=area.get('forecast_updated_at')) is not None:
        label='最近可用' if area.get('forecast_detail')=='sampled' else '更新于'
        freshness=f'{label} {stamp(updated_at)}'
    if freshness:
        caption(360,636,freshness,13,ink='#bde9dd',align='center')
    return image


def transition_steps(layer, first, second):
    if layer=='cloud':return 4 if second-first==600 else 1
    return 6


def clock_text(layer, start, end):
    def short(t,reference):
        value=stamp(t)
        return value[-5:] if value[:5]==stamp(reference)[:5] else value
    if layer=='precipitation':
        text=stamp(start-3600)+'–'+short(start,start-3600)
        if end is not None:text+=' → '+short(end-3600,start-3600)+'–'+short(end,start-3600)
    else:
        text=stamp(start)
        if end is not None:text+=' → '+short(end,start)
    return text+'  北京时间'


def render_sequence(spool, layer, name, area, times, sources, deadline, snow=None):
    size=OUTPUT_SIZE; ratio=size/720
    decorations=static_overlay(layer,name,area,times)
    def load(index):
        image=sources[index].copy() if layer=='cloud' else forecast_map(layer,sources[index])
        if snow is not None:mark_snow(image,sources[index],snow[index])
        return image
    def write(source,caption,timestamp):
        if time.monotonic()>=deadline:raise VideoFailure('VIDEO_TIMEOUT')
        frame=source.resize((size,size),Image.Resampling.LANCZOS if layer=='cloud' else Image.Resampling.BILINEAR)
        if frame.mode!='RGB':
            gray=frame;frame=gray.convert('RGB');gray.close()
        with frame:
            frame.paste(decorations,(0,0),decorations)
            draw=ImageDraw.Draw(frame)
            def moment(value,baseline,px,ink):
                while px>11 and video_text_width(draw,value,round(px*ratio),True)>size*.47:px-=1
                w=video_text_width(draw,value,round(px*ratio),True)
                draw_video_text(draw,(round(size-24*ratio-w),round(baseline*ratio)),value,round(px*ratio),True,
                                anchor='ls',fill=ink,stroke_width=max(1,round(ratio)),stroke_fill='#182e3d')
            date,interval=caption.removesuffix('  北京时间').split(' ',1)
            primary,sep,next_time=interval.partition(' → ')
            moment(date+'   北京时间',34,16,'#d9f8f4')
            moment(primary if layer=='precipitation' else interval,78,29,'white')
            if layer=='precipitation' and sep:moment('过渡至 '+next_time,103,15,'#e3f4fa')
            y=round(612*ratio);left=round(36*ratio);right=size-left;r=round(5*ratio)
            x=left+round((right-left)*(timestamp-times[0])/max(1,times[-1]-times[0]))
            draw.line((left,y,right,y),fill='#627e87',width=round(2*ratio))
            draw.line((left,y,x,y),fill='#85edd4',width=round(3*ratio))
            draw.ellipse((x-r,y-r,x+r,y+r),fill='#97ffe5',outline='#123345',width=max(1,round(ratio)))
            spool.append(frame)
    previous=following=None; count=0
    try:
        if layer=='wind':
            from wind_animation import wind_sequence
            steps=3 if area.get('requested_hours',len(times))==48 else 6
            for field, animation, instant in wind_sequence(SIZE,area,times,sources,steps):
                with field, forecast_map('wind',field) as image:
                    animation.paint(image)
                    write(image,clock_text('wind',instant,None),instant)
                count+=1
            return count
        previous=load(0)
        for i,(start,end) in enumerate(zip(times,times[1:])):
            following=load(i+1);steps=3 if layer!='cloud' and area.get('requested_hours',len(times))==48 else transition_steps(layer,start,end)
            caption=clock_text(layer,start,end if steps>1 else None)
            for j in range(steps):
                fraction=j/steps
                if j==0:write(previous,caption,start)
                else:
                    blended=(interpolate_forecast_map(layer,sources[i],sources[i+1],fraction) if layer in FORECAST_TICKS
                             else Image.blend(previous,following,fraction))
                    with blended:write(blended,caption,start+(end-start)*fraction)
                count+=1
            previous.close();previous=following;following=None
        write(previous,clock_text(layer,times[-1],None),times[-1])
        return count+1
    finally:
        if previous is not None:previous.close()
        if following is not None:following.close()
        decorations.close()


def check_area(args):
    if any(c in args['name'] for c in '\r\n\x00<>'):raise VideoFailure('VIDEO_INPUT_INVALID')
    if args.get('region_id') is not None:
        if args['region_id'] not in REGIONS:raise VideoFailure('VIDEO_INPUT_INVALID')
        return
    lat,lon=args['latitude'],args['longitude']
    if args['layer']=='cloud' and not (-60<=lat<=60 and (75<=lon<=180 or -180<=lon<=-160)):
        raise VideoFailure('VIDEO_NO_COVERAGE')


def prepare_video(args,spool,now=None,fetch=None):
    check_area(args)
    now=time.time() if now is None else now; started=time.monotonic()
    layer=args['layer'];lat=args.get('latitude');lon=args.get('longitude')
    target=REGIONS.get(args.get('region_id'))
    viewport=regional_area(target) if target else None
    name=target['name'] if target else args['name']
    snow=None
    with (pooled_downloads() if fetch is None else nullcontext(fetch)) as download:
        if layer=='cloud':
            with stage('video_fetch_satellite'):
                selection=cloud_times(json.loads(download(ENDPOINTS['cloud'],200000)),now);region=viewport or area(lat,lon,True)
                times,frames=cloud_sequence(region,selection,download,started+100,now)
                region={**region,'weather_source':SATELLITE_SOURCE}
        else:
            region=viewport or area(lat,lon)
            start=args.get('start')
            if start is None:start=math.ceil(now/3600)*3600
            elif start<datetime.fromtimestamp(now,TZ).replace(hour=0,minute=0,second=0,microsecond=0).timestamp():
                raise VideoFailure('VIDEO_INPUT_INVALID')
            times=[start+i*3600 for i in range(args.get('hours',24))]
            detail='native'
            domain=domain_for(layer,region)
            read_forecast=native_wind if layer=='wind' else native_forecast
            pinned={'manifests':{}} if layer=='precipitation' else {}
            try:
                with stage('video_fetch_cams' if layer=='pm25' else 'video_fetch_ifs',fallback_on=VideoFailure):
                    cache_dir=spool.directory.parent if isinstance(spool,FrameFiles) else None
                    frames,source,updated_at=read_forecast(layer,region,times,now,started+25,cache_dir,**pinned)
                times=times[:len(frames)]
            except VideoFailure as error:
                if layer in ('cloud_cover','precipitation','wind'):
                    try:
                        with stage('video_fetch_gfs'):
                            domain='ncep_gfs013'
                            frames,source,updated_at=read_forecast(layer,region,times,now,time.monotonic()+40,cache_dir,
                                                                     domain=domain,**pinned)
                    except VideoFailure as backup_error:
                        if backup_error.code=='VIDEO_OUTSIDE_WINDOW':
                            both=error.code=='VIDEO_OUTSIDE_WINDOW'
                            raise VideoFailure('VIDEO_BOTH_OUTSIDE_WINDOW' if both else 'VIDEO_GFS_OUTSIDE_WINDOW') from backup_error
                        raise
                    times=times[:len(frames)]
                else:
                    if error.code=='VIDEO_OUTSIDE_WINDOW':raise
                    # The whole forecast comes from the same model through its point API.
                    with stage('video_fetch_forecast'):
                        metadata_fetch=fetch if fetch is not None else partial(request,timeout=4)
                        meta=forecast_metadata(layer,region,now,metadata_fetch)
                        updated_at,end=meta or (None,None)
                        if end is not None:
                            times=[t for t in times if t<end]
                            if not times:raise VideoFailure('VIDEO_OUTSIDE_WINDOW')
                        region,times,frames=forecast_frames(layer,lat,lon,now,download,viewport=viewport,hours=len(times),start=start,domain=domain)
                    source=DOMAINS[domain]+' · Open-Meteo'
                    detail='sampled'
            if layer=='precipitation':
                try:
                    snow,snow_source,_=native_forecast('snow_water',region,times,now,time.monotonic()+25,cache_dir,domain=domain,**pinned)
                    if snow_source!=source or len(snow)!=len(frames) or any(a.size!=b.size for a,b in zip(frames,snow)):
                        for img in snow:img.close()
                        snow=None
                except VideoFailure:
                    snow=None
                region={**region,'snow_available':snow is not None}
            region={**region,'requested_hours':args.get('hours',24),'forecast_source':source,'forecast_detail':detail,
                    'forecast_updated_at':updated_at,'weather_source':weather_source_label(source,detail)}
    try:
        with stage('video_render_frames'):count=render_sequence(spool,layer,name,region,times,frames,started+165,**({'snow':snow} if snow is not None else {}))
        metadata={'ok':True,'format_version':2,'layer':layer,'start':times[0],'end':times[-1],
                'frames':count,'source_times':times,'fps':FPS,'generated_at':int(now),'width':OUTPUT_SIZE,'height':OUTPUT_SIZE,
                'weather_source':region['weather_source']}
        if layer!='cloud':metadata['forecast_detail']=region['forecast_detail']
        if target:
            north,west=latlon(region['left'],region['top'],region['world'])
            south,east=latlon(region['left']+region['size'],region['top']+region['size'],region['world'])
            metadata.update(region_id=target['id'],view_bounds=[west,south,east,north])
        return metadata
    finally:
        for img in snow or []:img.close()
        for img in frames:
            if isinstance(img,Image.Image):img.close()

def build_video(args,private,now=None,fetch=None):
    check_area(args)
    directory=output_directory(private);deadline=time.monotonic()+170
    with frame_folder(directory) as job:
        metadata=prepare_video(args,FrameFiles(job),now,fetch)
        return finish_video(job,metadata,directory,deadline)


def build_tool(private, *, frame_output=None):
    @tool(args_schema=Args)
    def weather_video(layer:str,name:str,latitude:float|None=None,longitude:float|None=None,region_id:str|None=None,hours:int=24,start:int|None=None)->dict:
        """Create a timestamped satellite or forecast map video from fixed public sources, no recipients or user URLs."""
        try:
            args={'layer':layer,'name':name,'latitude':latitude,'longitude':longitude,'region_id':region_id,'hours':hours,'start':start}
            if frame_output is not None:return prepare_video(args,frame_output)
            return build_video(args,private)
        except VideoFailure as e:return {'ok':False,'code':e.code}
        except Exception:return {'ok':False,'code':'VIDEO_SOURCE_UNAVAILABLE'}
    return weather_video
