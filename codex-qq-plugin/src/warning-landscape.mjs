import {Path2D} from '@napi-rs/canvas';

// All fields share a 256 × 144 drawing space. The enclosing band supplies the
// soft edge behind the label, so a field can extend beyond any side of the crop.
export function landscape(c,[shade,mid,light]){
  let seed=192981;
  const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const tau=Math.PI*2;
  function paint(ink,alpha=1){
    return ink+Math.round(Math.min(1,Math.max(0,alpha))*255).toString(16).padStart(2,'0');
  }
  function blend(x,y,u,v,...stops){
    const g=c.createLinearGradient(x,y,u,v);
    stops.forEach((s,i)=>g.addColorStop(i/(stops.length-1),s));
    return g;
  }
  function at(x,y,turn,draw){
    c.save();c.translate(x,y);c.rotate(turn);draw();c.restore();
  }
  function glow(x,y,rx,ry,ink,opacity,turn=0){
    at(x,y,turn,()=>{
      c.scale(rx,ry);
      const g=c.createRadialGradient(0,0,0,0,0,1);
      g.addColorStop(0,paint(ink,opacity));
      g.addColorStop(.48,paint(ink,opacity*.51));
      g.addColorStop(1,paint(ink,0));
      c.fillStyle=g;c.fillRect(-1,-1,2,2);
    });
  }
  function ellipse(x,y,rx,ry,ink,width=0,turn=0,start=0,end=tau){
    c.beginPath();c.ellipse(x,y,rx,ry,turn,start,end);
    if(width){c.strokeStyle=ink;c.lineWidth=width;c.stroke();}
    else{c.fillStyle=ink;c.fill();}
  }
  function dot(x,y,r,ink){ellipse(x,y,r,r,ink);}
  function path(d,fill,stroke,width=1){
    const shape=new Path2D(d);
    if(fill){c.fillStyle=fill;c.fill(shape);}
    if(stroke){c.strokeStyle=stroke;c.lineWidth=width;c.stroke(shape);}
  }
  function poly(points,ink,width=0){
    c.beginPath();c.moveTo(points[0],points[1]);
    for(let i=2;i<points.length;i+=2)c.lineTo(points[i],points[i+1]);
    if(width){c.strokeStyle=ink;c.lineWidth=width;c.stroke();}
    else{c.closePath();c.fillStyle=ink;c.fill();}
  }
  function curve(a,ink,width){
    c.beginPath();c.moveTo(a[0],a[1]);
    for(let i=2;i<a.length;i+=6)c.bezierCurveTo(a[i],a[i+1],a[i+2],a[i+3],a[i+4],a[i+5]);
    c.strokeStyle=ink;c.lineWidth=width;c.stroke();
  }
  function point(a,t){
    const s=1-t;
    const f=i=>s*s*s*a[i]+3*s*s*t*a[i+2]+3*s*t*t*a[i+4]+t*t*t*a[i+6];
    return [f(0),f(1)];
  }
  function ribbon(a,b,count,strength=1,ink=light){
    for(let j=0;j<=count;j++){
      const t=j/count;
      const path=a.map((v,i)=>v+(b[i]-v)*t);
      const a1=(.09+.38*(1-t)**2+.14*Math.sin(t*2*Math.PI)**2)*strength;
      curve(path,paint(ink,a1),j===0?1.35:.5+.44*(1-t));
    }
  }
  function particles(x,y,rx,ry,num,r,ink=light){
    for(let j=0;j<num;j++){
      const t=rand()*tau,s=Math.sqrt(rand());
      const k=r*(.12+.88*rand()**3);
      dot(x+rx*s*Math.cos(t),y+ry*s*Math.sin(t),k,paint(ink,.18+rand()*.65));
    }
  }
  return {c,shade,mid,light,rand,tau,paint,blend,at,glow,ellipse,dot,path,poly,curve,point,ribbon,particles};
}
