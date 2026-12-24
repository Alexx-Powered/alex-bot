// The whole scene uses the first review's 668-unit frame. Draw from a fixed
// seed so independent PNG strips meet exactly, even at non-integer DPI.
const inks = {
  morning:        ['#153945','#1b616c','#7cb4b2','#4b8c8d','#2f6c70','#1b4b52'],
  sunny:          ['#153d46','#427987','#ffcf88','#729e98','#427d78','#245660'],
  'partly-cloudy':['#163e52','#3679a0','#a5d5da','#6497a6','#407689','#28546c'],
  overcast:       ['#243e50','#536d7e','#a4bbc1','#698393','#445f78','#2b4a61'],
  'light-rain':   ['#153947','#2b5c6f','#83aec1','#578999','#346378','#204a5f'],
  'heavy-rain':   ['#102c44','#244461','#6489a8','#426886','#2b506d','#183950'],
  thunderstorm:   ['#1c2345','#393f6b','#9287ab','#5d6189','#3b426e','#242d51'],
  snow:           ['#1b3852','#446890','#bbcfe5','#a8c8e0','#5f88aa','#355775'],
  fog:            ['#233f46','#547579','#c9d8c8','#87a3a1','#5b7e83','#395a68'],
  unknown:        ['#1c3e48','#38616e','#84a3ac','#638895','#446b78','#2d515b']
};
const ridges = [
  [[0,.62],[.47,.67],[.59,.58],[.652,.69],[.77,.57],[.85,.65],[1,.48]],
  [[0,.88],[.52,.77],[.7,.68],[.83,.79],[1,.6]],
  [[0,.88],[.5,.94],[.73,.81],[.84,.87],[1,.715]]
];

