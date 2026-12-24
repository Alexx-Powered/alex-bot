import {createCanvas} from '@napi-rs/canvas';
import {WEATHER_REPORT_STYLE as W} from './report-card-canvas.mjs';
import {sunrise} from './report-art.mjs';
import {encodePngTiles} from './png-strips.mjs';

const FONT='Weather Noto, Alex CJK, sans-serif';
const palette={白色:['#52616b','#70828f','#f1f5f7'],蓝色:['#17446b','#286791','#e7f1fa'],黄色:['#795b16','#997321','#fff4d5'],
  橙色:['#80431e','#b66a2c','#fff0e3'],红色:['#802e36','#a9444a','#fbe9e8'],未分色:['#14343c','#1c5558','#e5efed']};
const text=(c,s,x,y,size=14,color=W.ink,weight=400)=>{c.font=`${weight} ${size}px ${FONT}`;c.fillStyle=color;c.fillText(s,x,y);};
function lines(c,s,size,width,weight=400){c.font=`${weight} ${size}px ${FONT}`;const result=[];
  for(const paragraph of String(s).split(/\r?\n/)){let line='';for(const ch of paragraph){if(line&&c.measureText(line+ch).width>width){
    const chars=[...line],carry=/^[，。；：！？、）》】」』）,.!?;:)\]]$/.test(ch)&&chars.length>1?chars.pop():'';
    result.push(chars.join(''));line=carry;
  }line+=ch;}if(line)result.push(line);}
  return result;
}
const box=(c,x,y,w,h,fill,r=18)=>{c.fillStyle=fill;c.beginPath();c.roundRect(x,y,w,h,r);c.fill();};
const stamp=s=>Number.isFinite(Date.parse(s))?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(s)):'—';
const publicationParts=s=>Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric',hourCycle:'h23'}).formatToParts(new Date(s)).map(p=>[p.type,p.value]));
const samePublication=(match,parts)=>(!match[1]||+match[1]===+parts.year)&&+match[2]===+parts.month&&+match[3]===+parts.day&&+match[4]===+parts.hour&&+(match[5]||0)===+parts.minute;
function parentCopy(p){
  const headline=String(p.headline).replace(/[。.]$/,'');
  const date=headline.match(/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日\s*(\d{1,2})时(?:(\d{1,2})分)?/);
  const compact=date&&Number.isFinite(Date.parse(p.publishedAt))&&samePublication(date,publicationParts(p.publishedAt))?headline.replace(date[0],''):headline;
  return `${compact}（${stamp(p.publishedAt)}）`;
}

// Omit only the publication prefix already displayed in the heading. Keep the
// complete scope, validity period and advice; unfamiliar wording stays intact.
function bodyCopy(alert){
  const full=alert.description;
  if(!Number.isFinite(Date.parse(alert.publishedAt)))return full;
  const escape=s=>String(s).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const pattern=new RegExp(`^${escape(alert.issuer)}\\s*(?:(\\d{4})年)?(\\d{1,2})月(\\d{1,2})日\\s*(\\d{1,2})时(?:(\\d{1,2})分)?发布${escape(alert.hazard)}${escape(alert.color==='未分色'?'':alert.color)}(?:省级)?预警(?:信号)?[：:]\\s*`);
  const match=full.match(pattern);if(!match||match[0].length===full.length)return full;
  if(!samePublication(match,publicationParts(alert.publishedAt)))return full;
  return full.slice(match[0].length);
}

// The CMA feed uses Beijing local time; regional sources can supply ISO timestamps.
function effectiveTime(value){
  if(typeof value!=='string')return NaN;
  const local=value.match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}:\d{2})(:\d{2})?$/);
  if(local)return Date.parse(`${local[1]}-${local[2]}-${local[3]}T${local[4]}${local[5]||':00'}+08:00`);
  return /(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;
}

