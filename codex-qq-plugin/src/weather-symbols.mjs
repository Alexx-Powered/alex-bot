// One vector drawing per existing condition class. Units are relative to a 100 px square.
import {Path2D} from '@napi-rs/canvas';
import {conditionKeys} from './weather-conditions.mjs';
export {conditionKeys};

export function drawCondition(c,kind,x,y,size){
  if(!conditionKeys.includes(kind))return;
  c.save();c.translate(x,y);c.scale(size/100,size/100);c.lineCap='round';c.lineJoin='round';
  const gradient=(a,b,y0,y1)=>{
    const g=c.createLinearGradient(0,y0,0,y1);
    g.addColorStop(0,a);g.addColorStop(1,b);return g;
  };
  function line(x,y,u,v,col,w=3){
    c.beginPath();c.moveTo(x,y);c.lineTo(u,v);c.strokeStyle=col;c.lineWidth=w;c.stroke();
  }
  function sun(x,y,r){
    c.save();c.translate(x,y);c.scale(r/24,r/24);
    for(let i=0;i<12;i++){line(0,-32,0,i%3?-38:-42,'#ffce72',4.4);c.rotate(Math.PI/6);}
    c.beginPath();c.arc(0,0,25,0,Math.PI*2);
    c.fillStyle=gradient('#fff1a9','#ff9a45',-21,25);c.fill();
    c.beginPath();c.arc(0,0,20,3.65,4.74);c.strokeStyle='#fff6ca';c.lineWidth=2;c.stroke();
    c.restore();
  }
  function cloud(x,y,s,back=false){
    c.save();c.translate(x,y);c.scale(s,s);
    const form=new Path2D('M19 50 C-3 50 -3 18 18 18 C23 -5 58 -7 64 17 C88 13 93 50 70 50 Z');
    c.fillStyle=back?gradient('#a4cbda','#59879d',4,50):
      gradient('#fffef7',kind.endsWith('thunderstorm')?'#83a4c1':'#b4dae9',6,53);
    c.fill(form);
    if(!back){
      c.beginPath();c.moveTo(22,20);c.bezierCurveTo(28,2,51,2,58,16);
      c.strokeStyle='#ffffffcc';c.lineWidth=2.5;c.stroke();
      c.fillStyle='#ffffff26';c.fill(new Path2D('M4 36 Q24 20 44 31 T84 27 Q89 48 69 50 H20 Q5 50 4 36'));
    }
    c.restore();
  }
  if(kind==='sunny')sun(50,50,23);
  else if(kind==='mostly-sunny'){sun(43,42,21);cloud(40,57,.62);}
  else if(kind==='partly-cloudy'){sun(65,36,18);cloud(4,37,.92);}
  else if(kind==='overcast'){cloud(28,14,.8,true);cloud(3,32,1);}
  else if(kind==='fog'){
    sun(61,32,14);cloud(12,25,.79);
    for(const [u,v,h] of [[9,53,69],[63,83,69],[21,91,78],[12,43,87],[52,72,87]])line(u,h,v,h,'#dbedef',4.4);
  }else{
    if(kind.endsWith('showers'))sun(70,28,14);
    else cloud(18,6,.85,true);
    cloud(5,12,1.02);
    const flake=(x,y,r)=>{
      c.save();c.translate(x,y);
      for(let i=0;i<3;i++){line(-r,0,r,0,'#cbf3ff',2.8);c.rotate(Math.PI/3);}
      c.restore();
    };
    if(kind.includes('snow')){
      if(kind==='light-snow')flake(50,79,11);
      else for(const [x,y] of [[25,76],[50,85],[75,73]])flake(x,y,8);
      if(kind==='heavy-snow'){flake(32,91,6);flake(65,91,6);flake(46,68,5);}
    }else if(kind.endsWith('thunderstorm')){
      const bolt=x=>{
        c.save();c.translate(x,0);
        c.fillStyle=gradient('#ffe87b','#ff9b3d',48,94);
        c.fill(new Path2D('M48 47 H67 L53 66 H65 L33 96 L44 73 H33 Z'));
        c.restore();
      };
      if(kind==='severe-thunderstorm'){bolt(-17);bolt(17);}
      else{bolt(0);line(24,72,19,81,'#7fcef9',4);line(76,69,69,81,'#7fcef9',4);}
    }else if(kind==='freezing-rain'){
      for(const x of [26,46,66]){
        c.fillStyle=gradient('#d8f8ff','#74c6f4',55,90);
        c.beginPath();c.moveTo(x-6,53);c.lineTo(x+6,53);c.lineTo(x,x===46?94:79);c.fill();
      }
    }else if(kind==='drizzle'){
      for(let i=0;i<7;i++){const x=22+9*i,y=i%2?84:72;line(x,y,x-1,y+2,'#97e1f9',4);}
    }else{
      const heavy=kind.startsWith('heavy-'),moderate=kind==='moderate-rain';
      const rain=heavy?[[22,70,11],[39,69,21],[57,71,10],[74,69,17],[88,68,9]]:
        moderate?[[24,71,17],[44,69,13],[62,75,16],[80,70,17]]:[[29,71,10],[51,74,12],[73,70,10]];
      for(const [x,y,h] of rain)line(x,y,x-h*.42,y+h,heavy?'#5fbdf7':'#97e1f9',heavy?5.4:4.7);
      if(heavy){line(17,88,16,91,'#70ceff',4);line(50,88,49,91,'#70ceff',4);}
    }
  }
  c.restore();
}