export function weatherScene(c,x,y,width,height,kind='unknown'){
  const w=668, h=height*w/width;
  const [night,sky,light,...hills]=Object.hasOwn(inks,kind)?inks[kind]:inks.unknown;
  let seed=6824;
  const r=()=>((seed=(seed*1664525+1013904223)>>>0)/4294967296);
  const sweep=(a,b,u,v,...colors)=>{
    const g=c.createLinearGradient(a,b,u,v);
    colors.forEach((color,i)=>g.addColorStop(i/(colors.length-1),color));
    return g;
  };
  const line=(a,b,u,v,color,thickness)=>{
    c.beginPath();c.moveTo(a,b);c.lineTo(u,v);c.strokeStyle=color;c.lineWidth=thickness;c.stroke();
  };
  const disc=(u,v,radius,color)=>{
    c.fillStyle=color;c.beginPath();c.arc(u,v,radius,0,Math.PI*2);c.fill();
  };
  c.save();c.translate(x,y);c.scale(width/w,width/w);
  c.beginPath();c.roundRect(0,0,w,h,29);c.clip();c.lineCap='round';
  c.fillStyle=sweep(w*.28,0,w,h*.33,night,sky,light);c.fillRect(0,0,w,h);
  const bright=['morning','sunny','partly-cloudy','light-rain','fog'].includes(kind);
  const u=w*.805,v=h*.37,rad=43;
  if(bright||kind==='thunderstorm'){
    const glow=c.createRadialGradient(u,v,3,u,v,164);
    glow.addColorStop(0,bright?'#ffe2ad75':'#cab5ff9c');glow.addColorStop(1,'#ffffff00');
    c.fillStyle=glow;c.fillRect(0,0,w,h);
  }
  if(bright)disc(u,v,rad,kind==='fog'?'#fbf8da96':'#f8f4dd');
  if(kind==='morning'||kind==='sunny'){
    c.beginPath();c.arc(u,v,rad+15,0,Math.PI*2);c.strokeStyle='#fff4d44d';c.lineWidth=1.4;c.stroke();
    for(let i=0;i<4;i++){
      const bx=w*(.615+r()*.143),by=h*(.135+r()*.17);
      c.beginPath();c.moveTo(bx-8,by-2);c.quadraticCurveTo(bx,by-2,bx+1,by+3);
      c.quadraticCurveTo(bx+3,by-2,bx+12,by-4);c.strokeStyle='#1b4149';c.lineWidth=1.7;c.stroke();
    }
  }
  if(bright)for(let i=0;i<22;i++){
    const xx=w*(.47+r()*.55),yy=h*(.21+r()*.28);
    line(xx,yy,xx+14+r()*96,yy,'#f6fbf034',1+r()*2);
  }
  const storm=kind==='thunderstorm', heavy=kind==='heavy-rain'||storm;
  function clouds(){
    const places=kind==='partly-cloudy'?[[.7,.46,.5],[.925,.47,.65]]:
      [[.655,.389,.37],[.735,.34,.62],[.83,.44,.82],[.963,.38,.46]];
    if(!bright)places.unshift([.86,.25,1.02],[.65,.31,.66],[.99,.23,.73]);
    places.forEach(([a,b,t],i)=>{
      c.save();c.translate(w*a,h*b);c.scale(t,t);
      c.beginPath();c.moveTo(-96,30);c.bezierCurveTo(-116,19,-94,-12,-71,-9);
      c.bezierCurveTo(-62,-51,-14,-44,-1,-26);c.bezierCurveTo(19,-64,71,-45,73,-9);
      c.bezierCurveTo(100,-9,111,28,91,30);c.closePath();
      c.fillStyle=heavy?sweep(0,-45,0,29,storm?'#9288b3':'#87a6bb',i%2?sky:night)
        :a===.83||kind==='partly-cloudy'?'#d8e8e9':i<3&&!bright?'#91aebf':'#b0cbd4';
      c.fill();c.restore();
    });
  }
  if(['light-rain','heavy-rain','overcast','partly-cloudy','thunderstorm','snow'].includes(kind))clouds();
  if(heavy){
    for(let i=0;i<16;i++){
      const a=w*(.56+.52*r()),b=h*(.40+.19*r());
      line(a,b,a-38,b+100,sweep(a,b,a-38,b+100,'#dff0ff00','#dff0ff2b','#dff0ff00'),5+8*r());
    }
  }
  if(heavy||kind==='light-rain')for(let i=0;i<(heavy?135:72);i++){
    const xx=w*(.59+r()*.41),yy=h*((heavy?.455:.545)+r()*.315),fall=heavy?2.6:1;
    line(xx,yy,xx-(4+r()*2)*fall,yy+(10+r()*8)*fall,heavy?'#cee8fc9e':'#eefaff85',heavy?2:1.3);
  }
  if(storm){
    const bolt=[[.853,.405],[.783,.525],[.814,.51],[.779,.612],[.85,.476],[.824,.49]];
    c.save();c.beginPath();bolt.forEach(([a,b])=>c.lineTo(w*a,h*b));c.closePath();
    c.fillStyle='#fff4b2';c.shadowColor='#fdedac';c.shadowBlur=14;c.fill();c.restore();
  }
  ridges.forEach((points,i)=>{
    c.beginPath();c.moveTo(0,h);
    for(let k=1;k<points.length;k++){
      const a=points[k-1],b=points[k],count=Math.ceil((b[0]-a[0])*w/2.4);
      for(let j=0;j<count;j++){
        const t=j/count,xx=w*(a[0]+t*(b[0]-a[0]));
        const yy=h*(a[1]+t*(b[1]-a[1]))+Math.sin(xx/8+i*7)*2+Math.sin(xx/16)*4+r()*(i+1)*1.8;
        c.lineTo(xx,yy);
      }
    }
    c.lineTo(w+1,h*points.at(-1)[1]);c.lineTo(w+1,h);c.fillStyle=hills[i];c.fill();
    if(kind==='snow'){
      c.strokeStyle=i===2?'#d5eeff':'#eefbff';c.lineJoin='round';c.lineWidth=3+i;c.stroke();
    }
    if(kind==='fog'){
      const horizon=h*(.48+i*.16);
      c.fillStyle=sweep(0,horizon-26,0,horizon+37,'#e2f3ee00','#e2f3ee99','#e2f3ee00');
      c.fillRect(0,horizon-26,w,63);
      for(let j=0;j<13;j++){
        const xx=w*(.45+.5*r()),yy=horizon-14+r()*32;
        line(xx,yy,xx+16+r()*125,yy,'#edf6f148',1+r()*4);
      }
    }
  });
  if(kind==='snow'){
    for(let i=0;i<120;i++){
      const xx=w*(.52+.48*r()),yy=h*(.17+.81*r()),radius=.6+2*r();
      if(i%10===0)for(let a=0;a<3;a++){
        const dx=2*radius*Math.cos(a*Math.PI/3),dy=2*radius*Math.sin(a*Math.PI/3);
        line(xx-dx,yy-dy,xx+dx,yy+dy,'#f5ffffdd',1.6);
      }else disc(xx,yy,radius,'#f1ffffcc');
    }
  }
  c.fillStyle=sweep(0,0,w*.79,0,night,night+'ee',night+'00');c.fillRect(0,0,w,h);
  c.restore();
}