export function weatherAlertHeading(alert){
  const cancellation=alert.cancelled===true||alert.change==='解除';
  if(cancellation){
    const effective=effectiveTime(alert.effective);
    if(effective>Date.parse(alert.checkedAt||alert.publishedAt)){
      return {title:`${alert.hazard}预警即将解除`,label:`${stamp(new Date(effective).toISOString())} 起解除`,cleared:false};
    }
    const original=[alert.color,alert.previousColor].find(color=>color!=='未分色'&&Object.hasOwn(palette,color));
    return {title:`${alert.hazard}预警解除`,label:`${alert.hazard}${original||''}预警：`,cleared:true};
  }
  const label=alert.matches?.some(m=>m.cityUpdate)?'补充':
    alert.change==='升级'&&alert.previousColor?`升级 · ${alert.previousColor} → ${alert.color}`:alert.change||'新增';
  return {title:`${alert.hazard}${alert.color==='未分色'?'':alert.color}预警`,label,cleared:false};
}

export function weatherAlertRegion(alert){
  return [...new Set(alert.matches.map(match=>{
    const {area}=match;
    if(area.level==='city' && (alert.bulletins?.length>1 || match.cityUpdate || match.relation==='本地'))
      return area.name.split('·').at(-1);
    return match.districtName || area.name;
  }))].join(' / ');
}

function band(c,top,height,alert,cleared,space){
  const shades=cleared?['#13524e','#1d7363']:{
    黄色:['#ffe0a0','#f6c054'],橙色:['#993b16','#bd4f1b'],蓝色:['#174971','#21699c'],红色:['#8b2d34','#b0383e']
  }[alert.color] || palette[alert.color] || palette.未分色;
  const ink=!cleared&&alert.color==='黄色'?'#392a11':'#ffffff';
  const fill=c.createLinearGradient(24,top,W.width-24,top+height);
  fill.addColorStop(0,shades[0]);fill.addColorStop(1,shades[1]);
  box(c,24,top,W.width-48,height,fill,21);
  c.save();c.clip();c.translate(W.width-85,top+height/2);
  c.lineCap='round';c.lineJoin='round';
  for(let i=0;i<7;i++){
    c.beginPath();c.arc(0,0,46+i*12,0,Math.PI*2);
    c.strokeStyle=ink+'20';c.lineWidth=.8;c.stroke();
  }
  if(space){
    c.strokeStyle=ink;c.lineWidth=3;
    const line=(...points)=>{c.beginPath();c.moveTo(points[0],points[1]);for(let i=2;i<points.length;i+=2)c.lineTo(points[i],points[i+1]);c.stroke();};
    if(cleared){c.beginPath();c.arc(0,0,29,0,Math.PI*2);c.stroke();line(-14,1,-4,12,16,-12);}
    else if(alert.hazard.includes('雪')){
      for(let i=0;i<6;i++){c.rotate(Math.PI/3);line(0,0,0,-34);line(-9,-27,0,-19,9,-27);}
    }else if(alert.hazard.includes('雨')){
      c.beginPath();c.moveTo(-24,5);c.bezierCurveTo(-44,5,-40,-21,-23,-19);
      c.bezierCurveTo(-18,-43,10,-42,14,-22);c.bezierCurveTo(37,-28,43,4,24,5);
      c.closePath();c.stroke();for(const x of [-18,0,18])line(x+3,15,x-3,29);
    }else{
      line(0,-31,34,26,-34,26,0,-31);line(0,-11,0,7);line(0,16,0,17);
    }
  }
  c.restore();
  return ink;
}

