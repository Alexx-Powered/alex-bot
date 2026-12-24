import {createCanvas,loadImage} from '@napi-rs/canvas';
import {fileURLToPath} from 'node:url';
const mascot=await loadImage(fileURLToPath(new URL('../public/logo.png',import.meta.url)));
import {encodePngTiles} from './png-strips.mjs';
import {text,rect,FONT,WEATHER_REPORT_STYLE as S} from './report-card-canvas.mjs';

// Use the classroom card palette for both the label and the time range.
const grades={
 S:['#155644','#d9eee4','#f5f9f7','全天无课'],
 A:['#24546b','#e0eef5','#f2f7fb','直至末节'],
 B:['#55457e','#eae5f5','#f7f5fb','整段空闲'],
 C:['#8f5015','#fbe7c9','#fdf8f0','即将下课'],
 D:['#655c54','#eeebe6','#f8f7f4','局部空闲'],
};
function gradeChip(c,grade,x,y){
 const [ink,bg,,label]=grades[grade];
 rect(c,x,y,224,43,bg,11);
 text(c,grade+' 级 · '+label,x+112,y+30,24,ink,630,{align:'center'});
}
const lx=40,lw=682,rx=750,rw=1010,W=1800;
const left=lx+32, edge=lx+lw-32;
const gap=25,rowPitch=78,bodyHeader=108;
function wrap(c,value,width,size,weight){
  c.font=weight+' '+size+'px '+FONT;
  const lines=[];
  let line='';
  for(const word of value.match(/[0-9:—–]+|./gu)??[]){
    if(line && c.measureText(line+word).width>width){lines.push(line);line='';}
    line+=word;
  }
  if(line)lines.push(line);
  return lines;
}

function layout(data){
  const measure=createCanvas(1,1).getContext('2d');
  const groups=[data.small,data.other].filter(rows=>rows.length);
  const count=data.small.length+data.other.length;
  const notice=data.best?[]:wrap(measure,data.overview.notice,512,28,480);
  const top=494+Math.max(0,notice.length-3)*40;
  const tableH=284+groups.length*58+count*rowPitch+124;
  const mainTop=top+tableH+gap,mainHeight=108+rowPitch*data.reference.length+9;
  const refTop=mainTop+mainHeight+gap;
  const sections=data.sessions.map(({name,plans})=>{
    const rows=plans.map(row=>{
      if(row.kind!=='route')return {...row,height:259};
      const lines=wrap(measure,row.segments.join(' → '),rw-126,29,560);
      return {...row,lines,height:Math.max(259,168+lines.length*42)};
    });
    return {name,rows,h:bodyHeader+Math.max(160,rows.reduce((a,row)=>a+row.height,0))+22};
  });
  const naturalBottom=top+sections.reduce((total,s)=>total+s.h,0)+2*gap;
  const bottom=Math.max(refTop+535,naturalBottom);
  let y=top;
  for(const s of sections){
    s.y=y;
    s.h+=(bottom-naturalBottom)/3;
    let cursor=y+bodyHeader;
    for(const row of s.rows){
      row.y=cursor;
      row.height+=(bottom-naturalBottom)/(3*s.rows.length);
      cursor+=row.height;
    }
    y+=s.h+gap;
  }
  const refH=bottom-refTop;
  const timeOffsets=Array.from({length:7},(_,i)=>refTop+141+46*i+Math.round((refH-535)*i/6));
  return {groups,count,notice,top,tableH,mainTop,mainHeight,refTop,sections,bottom,refH,timeOffsets,H:bottom+146};
}

