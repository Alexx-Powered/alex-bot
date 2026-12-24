import { createCanvas } from '@napi-rs/canvas';
import {PM25_BANDS,pm25Band} from './chart-colors.mjs';
import {foothills} from './report-art.mjs';
import { validatePlace } from './locations.mjs';
import { HOUR_MS, localTime } from './weather.mjs';
import {CHINESE_FONT} from './render-fonts.mjs';
const font = CHINESE_FONT;

export function prepareAirChart(data) {
  let city;
  try { city = validatePlace(data?.city); } catch { throw new Error('CHART_CITY_INVALID'); }
  if (data?.timezone !== 'Asia/Shanghai') throw new Error('CHART_TIMEZONE_INVALID');
  const samples = data?.hourly;
  if (!Array.isArray(samples) || samples.length < 2 || samples.length > 240) throw new Error('CHART_DATA_INVALID');
  let previousTime = -Infinity;
  const points = samples.map(sample => {
    const time = typeof sample?.time === 'string' ? Date.parse(sample.time) : NaN;
    if (!Number.isFinite(time) || time % HOUR_MS !== 0 || time <= previousTime) throw new Error('CHART_TIME_INVALID');
    previousTime = time;
    return { time, pm25: typeof sample.pm25 === 'number' && Number.isFinite(sample.pm25) && sample.pm25 >= 0 && sample.pm25 <= 5000 ? sample.pm25 : null };
  });
  if (points.filter(point => point.pm25 !== null).length < 2) throw new Error('CHART_DATA_MISSING');
  const hourCount = (points.at(-1).time - points[0].time) / HOUR_MS + 1;
  if (hourCount > 240) throw new Error('CHART_TIME_INVALID');
  const byTime = new Map(points.map(point => [point.time, point.pm25]));
  const times = Array.from({ length: hourCount }, (_, i) => points[0].time + i * HOUR_MS);
  return { city, labels: times.map(time => localTime(time).slice(5, 16).replace('T', ' ')), values: times.map(time => byTime.get(time) ?? null) };
}

export function renderAirChart(data) {
  const {city,labels,values}=prepareAirChart(data);
  const peak=Math.max(...values.filter(Number.isFinite)),top=Math.max(10,Math.ceil(peak*1.14/10)*10);
  const canvas=createCanvas(1200,640), c=canvas.getContext('2d');
  function title(s,x,y,size,colour='#142a32',bold=false,anchor='left',limit=1080){
    c.font=(bold?'bold ':'')+size+'px '+font;c.fillStyle=colour;c.textAlign=anchor;c.fillText(s,x,y,limit);
  }
  const rounded=(x,y,w,h,fill,r=26)=>{c.fillStyle=fill;c.beginPath();c.roundRect(x,y,w,h,r);c.fill();};
  c.fillStyle='#f4f6f3';c.fillRect(0,0,1200,640);
  title('亚历克斯  ·  空气质量',46,46,25,'#506a66',true);
  title(labels[0]+' — '+labels.at(-1)+'  ·  北京时间',1152,46,23,'#536a66',false,'right',690);
  foothills(c,40,69,1120,144,'air');
  title(city.name+'  ·  PM2.5',73,133,42,'white',true,'left',417);
  title('预报峰值出现于 '+labels[values.indexOf(peak)],75,177,25,'#d0e8e3');
  title(String(+peak.toFixed(1)),707,160,62,'#fff7d6',true,'right',171);
  title('μg/m³',725,158,27,'white');
  rounded(40,233,1120,337,'white');
  title('01',73,285,25,'#147266',true);
  title('逐小时浓度',126,285,30,'#142a32',true);
  PM25_BANDS.forEach((band,i)=>{
    const x=402+122*i;rounded(x,261,116,10,band.color,4);
    title(band.label,x+58,300,20,'#536a66',false,'center',114);
  });
  const X=i=>145+i*941/(values.length-1),Y=v=>503-v*157/top;
  for(let i=0;i<3;i++){
    const v=top*i/2,y=Y(v);
    title(String(v),124,y+7,21,'#546d69',false,'right',71);
    c.fillStyle='#e2ebe6';c.fillRect(X(0),y,942,1.5);
  }
  const ticks=Math.min(7,values.length);
  for(let i=0;i<ticks;i++){
    const a=Math.round(i*(values.length-1)/(ticks-1));
    title(values.length>72?labels[a].slice(0,8):labels[a].slice(-5),X(a),545,20,'#526760',false,'center',122);
  }
  const colours=c.createLinearGradient(0,Y(0),0,Y(top));
  let end=0;
  for(const band of PM25_BANDS){
    colours.addColorStop(end,band.lineColor);end=Math.min(1,band.upper/top);
    colours.addColorStop(end,band.lineColor);if(end===1)break;
  }
  c.strokeStyle=colours;c.lineWidth=4;c.lineCap='round';
  for(let i=0;i<values.length;i++){
    const value=values[i];if(value===null)continue;
    if(Number.isFinite(values[i-1])){
      c.beginPath();c.moveTo(X(i-1),Y(values[i-1]));c.lineTo(X(i),Y(value));c.stroke();
    }
    if(!Number.isFinite(values[i-1])||!Number.isFinite(values[i+1])||value===peak){
      c.fillStyle=pm25Band(value).lineColor;c.beginPath();c.arc(X(i),Y(value),value===peak?6:3,0,Math.PI*2);c.fill();
    }
  }
  const source=data.source?.model==='gefs_aerosols'?'NOAA GEFS-Aerosols':
    data.source?.model==='cams_europe'?'CAMS Europe / ECMWF':'CAMS Global / ECMWF';
  title(source+'  ·  Open-Meteo  ·  缺测处断线',43,613,20,'#546d69',false,'left',650);
  if(/^(osm-|landmark-)/.test(city.id))title('地名 © OpenStreetMap contributors / Wikimedia',1155,613,18,'#546d69',false,'right',445);
  return {buffer:canvas.toBuffer('image/png'),mimeType:'image/png'};
}