async function renderDistricts(alert){
  const list=alert.bulletins;
  const scratch=createCanvas(1,1),m=scratch.getContext('2d');
  const width=W.width,inner=width-80;
  const {title,label}=weatherAlertHeading(alert);
  const names=lines(m,weatherAlertRegion(alert),25,width-48,650);
  const top=59+names.length*35;
  const lead=lines(m,alert.issuer+' · '+stamp(alert.publishedAt),13,inner);
  const hero=100+lead.length*20;
  const red=list.some(b=>b.color==='红色');
  const full=list.length<=4 && list.reduce((n,b)=>n+b.description.length,0)<=1100;
  const items=list.map((b,i)=>{
    const issuer=lines(m,b.issuer,15,inner-148,650);
    const body=(i===0||full)?lines(m,bodyCopy(b),14,inner):[];
    return {issuer,body,level:b.color,stamp:stamp(b.publishedAt),height:33+issuer.length*21+(body.length?body.length*21+10:0)};
  });
  const start=top+hero+14+(red?48:0),bottom=start+items.reduce((v,r)=>v+r.height,0);
  const height=bottom+51;
  // Limit canvas memory on large county lists and stay under the QQ upload limit.
  const scale=Math.min(3,Math.sqrt(8000000/(width*height)),15000/height);
  const canvas=createCanvas(Math.round(width*scale),Math.ceil(height*scale)),c=canvas.getContext('2d');
  try{
    c.scale(scale,scale);c.fillStyle=W.background;c.fillRect(0,0,width,height);
    sunrise(c,24,17,21);text(c,'亚历克斯  /  实时气象预警',52,34,12,W.muted,500);
    text(c,'本轮 '+list.length+' 份通告',width-112,34,12,W.muted,500);
    names.forEach((s,i)=>text(c,s,24,77+i*35,25,W.ink,650));
    const room=lines(m,title,28,inner-84,650).length===1 &&
      lines(m,'本次'+label,12,inner-84,500).length===1 && lines(m,alert.issuer+' · '+stamp(alert.publishedAt),13,inner-84).length===1;
    const ink=band(c,top,hero,alert,false,room);
    text(c,'本次'+label,41,top+28,12,ink,500);
    c.font='650 28px '+FONT;c.fillStyle=ink;c.fillText(title,40,top+66,inner);
    lead.forEach((s,i)=>text(c,s,41,top+94+i*20,13,ink));
    if(red){
      box(c,24,start-48,width-48,36,'#fff0f0',12);
      text(c,'0 分 · 拉',40,start-24,15,'#af1930',650);
      text(c,'红色预警期间应当避免外出',132,start-24,13,'#922036',600);
    }
    box(c,24,start,width-48,bottom-start,'#ffffff');
    let y=start;
    for(const [i,row] of items.entries()){
      const tone=palette[row.level]||palette.未分色;
      if(i){c.fillStyle=W.border;c.fillRect(40,y,inner,1);}
      box(c,40,y+15,43,23,tone[2],7);
      text(c,row.level,48,y+31,13,tone[0],650);
      row.issuer.forEach((s,j)=>text(c,s,93,y+32+j*21,15,W.ink,650));
      text(c,row.stamp,width-128,y+31,12,W.muted,500);
      row.body.forEach((s,j)=>text(c,s,40,y+42+row.issuer.length*21+j*21,14,W.ink));
      y+=row.height;
    }
    text(c,'来源：中国气象局',24,height-21,11,W.muted);
    text(c,'各地以当地气象台通告为准',width-160,height-21,11,W.muted);
    const buffer=await encodePngTiles({width:canvas.width,height:canvas.height,
      renderTile:(top,tileHeight)=>Buffer.from(c.getImageData(0,top,canvas.width,tileHeight).data.buffer)});
    return {buffer,mimeType:'image/png'};
  }finally{canvas.width=1;canvas.height=1;}
}