const C={heroFrom:'#74392f',heroTo:'#cf7d48',heroInk:'#fffaf3',heroMuted:'#ffe4ce',mini:'#4d1e2270'};
const F='#c8eadb',FI='#125e4c',TEAL='#237672',gray='#677974',light='#e0e8e3',soft='#f0f6f3';
function draw(c,data,layout,from,to){
  const {groups,count,notice,top,tableH,mainTop,mainHeight,refTop,sections,bottom,refH,timeOffsets,H}=layout;
  c.fillStyle=S.background;c.fillRect(0,0,W,H);
  const t=(s,x,y,size=26,color=S.ink,w=450,opt={})=>text(c,s,x,y,size,color,w,opt);
  const mono=(s,x,y,size=26,color=S.ink,w=500,align='left')=>t(s,x,y,size,color,w,{mono:true,align});
  const box=(x,y,w,h,bg,r=16,stroke)=>rect(c,x,y,w,h,bg,r,stroke);
  const rule=(x,y,w,col=light)=>box(x,y,w,2,col,0);
  const panel=(x,y,w,h,num,title,cap)=>{
    box(x,y,w,h,'#fff',36,S.border);
    mono(num,x+32,y+65,28,TEAL,570);
    t(title,x+96,y+68,41,S.ink,720);
    t(cap,x+w-32,y+64,23,gray,450,{align:'right',mono:true});
  };
  // Weather masthead, full-width summary, same left/right bounds as the production board.
  if(from<top){
  c.save(); c.beginPath();c.roundRect(41,36,126,126,30);c.clip();c.drawImage(mascot,41,36,126,126);c.restore();
  t(data.demo?'亚历克斯  ·  自习日报  /  示例数据':'亚历克斯  ·  自习日报',194,62,28,S.muted,520);
  t('三号楼自习指南',190,154,74,S.ink,750);
  t('北航学院路校区',1752,63,28,S.muted,470,{align:'right'});
  mono(data.date.replaceAll('-','.'),1562,147,50,S.ink,565,'right');
  t(data.weekday,1752,146,43,S.ink,650,{align:'right'});
  const hero=c.createLinearGradient(40,201,1760,460);
  hero.addColorStop(0,C.heroFrom);hero.addColorStop(1,C.heroTo);
  c.save();c.shadowColor='#60332323';c.shadowBlur=24;c.shadowOffsetY=9;
  box(40,199,1720,top-230,hero,46);c.restore();
  // Leave both text columns intact. The clock tower sits in their gutter.
  c.save();c.beginPath();c.roundRect(40,199,1720,top-230,46);c.clip();
  c.translate(786,top-31);
  const disk=(x,y,r,bg)=>{c.fillStyle=bg;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill();};
  const glow=c.createRadialGradient(21,-138,5,21,-138,246);
  glow.addColorStop(0,'#ffd48bcd');glow.addColorStop(1,'#f59c5500');c.fillStyle=glow;c.fillRect(-254,-400,560,420);
  disk(32,-156,73,'#ffdc9f');
  for(let i=-3;i<=3;i++){
    box(i*60-30,-78,60,80,'#864637',0);
    for(const dy of [-58,-27])for(const dx of [-22,2])box(i*60+dx,dy,11,19,'#f3b985',1);
  }
  box(-73,-130,146,145,'#743628',0);box(-81,-136,162,10,'#ffc190',1);
  for(let i=-3;i<=3;i++)box(i*19-5,-113,10,126,'#b97451',1);
  box(-38,-209,76,73,'#884032',0);box(-44,-212,88,8,'#5d322d',1);
  disk(0,-170,24,'#ffedbf');
  c.beginPath();c.moveTo(-12,-177);c.lineTo(0,-170);c.lineTo(0,-186);c.strokeStyle='#71352b';c.lineWidth=4;c.stroke();
  for(let i=-5;i<=5;i++){if(!i)continue;disk(i*33,-9,18+Math.abs(i%3)*5,'#592b28');}
  c.restore();
  const best=data.best;
  if(best){
    t('全天免换座  ·  首选教室',86,262,30,C.heroMuted,510);
    mono(best.room,82,360,90,C.heroInk,680);
    t(best.small?'小教室':'普通教室',295,350,35,C.heroInk,540);
    mono(best.usable_from+' — '+best.usable_until,87,420,31,C.heroInk,480);
    t(best.window.split('·').at(-1).trim(),398,419,28,C.heroInk,470);
  }else{
    t(data.overview.headline,86,273,43,C.heroInk,700,{maxWidth:515});
    notice.forEach((line,i)=>t(line,86,327+40*i,28,C.heroInk,480));
  }
  const stats=[['纳入规划',count+' 间'],['全天无课',data.allDayCount+' 间'],['待确认',data.unknown+' 节']];
  stats.forEach(([k,v],i)=>{
   const x=976+i*252;
   box(x,244,233,115,C.mini,24);
   t(k,x+25,286,26,C.heroMuted,500);
   mono(v,x+25,335,35,C.heroInk,620);
  });
  t('整段可用的小教室优先，实际开放和座位以现场为准。',975,420,26,C.heroInk,460,{maxWidth:724});
  }
  // Existing 14-cell grid, including the two 12 px session breaks.
  panel(lx,top,lw,tableH,'01','教室空闲信息','每格一节课');
  [['空闲',F,FI],['有课','#fff',gray],['待确认','#fae8b9','#795a20']].forEach(([label,bg,fg],i)=>{
   const x=left+205*i;
   box(x,top+106,28,28,bg,6,i===1?'#aebfb8':undefined);
   t(label,x+42,top+130,25,fg,500);
  });
  const tileX=p=>lx+113+(p-1)*35+(p>5?12:0)+(p>10?12:0);
  for(const [n,k,label] of [[1,5,'上午'],[6,10,'下午'],[11,14,'晚上']]){
   const x=tileX(n), width=tileX(k)+30-x;
   t(label,x+width/2,top+185,26,S.ink,640,{align:'center'});
   mono(data.periods[n-1][0]+'–'+data.periods[k-1][1],x+width/2,top+218,19,gray,480,'center');
  }
  t('常用晚间起点为第 12 节，19:50 开始。',left,top+263,23,gray);
  function classroomRow(room,states,ty,reference=false){
     if(ty>to || ty+56<from)return;
     mono(room,lx+(reference?22:27),ty+38,reference?24:29,S.ink,640);
     for(let n=1;n<=14;n++){
       const state=states[n-1],x=tileX(n);
       const [bg,fg]=state==='F'?[F,FI]:state==='B'?['#fff','#83908a']:['#fae8b9','#795a20'];
       box(x,ty,30,55,bg,6,state==='B'?'#bfcec6':undefined);
       mono(state==='?'?'?':n,x+15,ty+35,20,fg,state==='F'?630:430,'center');
     }
  }
  let ty=top+284;
  for(let i=0;i<groups.length;i++){
   const rows=groups[i];
   box(lx+22,ty,lw-44,44,soft,10);
   t(rows===data.small?'小教室':'其他教室',left+3,ty+31,24,TEAL,640);
   mono(rows.length+' 间',edge-4,ty+31,22,TEAL,490,'right');
   ty+=58;
   for(const row of rows){
     classroomRow(row.name,row.slots,ty);
     ty+=rowPitch;
   }
  }
  rule(left,ty,618);
  t('按规则排除的教室',left,ty+42,23,gray,550);
  mono(data.excluded.join(' · '),left,ty+84,22,gray,480);
  panel(lx,mainTop,lw,mainHeight,'02','老主楼','仅供查看 · 不参与推荐');
  data.reference.forEach((r,index)=>classroomRow(r.name,r.slots,mainTop+108+rowPitch*index,true));
  panel(lx,refTop,lw,refH,'03','课节时间速查','北京时间');
  for(let i=0;i<7;i++){
   const baseline=timeOffsets[i];
   for(let j=0;j<2;j++){
    const p=i+j*7,x=left+323*j;
    mono(String(p+1).padStart(2,'0'),x,baseline,25,TEAL,600);
    mono(data.periods[p].join('–'),x+56,baseline,27,S.ink,500);
    if(i!==6)rule(x,Math.round((baseline+timeOffsets[i+1])/2)-9,288,'#e9efeb');
   }
  }
  box(left,bottom-85,618,57,soft,14);
  t('晚间常用 19:50 起，优先覆盖整个晚上。',left+17,bottom-47,24,TEAL,520);
  // Preserve the individual five recommendations per session; no grouping.
  for(let i=0;i<3;i++){
   const s=sections[i],p=[1,6,11][i],q=[5,10,14][i];
   if(s.y>to || s.y+s.h<from)continue;
   panel(rx,s.y,rw,s.h,'0'+(4+i),s.name+'建议','第 '+p+'–'+q+' 节    /    '+data.periods[p-1][0]+'–'+data.periods[q-1][1]);
   const x=rx+32,w=rw-64;
   if(!s.rows.length)t('本时段未查到空闲教室。',x+22,s.y+bodyHeader+65,30,gray);
   s.rows.forEach((r,j)=>{
     const a=r.y;
     if(a>to||a+r.height<from)return;
     if(r.kind==='route'){
       box(x,a,w,r.height-16,'#fdf8f0',22);
       t('衔接方案  ·  换座 '+r.moves+' 次',x+25,a+52,27,'#8f5015',630);
       r.lines.forEach((line,k)=>t(line,x+25,a+108+42*k,29,S.ink,560));
       t(r.reason,x+25,a+158+42*(r.lines.length-1),25,gray,450,{maxWidth:w-50});
       return;
     }
     const [ink,,tint]=grades[r.grade];
     box(x,a,w,r.height-16,tint,22);
     gradeChip(c,r.grade,x+22,a+19);
     mono(String(j+1).padStart(2,'0'),x+w-26,a+52,29,ink,540,'right');
     mono(r.room,x+24,a+121,51,S.ink,680);
     t(r.small?'小教室':'普通教室',x+144,a+116,30,S.ink,570);
     mono(r.usable_from+' — '+r.usable_until,x+25,a+170,32,ink,560);
     t(r.window.split('·').at(-1).trim(),x+w-26,a+168,28,ink,500,{align:'right'});
     t(r.reason.replace('到'+r.usable_until,'到 '+r.usable_until),x+25,a+215,26,gray,450);
   });
  }
  rule(40,bottom+35,1720);
  t('数据来源  ·  北航学院路空教室接口',45,bottom+96,26,gray);
  t('采集时间  '+data.fetched.slice(0,19).replace('T',' ')+'  北京时间',1755,bottom+96,25,gray,450,{align:'right',mono:true});
}

export async function renderCampusBoard(data){
  const model=layout(data);
  async function renderAt(width){
    const scale=width/W, height=Math.ceil(model.H*scale);
    if(height>16000)throw Error('BRIEFING_TOO_LONG');
    return encodePngTiles({width,height,renderTile(start,h){
      const tile=createCanvas(width,h),c=tile.getContext('2d');
      try{
        c.setTransform(scale,0,0,scale,0,-start);
        draw(c,data,model,start/scale,(start+h)/scale);
        return c.getImageData(0,0,width,h).data;
      }finally{tile.width=1;tile.height=1;}
    }});
  }
  const width=W*model.H<=20_000_000?W:1080;
  let buffer=await renderAt(width);
  if(width===W&&buffer.length>1_500_000)buffer=await renderAt(1080);
  return {buffer,mimeType:'image/png'};
}
