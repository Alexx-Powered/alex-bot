// The whole scene uses the first review's 668-unit frame. Draw from a fixed
// seed so independent PNG strips meet exactly, even at non-integer DPI.
const inks = {
  morning:        ['#153945','#1b616c','#7cb4b2','#4b8c8d','#2f6c70','#1b4b52'],
  sunny:          ['#153d46','#427987','#ffcf88','#729e98','#427d78','#245660'],
  'mostly-sunny': ['#153f50','#3985a2','#f4d59b','#76a9a5','#458184','#20576b'],
  'partly-cloudy':['#163e52','#3679a0','#a5d5da','#6497a6','#407689','#28546c'],
  overcast:       ['#243e50','#536d7e','#a4bbc1','#698393','#445f78','#2b4a61'],
  drizzle:        ['#153947','#2b5c6f','#83aec1','#578999','#346378','#204a5f'],
  'light-rain':   ['#173e4c','#416879','#88b1bc','#5990a1','#3a6b80','#214c5d'],
  'moderate-rain':['#17344d','#375874','#7299ad','#477990','#305c79','#1b415a'],
  showers:        ['#133c50','#4084a4','#b3d5cc','#65a29e','#377585','#215063'],
  'heavy-showers':['#182f48','#305172','#e8c689','#507f8b','#305e71','#193f56'],
  'freezing-rain':['#19394a','#326785','#a7ced9','#6d9cb1','#406c88','#244965'],
  'heavy-rain':   ['#102c44','#244461','#6489a8','#426886','#2b506d','#183950'],
  thunderstorm:   ['#1c2345','#393f6b','#9287ab','#5d6189','#3b426e','#242d51'],
  'severe-thunderstorm':['#171e39','#272b58','#796297','#4c4778','#2e325e','#191e43'],
  'light-snow':   ['#20445b','#4b7a94','#d6e6e8','#91b2c3','#628aa4','#395c77'],
  'snow-showers': ['#183854','#537ba1','#c7d9f3','#96b5ce','#628cae','#365679'],
  'heavy-snow':   ['#273f58','#577494','#a9bed1','#abc4d7','#82a4c0','#56779a'],
  snow:           ['#1b3852','#446890','#bbcfe5','#a8c8e0','#5f88aa','#355775'],
  fog:            ['#233f46','#547579','#c9d8c8','#87a3a1','#5b7e83','#395a68'],
  unknown:        ['#1c3e48','#38616e','#84a3ac','#638895','#446b78','#2d515b']
};
const ridges = [
  [[0,.62],[.47,.67],[.59,.58],[.652,.69],[.77,.57],[.85,.65],[1,.48]],
  [[0,.88],[.52,.77],[.7,.68],[.83,.79],[1,.6]],
  [[0,.88],[.5,.94],[.73,.81],[.84,.87],[1,.715]]
];

