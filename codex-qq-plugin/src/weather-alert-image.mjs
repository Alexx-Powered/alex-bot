import {createCanvas} from '@napi-rs/canvas';
import {WEATHER_REPORT_STYLE as W} from './report-card-canvas.mjs';
import {sunrise} from './report-art.mjs';
import {warningLandscape} from './weather-alert-art.mjs';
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

const lifting=alert=>alert.cancelled===true||alert.change==='解除'||alert.liftTimePending===true;
const pendingPalette=['#374960','#526984','#e8eef5'];

export function weatherAlertHeading(alert){
  if(lifting(alert)){
    const effective=effectiveTime(alert.effective);
    const original=[alert.color,alert.previousColor].find(color=>color!=='未分色'&&Object.hasOwn(palette,color));
    const at=Number.isFinite(effective)?stamp(new Date(effective).toISOString()):'';
    if(alert.liftTimePending||effective>Date.parse(alert.checkedAt||alert.publishedAt)){
      const timing=alert.liftTimePending?'解除时间待确认':at+' 起解除';
      return {title:`${alert.hazard}预警即将解除`,label:timing+' · 此前'+(original||'原')+'预警仍有效',cleared:false};
    }
    return {title:`${alert.hazard}预警已解除`,label:[at,original?'原'+original+'预警':'解除通知'].filter(Boolean).join(' · '),cleared:true};
  }
  const label=alert.matches?.some(m=>m.cityUpdate)?'补充':
    alert.change==='升级'&&alert.previousColor?`升级 · ${alert.previousColor} → ${alert.color}`:alert.change||'新增';
  const display=alert.hazard.replace(/(灾害性天气)预警$/,'$1');
  return {title:`${display}${alert.color==='未分色'?'':alert.color}预警`,label,cleared:false};
}

export function weatherAlertRegion(alert){
  return [...new Set(alert.matches.map(match=>{
    const {area}=match;
    if(area.level==='city' && (alert.bulletins?.length>1 || match.cityUpdate || match.relation==='本地'))
      return area.name.split('·').at(-1);
    return match.districtName || area.name;
  }))].join(' / ');
}

// Measure both paths identically. Reserve the landscape even for multiple
// districts, compound hazards and notices with a future effective time.
function layoutBand(m,alert,multi=false){
  const {title,label,cleared}=weatherAlertHeading(alert);
  const status=cleared?'cleared':lifting(alert)?'pending':'active';
  // Use the same Beijing timestamp as the label. An unconfirmed lift has no clock time.
  const whenLifted=status==='pending'&&!alert.liftTimePending?effectiveTime(alert.effective):NaN;
  const clock=Number.isFinite(whenLifted)?publicationParts(whenLifted):null;
  const labelRows=lines(m,multi?'本次'+label:label,12,241,500);

  const measure=(s,n,weight)=>{
    m.font=weight+' '+n+'px '+FONT;
    return m.measureText(s).width;
  };
  // Some source headlines concatenate 更新 and the entire signal to the issuer.
  const station=alert.issuer.replace(/(气象台|气象局)更新.*预警.*$/u,'$1');
  const when=stamp(alert.publishedAt), byline=station+' · '+when;
  let issuerSize=multi?13:12;
  while(issuerSize>11 && measure(byline,issuerSize,450)>238)issuerSize-=.5;
  const joint=station.match(/^(.+?(?:气象台|科学研究所))(?:、|与)(.+)$/);
  const issuer=measure(byline,issuerSize,450)<=238?[byline]:joint?
    [...lines(m,joint[1],issuerSize,235,450),...lines(m,joint[2],issuerSize,235,450),when]:
    [...lines(m,station,issuerSize,235,450),when];
  let size=multi?28:30;
  while(size>19 && measure(title,size,650)>234)size-=.5;
  let titles=[title];
  if(measure(title,size,650)>234){
    const hazard=alert.hazard.replace(/(灾害性天气)预警$/,'$1');
    const suffix=title.slice(hazard.length);
    const scoped=alert.hazard.match(/^(.+?(?:区|县|市|镇|乡|旗|街道))(.{2,8})$/u);
    size=22;
    if(scoped && measure(scoped[1],17,650)<=236){
      while(size>17&&measure(scoped[1],size,650)>236)size-=.5;
      titles=[scoped[1],...lines(m,scoped[2]+suffix,size,230,650)];
    }else{
      titles=lines(m,hazard,size,230,650);
      if(measure(titles.at(-1)+suffix,size,650)<=230)titles[titles.length-1]+=suffix;
      else titles.push(suffix);
    }
  }
  const copyWidth=Math.max(...titles.map(s=>measure(s,size,650)),...labelRows.map(s=>measure(s,12,500)),
                           ...issuer.map(s=>measure(s,issuerSize,450)));
  const labelExtra=(labelRows.length-1)*18,titleExtra=(titles.length-1)*(size+6);
  const height=(multi?120:133)+labelExtra+titleExtra+(issuer.length-1)*(multi?20:19);
  const draw=(c,top)=>{
    const ink=warningLandscape(c,top,W.width-48,height,alert,status,copyWidth,clock);
    labelRows.forEach((row,i)=>text(c,row,40,top+28+i*18,12,ink,500));
    const titleTop=top+(multi?66:68)+labelExtra-((multi?28:30)-size)*.35;
    titles.forEach((row,i)=>text(c,row,40,titleTop+i*(size+6),size,ink,650));
    const issuerTop=top+(multi?94:101)+labelExtra+titleExtra;
    issuer.forEach((row,i)=>text(c,row,40,issuerTop+i*(multi?20:19),issuerSize,ink,450));
  };
  return {height,draw};
}

