import {warningTexture} from './warning-texture.mjs';

// Low-visibility fields use soft strata. Drought and terrain rely on contours.
function atmosphere(p,kind){
  const {glow,shade,light,mid,ribbon,rand,particles,paint,curve}=p;
  const dust=kind==='dust',fine=kind==='haze';
  if(kind==='fog')glow(221,72,177,99,light,.39);
  else glow(218,53,119,111,shade,.36);
  glow(158,82,113,57,light,.36);
  if(fine){
    glow(207,50,55,53,mid,.8);
    glow(207,50,32,32,light,.88);
    for(let i=0;i<11;i++)particles(182+rand()*42,38+i*8,95,21,45,1.1);
  }
  if(dust){
    ribbon([35,96,151,179,147,-18,285,56],[53,178,161,125,169,22,298,88],15,.84);
    ribbon([60,112,136,97,199,161,302,31],[108,127,176,136,228,202,286,38],14,.62,shade);
    glow(204,64,91,23,light,.33,-.48);
    for(let i=0;i<7;i++)particles(125+i*20,93-i*7,32,42,63,1.42);
  }else{
    for(let i=0;i<8;i++){
      const y=23+i*15;
      const a=(i%2===0?1:-1)*(fine?11:26);
      const path=[-40,y+18,94,y+a,194,y-a,304,y];
      const ink=fine&&i%3===0?shade:light;
      for(let j=0;j<12;j++)curve(path,paint(ink,j===11 ? .14 : fine ? .04 : .021),1+1.6*(11-j));
      glow(122+rand()*145,y,110,7+rand()*14,light,fine ? .23 : .19);
    }
  }
}

function thermal(p){
  const {glow,shade,mid,light,paint,ribbon}=p;
  glow(227,42,113,102,light,.51);
  glow(132,136,120,57,shade,.65);
  // Isoflux curves lift and bend as they cross the hot centre.
  glow(206,44,55,57,light,.6);
  for(let i=0;i<15;i++){
    const r=18+5.2*i;
    p.ellipse(206,44,r,r,paint(light,.49-i*.023),.64);
  }
  ribbon([8,47,125,183,186,37,291,82],[5,125,119,231,183,98,295,119],19,1.1);
  ribbon([60,168,137,99,188,191,292,53],[31,192,169,117,184,242,292,77],19,.92,mid);
}

// Decorative relief only. Build a continuous synthetic ridge/valley field, then
// trace equal elevations, so spacing and branches follow terrain rather than a centre.
function terrain(p){
  const {c,light,shade,rand,paint,glow}=p;
  glow(194,68,98,62,shade,.44,-.9);
  glow(156,38,104,22,light,.27,-.72);
  const noise=Float64Array.from({length:64*64},()=>rand()-.5);
  function value(x,y){
    const i=Math.floor(x),j=Math.floor(y);
    const f=t=>t*t*(3-2*t);
    const u=f(x-i),v=f(y-j);
    const row=k=>noise[(k&63)*64+(i&63)]*(1-u)+noise[(k&63)*64+((i+1)&63)]*u;
    return row(j)*(1-v)+row(j+1)*v;
  }
  function elevation(x,y){
    const u=x+value(x/42,y/40)*25+value(x/19,y/18)*7;
    const v=y+value(x/32+12,y/49)*19+value(x/17+3,y/13)*4.2;
    const bump=(a,b,w,h)=>Math.exp(-(((u-a)/w)**2+((v-b)/h)**2));
    const river=u-173-.4*(v-70)-14*Math.sin(v/23);
    const valley=Math.sqrt(river*river+25)-5;
    return 69*bump(130,87,40,54)+49*bump(148,17,42,29)+64*bump(235,42,39,32)
      +43*bump(242,133,29,32)-38*Math.exp(-valley/19)-.09*y
      +18*value(u/40,v/23)+6*value(x/13,y/11)+1.35*value(x/5,y/5);
  }
  const step=1.75,cols=Math.ceil(256/step)+1,rows=Math.ceil(144/step)+1;
  const field=Array.from({length:rows},(_,j)=>Float64Array.from({length:cols},(_,i)=>elevation(i*step,j*step)));
  const lines=new Map();
  for(let j=0;j<rows-1;j++)for(let i=0;i<cols-1;i++){
    const x=i*step,y=j*step;
    const z=[field[j][i],field[j][i+1],field[j+1][i+1],field[j+1][i]];
    const zmin=Math.min(...z),zmax=Math.max(...z);
    const xx=[x,x+step,x+step,x],yy=[y,y,y+step,y+step];
    for(let n=Math.ceil(zmin/5);n*5<zmax;n++){
      const level=n*5,hit=[];
      for(let k=0;k<4;k++){
        const l=(k+1)%4;
        if((z[k]>level)===(z[l]>level))continue;
        const t=(level-z[k])/(z[l]-z[k]);
        hit.push([xx[k]+t*(xx[l]-xx[k]),yy[k]+t*(yy[l]-yy[k])]);
      }
      if(hit.length===4&&((z[0]>level)!==(z[0]+z[1]+z[2]+z[3]>4*level)))hit.unshift(hit.pop());
      if(!lines.has(n))lines.set(n,[]);
      const line=lines.get(n);
      for(let k=0;k<hit.length;k+=2)line.push(hit[k],hit[k+1]);
    }
  }
  for(const [n,list] of lines){
    c.beginPath();
    for(let k=0;k<list.length;k+=2){c.moveTo(...list[k]);c.lineTo(...list[k+1]);}
    const major=n%4===0;
    c.lineWidth=major?1.25:.64;c.strokeStyle=paint(light,major ? .85 : .52);c.stroke();
  }
}