export function weatherScene(c,x,y,width,height,kind='unknown',hazeLevel=0){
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
  const storm=kind==='thunderstorm'||kind==='severe-thunderstorm';
  const severe=kind==='severe-thunderstorm';
  const shower=kind==='showers'||kind==='heavy-showers'||kind==='snow-showers';
  const heavy=kind==='heavy-rain'||kind==='heavy-showers'||storm;
  const snow=['light-snow','snow','heavy-snow','snow-showers'].includes(kind);
  const bright=['morning','sunny','mostly-sunny','partly-cloudy','drizzle','fog'].includes(kind)||shower;
  const u=w*(shower ? .909:.805),v=h*(shower ? .29:.37),rad=shower?32:43;
  const haze=Number.isInteger(hazeLevel)&&hazeLevel>=1&&hazeLevel<=3 ? hazeLevel : 0;
  if(bright||storm){
    const glow=c.createRadialGradient(u,v,3,u,v,164);
    glow.addColorStop(0,bright?'#ffe2ad75':'#cab5ff9c');glow.addColorStop(1,'#ffffff00');
    c.fillStyle=glow;c.fillRect(0,0,w,h);
  }
  if(bright){
    disc(u,v,rad,kind==='fog'?'#fbf8da96':'#f8f4dd');
    // Tint the solar disc behind the clouds, not over their silhouette.
    if(haze)disc(u,v,rad,'#ffb96d'+['00','34','7c','91'][haze]);
  }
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
  function cloud(a,b,t,top,bottom=top,stretch=1){
    c.save();c.translate(w*a,h*b);c.scale(t*stretch,t);
    c.beginPath();c.moveTo(-96,30);c.bezierCurveTo(-116,19,-94,-12,-71,-9);
    c.bezierCurveTo(-62,-51,-14,-44,-1,-26);c.bezierCurveTo(19,-64,71,-45,73,-9);
    c.bezierCurveTo(100,-9,111,28,91,30);c.closePath();
    c.fillStyle=top===bottom?top:sweep(0,-45,0,29,top,bottom);
    c.fill();c.restore();
  }
  if(kind==='mostly-sunny'){
    cloud(.905,.483,.415,'#fff8df','#ecf2ec',1.44);
    cloud(.682,.316,.255,'#fcf8e7','#d2e6ea',1.37);
  }else if(kind==='partly-cloudy'){
    cloud(.685,.404,.475,'#c4dfe7');
    cloud(.882,.451,.778,'#fffbed','#d1e6e7');
    cloud(.995,.409,.47,'#f7f8e8','#bfdae1');
  }else if(kind==='drizzle'){
    cloud(.655,.389,.37,'#b0cbd4');cloud(.735,.34,.62,'#b0cbd4');
    cloud(.83,.44,.82,'#d8e8e9');cloud(.963,.38,.46,'#b0cbd4');
  }else if(shower){
    // A local curtain with a backlit opening, in contrast to widespread rain.
    c.fillStyle=sweep(w*.88,h*.29,w*.99,h*.58,'#fff3b300','#fff3c266','#fff3b300');
    c.beginPath();c.moveTo(w*.87,h*.21);c.lineTo(w*.98,h*.28);
    c.lineTo(w*.824,h*.805);c.lineTo(w*.72,h*.74);c.fill();
    cloud(.647,.25,1.17,heavy?'#6e869d':'#a2bdca',sky);
    cloud(.773,.247,.825,heavy?'#ffdec2':'#fff7de',heavy?'#48637d':'#a8cbd9');
    cloud(.666,.373,1.0,heavy?'#617c97':'#a6c6d6',heavy?'#192f4a':'#5c849e');
    cloud(.765,.413,.51,heavy?'#7f97aa':'#d0e5ee',heavy?'#3c556e':'#91b4c6');
    cloud(.994,.446,.45,'#fffae1','#dde5db',1.45);
  }else if(heavy||kind==='moderate-rain'||kind==='freezing-rain'||snow||kind==='overcast'||kind==='light-rain'){
    const banks=[[.86,.25,1.02],[.65,.31,.66],[.99,.23,.73],[.655,.389,.37],[.735,.34,.62],[.83,.44,.82],[.963,.38,.46]];
    const cold=snow||kind==='freezing-rain';
    banks.forEach(([a,b,t],i)=>{
      const lifted=heavy||kind==='moderate-rain'||kind==='heavy-snow';
      const y=b-(lifted ? .098:kind==='light-rain' ? .044:0);
      if(heavy)cloud(a,y,t,storm?(severe?'#746eaa':'#9288b3'):'#87a6bb',i%2?sky:night);
      else if(kind==='moderate-rain')cloud(a,y,t,i<3?'#7594ac':'#acc4d1',i<3?night:'#526e88');
      else if(kind==='light-rain')cloud(a,y,t,i<3?'#98b4c0':'#d3e2e6',i<3?'#678a9c':'#90adb9');
      else if(cold)cloud(a,y,t,i<3?'#9fb8ce':'#edf7ff',i<3?'#7c9bb6':'#aecadf');
      else cloud(a,y,t,a===.83?'#d8e8e9':i<3?'#91aebf':'#b0cbd4');
    });
  }
  function veil(x1,y1,x2,y2,color,alpha){
    c.save();c.globalAlpha=alpha;c.fillStyle=sweep(x1,y1,x2,y2,color+'00',color,color+'00');
    c.fillRect(0,0,w,h);c.restore();
  }
  function curtain(){
    for(let i=0;i<(shower?17:24);i++){
      const a=w*(.57+(shower ? .258:.49)*r()),b=h*(.317+.14*r());
      line(a,b,a-38,b+114,sweep(a,b,a-38,b+114,'#dff0ff00','#dff0ff30','#dff0ff00'),6+8*r());
    }
  }
  const rainStyles={
    // count, first y, length, slant, width, colour
    drizzle:[85,.532,9,.32,1.45,'#eefaff94'],
    'light-rain':[58,.487,15,.28,1.8,'#def5ffbc'],
    'moderate-rain':[86,.435,22,.42,2.0,'#c8e9ffc9'],
    'heavy-rain':[138,.405,41,.54,2.15,'#c6eaffcc'],
    showers:[58,.466,22,.29,1.95,'#e3faffd4'],
    'heavy-showers':[95,.449,39,.47,2.35,'#dcf5ffda'],
    'freezing-rain':[67,.482,17,.25,1.7,'#f0ffffcb'],
    thunderstorm:[91,.403,30,.42,1.8,'#cee8fc8a'],
    'severe-thunderstorm':[130,.376,36,.62,2,'#d3dcffa6']
  };
  function rain(count,top,length,slope,pen,color){
    for(let i=0;i<count;i++){
      const a=w*(.569+r()*(shower ? .264:.477)), b=h*(top+r()*.32);
      const d=length*(.58+r()*.59);
      line(a,b,a-d*slope,b+d,color,pen);
    }
  }
  const drops=rainStyles[kind];
  if(heavy||shower)curtain();
  if(drops)rain(...drops);
  function lightning(x,y,scale,flip,branched){
    c.save();c.translate(w*x,h*y);c.scale(flip*scale,scale);
    c.shadowColor=branched?'#d1bfff':'#ffe786';c.shadowBlur=13;
    c.beginPath();c.moveTo(2,0);c.lineTo(-43,48);c.lineTo(-22,43);
    c.lineTo(-47,94);c.lineTo(8,31);c.lineTo(-15,35);c.lineTo(16,0);
    c.closePath();c.fillStyle=branched?'#fffbe8':'#fff2a5';c.fill();
    if(branched){
      for(const path of [[[0,12],[21,37],[38,31],[57,63],[74,72]],[[-24,33],[-49,48],[-58,44],[-86,69]]]){
        c.beginPath();path.forEach(([px,py])=>c.lineTo(px,py));c.strokeStyle='#fff1ff';c.lineWidth=2.1;c.stroke();
      }
    }
    c.restore();
  }
  if(storm){
    if(severe){
      const flash=c.createRadialGradient(w*.78,h*.43,3,w*.78,h*.43,102);
      flash.addColorStop(0,'#c3b6ff80');flash.addColorStop(1,'#a388ff00');
      c.fillStyle=flash;c.fillRect(0,0,w,h);
      lightning(.69,.331,.73,1,true);lightning(.817,.24,1.19,-1,true);
    }else lightning(.85,.326,.865,1,false);
  }

  // Haze is composited by depth. The sky and far ridge lose more contrast
  // than the foreground. No part of the label or the measurements is tinted.
  function hazePass(depth){
    if(!haze)return;
    c.save();
    c.globalAlpha=[0,.245,.54,.87][haze]*[1,.93,.60,.19][depth];
    c.fillStyle=sweep(0,0,0,h*.81,'#887e76','#c4ae92','#dcbd90');
    c.fillRect(0,0,w,h);
    c.restore();
  }
  hazePass(0);
  if(haze)veil(0,h*.211,0,h*.946,'#edd1aa',.068*haze);
  const ice=kind==='freezing-rain';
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
    if(snow||ice){
      c.strokeStyle=ice?'#9ae3ee':i===2?'#d5eeff':'#eefbff';c.lineJoin='round';
      c.lineWidth=(kind==='heavy-snow'?8:kind==='light-snow'||ice?1.3:3)+i;c.stroke();
    }
    if(kind==='fog'){
      const horizon=h*(.465+i*.16);
      veil(0,horizon-54,0,horizon+52,'#e2f3ee',.77);
      for(let j=0;j<13;j++){
        const xx=w*(.45+.5*r()),yy=horizon-14+r()*32;
        line(xx,yy,xx+16+r()*125,yy,'#edf6f15e',1+r()*4);
      }
    }
    hazePass(i+1);
  });
  if(drops&&kind!=='drizzle'){
    c.save();c.globalAlpha=.67;
    rain(Math.floor(drops[0]*.55),.546,drops[2]*.91,...drops.slice(3));
    c.restore();
  }
  if(snow){
    const heavySnow=kind==='heavy-snow';
    const count=heavySnow?315:kind==='light-snow'?54:shower?114:137;
    if(heavySnow)veil(0,h*.18,0,h*.96,'#eaf6ff',.34);
    for(let i=0;i<count;i++){
      const xx=w*((shower ? .586:.531)+r()*(shower ? .275:.47)),yy=h*((shower ? .394:.125)+r()*(shower ? .46:.78));
      const radius=(.76+2.05*r())*(heavySnow?1.36:kind==='light-snow' ? .93:1);
      if(i%10===0){
        const size=radius*2.32;
        for(let a=0;a<3;a++){
          const dx=size*Math.cos(a*Math.PI/3),dy=size*Math.sin(a*Math.PI/3);
          line(xx-dx,yy-dy,xx+dx,yy+dy,'#f6ffffec',heavySnow?2.25:1.82);
        }
      }else if(heavySnow&&i%3===0)line(xx,yy,xx-6,yy+5,'#f8ffffa6',radius*.87);
      else disc(xx,yy,radius,'#f1ffffe6');
    }
  }
  if(ice){
    // A glazed winter branch hangs over the same ridge as in the rain scene.
    c.save();c.translate(w,h*.183);
    const branch=[[3,-13],[-37,-4],[-73,-1],[-104,11],[-145,14],[-184,9]];
    const twigs=[[[-42,-2],[-71,-19],[-95,-24]],[[-76,1],[-103,-11],[-126,-11]],[[-136,13],[-160,-3],[-188,-8]]];
    for(const nodes of [branch,...twigs]){
      for(let j=1;j<nodes.length;j++){
        const [x1,y1]=nodes[j-1],[x2,y2]=nodes[j];
        const k=(nodes===branch?11:5)*(1-j/(nodes.length+1));
        line(x1,y1,x2,y2,'#26475e',k);
        line(x1,y1-k*.42,x2,y2-k*.42,'#dafbff',k*.52);
      }
    }
    for(const [a,b,len] of [[-14,-7,51],[-27,-5,27],[-44,-2,70],[-58,-1,42],[-69,-1,27],[-82,3,57],[-100,9,26],[-119,12,42],[-132,13,22],[-149,13,31],[-170,11,13]]){
      const d=2+len*.048;
      c.beginPath();c.moveTo(a-d,b);c.lineTo(a+d,b);
      c.quadraticCurveTo(a+2,b+len*.513,a,b+len);c.closePath();
      c.fillStyle=sweep(a-d,0,a+d,0,'#66b8da','#eeffff','#8cd5ef');c.fill();
      line(a-d*.48,b+2,a,b+len*.76,'#ffffffce',1.5);
      if(len>40)disc(a,b+len+4,1.92,'#ecfbff');
    }
    c.restore();
  }
  c.fillStyle=sweep(0,0,w*.79,0,night,night+'ee',night+'00');c.fillRect(0,0,w,h);
  c.restore();
}