/** Active warnings use their level color. The cleared notice uses a green header. */
export async function renderWeatherAlert(alert){
  if(!alert||!Array.isArray(alert.matches)||!alert.matches.length||typeof alert.description!=='string'||alert.description.length>9000)throw Error('ALERT_IMAGE_INVALID');
  if(alert.bulletins?.length>1)return renderDistricts(alert);
  const measuring=createCanvas(2,2),m=measuring.getContext('2d');
  const width=W.width,inner=width-80,colors=palette[alert.color]||palette.未分色;
  const regions=weatherAlertRegion(alert);
  const regionLines=lines(m,regions,26,width-48,650);
  const {title,label,cleared}=weatherAlertHeading(alert);
  const redNotice=alert.color==='红色'&&!alert.cancelled&&alert.change!=='解除';

  const titleLines=lines(m,title,30,inner,650);
  const labelX=40;
  const labelLines=lines(m,label,12,width-40-labelX,500);
  const extraLabelHeight=(labelLines.length-1)*18;
  const issuerLines=lines(m,`${alert.issuer} · ${stamp(alert.publishedAt)}`,12,inner);
  const bodyLines=lines(m,bodyCopy(alert),15,inner);
  const parents=[...new Map((alert.provinceContext||[]).filter(p=>p.headline!==alert.headline).map(p=>[`${p.headline}|${p.publishedAt}`,p])).values()];
  const parentLines=parents.length?lines(m,parents.map(parentCopy).join('\n'),13,inner):[];
  const headerHeight=61+regionLines.length*36,heroHeight=75+extraLabelHeight+titleLines.length*39+issuerLines.length*19;
  const noticeTop=headerHeight+heroHeight+16;
  const bodyTop=noticeTop+(redNotice?48:0),bodyHeight=38+bodyLines.length*23;
  const parentTop=bodyTop+bodyHeight+14,parentHeight=parentLines.length?51+parentLines.length*20:0;
  const height=(parentHeight?parentTop+parentHeight:bodyTop+bodyHeight)+47;
  const canvas=createCanvas(Math.round(width*W.scale),Math.ceil(height*W.scale)),c=canvas.getContext('2d');
  c.scale(W.scale,W.scale);c.fillStyle=W.background;c.fillRect(0,0,width,height);
  sunrise(c,24,19,21);text(c,'亚历克斯  /  实时气象预警',52,36,12,W.muted,500);
  regionLines.forEach((s,i)=>text(c,s,24,80+i*36,26,W.ink,650));
  const room=lines(m,title,30,inner-88,650).length===1 &&
    lines(m,alert.issuer+' · '+stamp(alert.publishedAt),12,inner-88).length===1 && lines(m,label,12,inner-88,500).length===1;
  const heroInk=band(c,headerHeight,heroHeight,alert,cleared,room);
  labelLines.forEach((s,i)=>text(c,s,labelX,headerHeight+28+i*18,12,heroInk,500));
  let y=headerHeight+68+extraLabelHeight;for(const s of titleLines){text(c,s,40,y,30,heroInk,650);y+=39;}
  for(const s of issuerLines){text(c,s,40,y+1,12,heroInk,450);y+=19;}
  if(redNotice){
    box(c,24,noticeTop,width-48,36,'#fff0f0',12);
    text(c,'0 分 · 拉',40,noticeTop+24,15,'#af1930',650);
    text(c,'红色预警期间应当避免外出',132,noticeTop+24,13,'#922036',600);
  }
  box(c,24,bodyTop,width-48,bodyHeight,'#ffffff');
  bodyLines.forEach((s,i)=>text(c,s,40,bodyTop+34+i*23,15,W.ink));
  if(parentHeight){
    const contextColors=cleared?palette.白色:colors;
    box(c,24,parentTop,width-48,parentHeight,contextColors[2]);
    text(c,`${alert.province} · 省级预警`,40,parentTop+28,14,contextColors[0],650);
    parentLines.forEach((s,i)=>text(c,s,40,parentTop+52+i*20,13,contextColors[0]));
  }
  text(c,'来源：'+(['北京市应急管理局','天津市生态环境局'].includes(alert.source)?alert.source:'中国气象局'),24,height-20,11,W.muted);
  try{return {buffer:await encodePngTiles({width:canvas.width,height:canvas.height,
    renderTile:(top,tileHeight)=>Buffer.from(c.getImageData(0,top,canvas.width,tileHeight).data.buffer)}),mimeType:'image/png'};}
  finally{canvas.width=1;canvas.height=1;measuring.width=1;measuring.height=1;}
}
