import {warningTexture} from './warning-texture.mjs';
import {createCanvas} from '@napi-rs/canvas';

function wind(p,sea,high=false,storm=false){
  const {glow,light,shade,mid,curve,ribbon,rand,paint,point}=p;
  glow(218,71,137,75,shade,.42);
  if(!sea){
    const a=[-5,27,160,172,152,-46,284,45];
    const b=[-5,82,106,137,165,10,278,103];
    glow(178,49,113,16,light,.37,-.46);
    glow(210,92,118,37,mid,.42,-.51);
    ribbon(a,b,23,1.07);
    ribbon([28,150,150,74,133,154,278,37],[35,165,170,119,173,183,280,64],17,.87);
    ribbon([15,74,127,-7,155,135,281,12],[20,-4,155,7,188,97,290,3],13,.55);
    for(let i=0;i<54;i++){
      const u=rand(),v=rand()*.86;
      const q=a.map((n,j)=>n*(1-u)+u*b[j]);
      const [x,y]=point(q,v),[xx,yy]=point(q,v+.015+.08*rand());
      p.poly([x,y,xx,yy],paint(light,.22+.45*rand()),.31+rand()*.79);
    }
    return;
  }
  warningTexture(p,storm?'squall':high?'waves':'sea');
}

function distantStorm(p,f){
  const {c,glow,light,paint,poly,blend}=p;
  // The sea occludes the lower end of the distant flash.
  wind(p,true,false,true);
  const horizon=104;

  c.save();
  c.beginPath();c.rect(0,0,256,horizon);c.clip();
  glow(179,43,79,22,light,.32,-1.19);
  glow(165,horizon-3,24,12,light,.43);
  if(f.squall||f.rain)streaks(p,f.squall ? .81 : .31,21,f.squall?48:24,horizon-3);
  if(f.hail)hailStones(p,13);
  const fade=blend(191,1,165,horizon,paint(light,.91),light,paint(light,.65));
  function discharge(points){
    const q=[points[0],points[1]];
    for(let i=2;i<points.length;i+=2){
      const x=points[i-2],y=points[i-1],dx=points[i]-x,dy=points[i+1]-y;
      for(const t of [.19,.32,.61,.8]){
        const jitter=.16*Math.sin(t*43+11*x+7*y);
        q.push(x+dx*t-dy*jitter,y+dy*t+dx*jitter);
      }
      q.push(x+dx,y+dy);
    }
    return q;
  }
  const flash=discharge([204,-3,194,10,196,12,186,18,183,25,171,31,176,33,165,43,167,48,157,57,161,61,157,68,162,71,159,79,164,85,163,90,168,96,167,100]);
  c.scale(1,horizon/100);
  poly(flash,paint(light,.15),6.1);
  poly(flash,paint(light,.29),3.1);
  poly(flash,fade,1.24);
  for(const fork of [
    [183,25,164,22,165,26,152,26,142,37,134,38,121,50],
    [194,10,201,15,200,23,215,29,221,38,220,42,231,49,239,63],
    [167,48,187,54,188,59,197,66,193,68,196,74],
    [157,57,151,57,149,64,135,70,131,81],
    [215,29,222,27,229,36,235,36]
  ])poly(discharge(fork),fade,.57);
  c.restore();
}

function streaks(p,slope,length,amount,until=143){
  const {blend,light,paint,poly,rand}=p;
  for(let i=0;i<amount;i++){
    const x=52+rand()*245,y=rand()*until,d=length*(.25+.9*rand());
    const u=x+d*slope,v=y-d;
    const ink=blend(x,y,u,v,paint(light,.38+rand()*.48),paint(light,0));
    poly([x,y,u,v],ink,.38+rand()**3*1.59);
  }
}

function rain(p,f){
  const {glow,shade,mid,light,ribbon,ellipse,paint,curve,rand,dot}=p;
  const gorge=f.kind==='torrent';
  glow(166,47,117,88,shade,.48);
  glow(195,94,120,45,mid,.65,-.25);
  if(gorge){
    // Stacked level curves bending around a single luminous channel.
    for(const sign of [-1,1]){
      const edge=sign<0?-110:140;
      ribbon([212,31,191,63,142,50,175,85,201,114,96,105,79,169],
             [223+edge,-35,192+edge,36,153+edge,26,180+edge,77,211+edge,132,148+edge,134,89+edge,174],24,.97);
    }
    glow(169,100,70,20,light,.27,-.48);
    curve([212,31,191,63,142,50,175,85,201,114,96,105,79,169],paint(light,.8),2.62);
    streaks(p,.36,25,68,76);
    return;
  }
  glow(172,103,106,25,light,.28);
  if(f.flood){
    ribbon([16,109,97,81,214,134,271,96],[48,161,133,139,228,155,283,124],12,.53);
  }
  for(const [x,y,r] of [[108,81,21],[222,76,18],[137,139,42],[187,109,41],[245,137,35]]){
    for(let n=0;n<4;n++){
      const s=r*(.16+n*.26);
      ellipse(x,y,s,s*.22,paint(light,.88-n*.19),.42+rand()*.9);
    }
    glow(x,y,24,4,light,.37);
    dot(x,y-2,1.37,paint(light,.84));
  }
  streaks(p,.28,42,f.dense?108:69,102);
}