function ground(p,kind){
  if(kind==='slope')return terrain(p);
  const {glow,light,shade,rand,paint,poly,tau}=p;
  glow(163,114,88,76,shade,.35);
  if(kind==='drought'){
    // Voronoi cracks around offset seeds. Clip each cell to the nearer half-plane.
    const seeds=[];
    for(let x=26;x<295;x+=33)for(let y=-44;y<211;y+=32)seeds.push([x+rand()*24,y+rand()*22]);
    for(const [x,y] of seeds){
      let cell=[[0,-5],[280,-5],[280,160],[0,160]];
      for(const [u,v] of seeds){
        const dx=u-x,dy=v-y,dist=dx*dx+dy*dy;
        if(dist===0||dist>8800)continue;
        const next=[];
        for(let i=0;i<cell.length;i++){
          const [ax,ay]=cell[i],[bx,by]=cell[(i+1)%cell.length];
          const a=(ax-x)*dx+(ay-y)*dy-dist/2,b=(bx-x)*dx+(by-y)*dy-dist/2;
          if(a<=0)next.push([ax,ay]);
          if((a>0)!==(b>0))next.push([ax+(bx-ax)*a/(a-b),ay+(by-ay)*a/(a-b)]);
        }
        cell=next;
      }
      if(cell.length<3)continue;
      const vertices=cell.flatMap(([u,v])=>[x+.94*(u-x),y+.94*(v-y)]);
      poly(vertices,p.blend(x-8,y-18,x+4,y+18,paint(light,.22+rand()*.23),paint(shade,.23+rand()*.22)));
      poly([...vertices,vertices[0],vertices[1]],paint(light,.33),.65);
    }
    return;
  }
  for(let i=0;i<37;i++){
    const q=[];
    for(let j=0;j<=110;j++){
      const t=tau*j/110;
      const r=6+i*4;
      const x=r*(1+.14*Math.sin(4*t+i*.08)+.11*Math.cos(3*t))*Math.cos(t);
      const y=r*(1+.13*Math.cos(6*t))*.61*Math.sin(t);
      q.push(214+.81*x+.63*y,50-.59*x+.81*y);
    }
    poly(q,paint(light,i%4===0 ? .72 : .39),i%4===0?1.17:.56);
  }

}

function notice(p,f){
  const {light,shade,glow,ellipse,poly,paint,ribbon,at,tau}=p;
  const done=f.kind==='cleared';
  glow(183,67,77,69,light,.30);
  glow(186,70,47,47,shade,.56);
  ribbon([4,123,129,53,153,180,300,24],[12,172,86,97,197,231,284,48],12,.58);
  at(184,66,0,()=>{
    for(let i=0;i<7;i++){
      const r=30+i*4;
      ellipse(0,0,r,r,paint(light,i===0 ? .85 : .38-i*.042),i===0?1.68:.75,0,-2.46+i*.33,3.39-i*.05);
    }
    if(done){
      poly([-15,-1,-4,10,20,-15],paint(light,.95),3.35);
    }else if(f.clock){
      for(let i=0;i<12;i++){
        const a=tau*i/12;
        p.dot(24*Math.cos(a),24*Math.sin(a),i%3===0?1.35:.67,paint(light,.8));
      }
      const minute=Number(f.clock.minute);
      function hand(angle,length,width){
        poly([0,0,Math.sin(angle*tau)*length,-Math.cos(angle*tau)*length],light,width);
      }
      hand((Number(f.clock.hour)%12+minute/60)/12,14,2.75);
      hand(minute/60,20,1.8);
      p.dot(0,0,2.45,light);
    }else{
      poly([-10,-14,10,-14,-10,14,10,14,-10,-14],paint(light,.93),1.95);
    }
  });
}

export function visibilityScene(p,f){
  switch(f.kind){
    case 'fog':case 'haze':case 'dust':atmosphere(p,f.kind);break;
    case 'heat':thermal(p);break;
    case 'forest':warningTexture(p,'bare-wood');break;
    case 'pending':case 'cleared':notice(p,f);break;
    default:ground(p,f.kind);
  }
}
