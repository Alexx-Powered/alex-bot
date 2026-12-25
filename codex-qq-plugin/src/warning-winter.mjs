import {warningTexture} from './warning-texture.mjs';

// Ice morphology, refracting facets and flow lines, rather than winter scenery.
function crystal(p,x,y,s,turn,opacity){
  const {at,poly,light,shade,paint,glow,c}=p;
  at(x,y,turn,()=>{
    c.scale(s,s);
    glow(0,0,63,63,light,opacity*.24);
    for(let a=0;a<6;a++){
      at(0,0,a*Math.PI/3,()=>{
        poly([-3,0,-.4,-51,3,0],paint(light,.5*opacity));
        poly([0,-11,9,-29,0,-54,-9,-29],paint(light,.21*opacity));
        poly([0,-11,-9,-29,0,-54],paint(shade,.17*opacity));
        poly([0,-54,0,0,9.5,-16.45,0,-23],paint(light,opacity),1.1);
        for(const [d,w] of [[14,14],[20,16],[27,13],[34,8.5],[41,4.8]]){
          for(const j of [-1,1]){
            poly([0,-d,j*w,-d-w*.61,j*w*.62,-d-w*.62,j*2,-d-4],paint(light,.48*opacity));
            poly([0,-d,j*w,-d-w*.61],paint(light,.9*opacity),.92);
          }
        }
      });
    }
  });
}
function frozenRoad(p,f){
  warningTexture(p,f.kind==='highway'?'motorway':f.snow?'avenue':'bend');
}

function rime(p,f){
  const {at,curve,poly,paint,light,shade,glow,rand}=p;
  glow(180,81,126,98,shade,.59);
  glow(184,60,90,31,light,.29,-.72);
  // Repeat the branching angles of crystalline ice at three scales.
  function plume(len,depth,opacity){
    poly([0,0,0,-len],paint(light,opacity),.5+depth*.31);
    if(!depth)return;
    const count=depth===1?3:7;
    for(let i=1;i<=count;i++){
      const t=i/(count+1);
      for(const side of [-1,1]){
        const size=len*(.43-.32*t)*(.77+.37*rand());
        at(0,-t*len,side*(.89+.15*rand()),()=>plume(size,depth-1,opacity*.88));
      }
    }
  }
  for(const [x,y,a,length,depth,opacity] of [
    [163,154,-.97,118,2,.54],
    [220,163,.52,122,2,.64],[139,157,.49,164,3,.97],
    [101,147,-.07,131,2,.42]
  ])at(x,y,a,()=>plume(length,depth,opacity));
  if(f.wires)for(let j=0;j<2;j++)
    curve([4,-21+j*8,120,114+j*8,220,92+j*8,277,49+j*8],paint(light,.33),.95);
}

function needles(p){
  const {glow,light,shade,rand,paint,poly,at}=p;
  glow(184,73,121,72,shade,.49);
  for(const [x,y,a,s] of [[208,156,-.42,.84],[89,159,.54,1.19],[154,175,.78,1.12],[276,118,-.62,1.25]]){
    at(x,y,a,()=>{
      for(let k=0;k<20;k++)for(const sign of [-1,1]){
        const h=-k*5*s,d=(34+rand()*6)*(1-k/24)*s;
        const xx=sign*d,yy=h-d*.89;
        poly([0,h,xx,yy,0,h-5*s],paint(light,.24+rand()*.33));
        poly([0,h,xx,yy],paint(light,.73),.83);
        for(let j=0;j<4;j++){
          const u=xx*.2*(j+1),v=h-d*.89*.2*(j+1);
          poly([u,v,u+1,v-d*.27],paint(light,.58),.58);
        }
      }
      poly([0,4,0,-113*s],paint(light,.84),1.6);
    });
  }
}
function cold(p,f){
  const {at,glow,shade,light,mid,poly,path,particles,ribbon,paint,dot,ellipse,blend}=p;
  glow(192,73,94,85,shade,.54);
  ribbon([5,28,101,121,152,-20,283,102],[2,100,119,105,205,18,282,139],15,.43);
  ribbon([11,117,155,38,116,190,299,67],[0,159,129,58,184,213,285,87],10,.72);
  if(f.snow)particles(186,77,121,89,90,1.28);
  at(176,69,0,()=>{
    const tube='M-8 16 V-38 A8 8 0 0 1 8 -38 V16 A17 17 0 1 1 -8 16Z';
    glow(0,9,39,68,light,.19);
    path(tube,paint(shade,.48),paint(light,.27),5);
    path(tube,blend(-11,0,11,0,paint(light,.22),paint(light,.03),paint(mid,.18)),paint(light,.91),1.8);
    for(let i=0;i<=8;i++){
      const y=-36+i*5.8;poly([-13,y,-13-(i%2===0?9:5),y],paint(light,i%2===0?.77:.43),1.18);
    }
    glow(0,31,30,27,light,.5);
    poly([0,3,0,33],paint(light,.88),5);
    dot(0,31,11.7,blend(-9,42,6,21,paint(mid,.29),paint(light,.75),light));
    ellipse(0,31,11.7,11.7,paint(light,.95),.87);
    path('M-4 7 V-35 Q-4 -41 1 -41',null,paint(light,.55),.88);
  });
  glow(216,65,16,60,mid,.44);
  poly([212,38,212,93],paint(light,.85),2.4);
  poly([200,80,212,93,224,80],paint(light,.85),2.4);
  for(let i=0;i<2;i++)poly([200,88+i*8,212,101+i*8,224,88+i*8],paint(light,.51-i*.21),1.5);
}

export function winterScene(p,f){
  const {glow,light,shade,particles,ribbon}=p;
  switch(f.kind){
    case 'snow':
      glow(183,63,88,89,shade,.39);
      glow(198,118,94,21,light,.42,-.24);
      crystal(p,242,10,.73,.33,.6);crystal(p,115,112,.42,.07,.84);
      crystal(p,186,65,1.05,.22,.97);crystal(p,244,146,.75,-.2,.73);
      particles(175,70,149,88,206,1.77);
      break;
    case 'cold':cold(p,f);break;
    case 'frost':needles(p);break;
    case 'ice':rime(p,f);break;
    default:frozenRoad(p,f);
  }
}
