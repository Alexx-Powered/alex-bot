import { createCanvas } from '@napi-rs/canvas';
import {PM25_BANDS,pm25Band} from './chart-colors.mjs';
import {sunrise} from './report-art.mjs';
import {weatherScene} from './weather-scene.mjs';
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
  const canvas=createCanvas(1260,1610), c=canvas.getContext('2d');
  c.scale(1.75,1.75);
  function title(s,x,y,size,colour='#132f35',weight=450,anchor='left',limit=610){
    c.font=weight+' '+size+'px '+font;c.fillStyle=colour;c.textAlign=anchor;
    c.fillText(s,x,y,limit);
  }
  const rounded=(x,y,w,h,fill,r=26)=>{c.fillStyle=fill;c.beginPath();c.roundRect(x,y,w,h,r);c.fill();};
  const source=data.source?.model==='daily_selection'?data.source.name:
    data.source?.model==='gefs_aerosols'?'NOAA GEFS-Aerosols':
    data.source?.model==='cams_europe'?'CAMS Europe / ECMWF':'CAMS Global / ECMWF';
  const first=localTime(Date.parse(data.hourly[0].time)).slice(0,10);
  const last=localTime(Date.parse(data.hourly.at(-1).time)).slice(0,10);
  const dates=first===last?first:first+'  —  '+last.slice(first.slice(0,4)===last.slice(0,4)?5:0);
  c.fillStyle='#f1f4f1';c.fillRect(0,0,720,920);
  sunrise(c,34,27,32);
  title('亚历克斯',77,55,21,'#132f35',680);
  title('│  空气质量',174,55,20,'#536b70');
  title(dates.replaceAll('-','.'),684,54,21,'#536b70',500,'right',338);
  title(city.name+'  ·  PM2.5',33,120,44,'#132f35',710,'left',478);
  title('逐小时预报',684,116,21,'#536b70',470,'right');
  weatherScene(c,26,151,668,228,'morning');
  const twoDays=values.length===48&&labels[0].endsWith('00:00');
  title((twoDays?'两日':values.length+' 小时')+'预报峰值    /    μg/m³',55,206,22,'#dff3ee',530);
  title(String(+peak.toFixed(1)),51,289,75,'white',720,'left',314);
  const [month,day,clock]=labels[values.indexOf(peak)].split(/[- ]/);
  title(Number(month)+' 月 '+Number(day)+' 日 '+clock+' 达到峰值',57,344,24,'white',540,'left',376);
  rounded(26,398,668,410,'#fff');
  title('01',53,449,22,'#007566',660);
  title('PM2.5 浓度',99,450,28,'#132f35',690);
  title(source.split(' ')[0]+'    /    μg/m³',662,448,19,'#536b70',490,'right',275);
  PM25_BANDS.forEach((band,i)=>{
    const x=54+102*i;rounded(x,482,98,9,band.color,3);
    title(band.label,x+49,519,16,'#536b70',520,'center',97);
  });
  const X=i=>100+i*552/(twoDays?48:values.length-1),Y=v=>737-v*168/top;
  for(let i=0;i<3;i++){
    const v=top*i/2,y=Y(v);
    title(String(v),90,y+6,16,'#536b70',500,'right',52);
    c.fillStyle='#dce5e1';c.fillRect(X(0),y,552,1);
  }
  for(let i=1,day=0;i<values.length;i++){
    if(labels[i].endsWith('00:00') && day++%2===0){
      c.fillStyle='#f4f8f7';c.fillRect(X(i),569,Math.min(X(i+24),652)-X(i),168);
      c.fillStyle='#dce5e1';c.fillRect(X(i),569,1,168);
    }
  }
  const ticks=twoDays?9:Math.min(values.length>72?6:7,values.length);
  for(let i=0;i<ticks;i++){
    const a=twoDays?i*6:Math.round(i*(values.length-1)/(ticks-1));
    const label=twoDays?(a===48?'24':labels[a].slice(-5,-3)):values.length>72?labels[a].slice(0,8):labels[a].slice(-5);
    title(label,twoDays?100+a*552/48:X(a),769,16,'#526760',500,'center',87);
  }
  if(!values.includes(null)){
    const tint=c.createLinearGradient(0,Y(top),0,Y(0));
    tint.addColorStop(0,'#eab05346');tint.addColorStop(1,'#eab05306');
    c.beginPath();c.moveTo(X(0),Y(0));
    values.forEach((value,i)=>c.lineTo(X(i),Y(value)));
    c.lineTo(X(values.length-1),Y(0));c.closePath();c.fillStyle=tint;c.fill();
  }
  const colours=c.createLinearGradient(0,Y(0),0,Y(top));
  let end=0;
  for(const band of PM25_BANDS){
    colours.addColorStop(end,band.lineColor);end=Math.min(1,band.upper/top);
    colours.addColorStop(end,band.lineColor);if(end===1)break;
  }
  c.strokeStyle=colours;c.lineWidth=3.6;c.lineCap='round';
  for(let i=0;i<values.length;i++){
    const value=values[i];if(value===null)continue;
    if(Number.isFinite(values[i-1])){
      c.beginPath();c.moveTo(X(i-1),Y(values[i-1]));c.lineTo(X(i),Y(value));c.stroke();
    }
    if(!Number.isFinite(values[i-1])||!Number.isFinite(values[i+1])||value===peak){
      c.fillStyle=pm25Band(value).lineColor;c.beginPath();c.arc(X(i),Y(value),value===peak?4:2.3,0,Math.PI*2);c.fill();
    }
  }
  title(source+'  /  Open-Meteo    ·    北京时间',34,856,17,'#536b70');
  const attribution=/^(osm-|landmark-)/.test(city.id)?'   ·   地名 © OpenStreetMap contributors / Wikimedia':'';
  title('模型预报    ·    缺失处断线'+attribution,34,886,17,'#536b70',460,'left',650);
  return {buffer:canvas.toBuffer('image/png'),mimeType:'image/png'};
}