function bolt(p,f){
  const {glow,shade,light,paint,poly,rand}=p;
  if(f.marine)return distantStorm(p,f);
  glow(177,46,128,98,shade,.61);
  glow(176,62,72,20,light,.53,-1.03);
  if(f.squall||f.rain)streaks(p,f.squall ? .74 : .29,31,f.squall?80:44);
  function branch(x,y,len,angle,depth){
    const points=[x,y];
    for(let i=0;i<8;i++){
      const a=angle+1.42*(rand()-.5);
      x+=Math.sin(a)*len/8;y+=Math.cos(a)*len/8;
      points.push(x,y);
      if(depth&&i%3===1)branch(x,y,len*(.23+rand()*.17),angle+(i===4?1:-1)*(.36+rand()*.72),depth-1);
    }
    if(depth>1)poly(points,paint(light,.18),depth*2.2);
    poly(points,paint(light,.42+depth*.19),.36+depth*depth*.22);
  }
  branch(222,-2,165,-.48,3);
  if(f.hail)hailStones(p,13);
}
function hailStones(p,count){
  const {glow,rand,ellipse,light,paint,shade,blend,poly}=p;
  for(let i=0;i<count;i++){
    const x=108+rand()*155,y=rand()*159,r=1.6+rand()**2*5.2;
    poly([x,y,x+10,y-23],blend(x,y,x+10,y-23,paint(light,.38),paint(light,0)),r);
    glow(x,y,2*r,2*r,light,.23);
    ellipse(x,y,r,r,blend(x-r,y-r,x+r,y+r,paint(light,.94),paint(light,.27),paint(shade,.36)));
    ellipse(x,y,r,r,paint(light,.8),.72,0,2.83,5.6);
  }
}
// Small eye, dense asymmetric central cloud and broken trailing rainbands.
// Visual reference: JMA Himawari-8, Wutip, 25 Feb 2019 (NOAA NESDIS).
// This is a fixed illustration, not satellite data for a particular alert.
function cyclone(p){
  const {c,shade,light,rand,glow}=p;
  const canvas=createCanvas(512,288),ctx=canvas.getContext('2d');
  const pixels=ctx.createImageData(512,288);
  const grid=Float32Array.from({length:16384},()=>rand()-.5);
  const fade=x=>x*x*(3-2*x);
  const smooth=x=>fade(Math.min(1,Math.max(0,x)));
  function noise(x,y){
    const i=Math.floor(x),j=Math.floor(y),u=fade(x-i),v=fade(y-j);
    const a=(j&127)*128,b=((j+1)&127)*128,x0=i&127,x1=(i+1)&127;
    return (grid[a+x0]*(1-u)+grid[a+x1]*u)*(1-v)+(grid[b+x0]*(1-u)+grid[b+x1]*u)*v;
  }
  const rgb=parseInt(light.slice(1),16);
  const transform=c.getTransform();
  const scaleY=Math.hypot(transform.c,transform.d)/Math.hypot(transform.a,transform.b);
  glow(186,71,109,108,shade,.57);
  glow(184,75,24,23,shade,.68);
  for(let j=0;j<288;j++)for(let i=0;i<512;i++){
    const x=(i*.5-181)*1.09,y=(j*.5-78)*1.09*scaleY;
    const radius=Math.sqrt(x*x+y*y);
    if(radius>127)continue;
    const angle=Math.atan2(y,x);
    const theta=angle-2.53*Math.log1p(radius/21);
    const u=radius*Math.cos(theta),v=radius*Math.sin(theta);
    const grain=noise(u/8,v/7)*.37+noise(u/3.3,v/2.8)*.43+noise(x*1.1,y*1.1)*.36;
    const warp=noise(u/19,v/15)*.45+noise(x/15,y/17)*.24;
    const a=theta-.54+warp+.23*Math.sin(angle+.7);
    const radius2=radius+grain*9+warp*10;
    const center=1-smooth((radius2-21-7*Math.sin(a*2)-4*Math.cos(a*3)+y*.185)/29);
    const swath=Math.cos(a*2+.6);
    const envelope=.61+.16*swath+.13*Math.sin(a*3+.2)+.114*Math.sin(a*6-.4)+.11*Math.cos(angle+1.72);
    const wisps=.105*Math.sin(a*12+grain)+.089*Math.sin(a*24+warp);
    const bands=smooth((envelope+wisps+grain+warp*.73-.32-radius/466)*1.93);
    const edge=1-smooth((radius2-53+11*Math.sin(angle-.24))/61);
    const eye=smooth((radius+noise(x*.4,y*.4)*.9-3.7)/2.5);
    // Stepped tonal levels preserve the cloud silhouette at reduced sizes.
    const cloud=Math.min(1,center*(.94+grain*.34)+(1-center)*bands*edge*.77);
    const alpha=eye*(cloud*.57+.43*Math.round(cloud*6)/6);
    const k=(j*512+i)*4;
    pixels.data[k]=rgb>>16;pixels.data[k+1]=(rgb>>8)&255;pixels.data[k+2]=rgb&255;
    pixels.data[k+3]=alpha*255;
  }
  ctx.putImageData(pixels,0,0);
  c.drawImage(canvas,0,0,256,144);
  canvas.width=1;canvas.height=1;
}
export function stormScene(p,f){
  switch(f.kind){
    case 'coast':case 'waves':case 'wind':wind(p,f.kind!=='wind',f.kind==='waves');break;
    case 'typhoon':cyclone(p);break;
    case 'thunder':case 'squall':bolt(p,f);break;
    case 'hail':
      p.glow(219,62,98,110,p.shade,.42);
      streaks(p,.43,31,62);hailStones(p,34);break;
    default:rain(p,f);
  }
}