async function renderDistricts(alert){
  const list=alert.bulletins;
  const scratch=createCanvas(1,1),m=scratch.getContext('2d');
  const width=W.width,inner=width-80;
  const band=layoutBand(m,alert,true);
  const names=lines(m,weatherAlertRegion(alert),25,width-48,650);
  const top=59+names.length*35;
  const hero=band.height;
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
    band.draw(c,top);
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
  const band=layoutBand(m,alert);
  const redNotice=alert.color==='红色'&&!lifting(alert);

  const bodyLines=lines(m,bodyCopy(alert),15,inner);
  const parents=[...new Map((alert.provinceContext||[]).filter(p=>p.headline!==alert.headline).map(p=>[`${p.headline}|${p.publishedAt}`,p])).values()];
  const parentLines=parents.length?lines(m,parents.map(parentCopy).join('\n'),13,inner):[];
  const headerHeight=61+regionLines.length*36,heroHeight=band.height;
  const noticeTop=headerHeight+heroHeight+16;
  const bodyTop=noticeTop+(redNotice?48:0),bodyHeight=38+bodyLines.length*23;
  const parentTop=bodyTop+bodyHeight+14,parentHeight=parentLines.length?51+parentLines.length*20:0;
  const height=(parentHeight?parentTop+parentHeight:bodyTop+bodyHeight)+47;
  const canvas=createCanvas(Math.round(width*W.scale),Math.ceil(height*W.scale)),c=canvas.getContext('2d');
  c.scale(W.scale,W.scale);c.fillStyle=W.background;c.fillRect(0,0,width,height);
  sunrise(c,24,19,21);text(c,'亚历克斯  /  实时气象预警',52,36,12,W.muted,500);
  regionLines.forEach((s,i)=>text(c,s,24,80+i*36,26,W.ink,650));
  band.draw(c,headerHeight);
  if(redNotice){
    box(c,24,noticeTop,width-48,36,'#fff0f0',12);
    text(c,'0 分 · 拉',40,noticeTop+24,15,'#af1930',650);
    text(c,'红色预警期间应当避免外出',132,noticeTop+24,13,'#922036',600);
  }
  box(c,24,bodyTop,width-48,bodyHeight,'#ffffff');
  bodyLines.forEach((s,i)=>text(c,s,40,bodyTop+34+i*23,15,W.ink));
  if(parentHeight){
    const contextColors=lifting(alert)?pendingPalette:colors;
    box(c,24,parentTop,width-48,parentHeight,contextColors[2]);
    text(c,`${alert.province} · 省级预警`,40,parentTop+28,14,contextColors[0],650);
    parentLines.forEach((s,i)=>text(c,s,40,parentTop+52+i*20,13,contextColors[0]));
  }
  text(c,'来源：'+(['北京市应急管理局','天津市生态环境局'].includes(alert.source)?alert.source:'中国气象局'),24,height-20,11,W.muted);
  try{return {buffer:await encodePngTiles({width:canvas.width,height:canvas.height,
    renderTile:(top,tileHeight)=>Buffer.from(c.getImageData(0,top,canvas.width,tileHeight).data.buffer)}),mimeType:'image/png'};}
  finally{canvas.width=1;canvas.height=1;measuring.width=1;measuring.height=1;}
}
