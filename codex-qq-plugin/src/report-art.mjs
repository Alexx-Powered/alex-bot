// Use the crest itself as the lower edge of the sun, matching python/sky_mark.py.
export function sunrise(c, x, y, size, water = '#007566', sun = '#ec9a44') {
  c.save();
  c.translate(x, y);
  c.scale(size / 32, size / 32);
  const wave = offset => {
    c.beginPath();
    c.moveTo(1, 18 + offset);
    c.bezierCurveTo(11, 13 + offset, 19, 24 + offset, 31, 17 + offset);
  };
  c.save();
  wave(0);
  c.lineTo(31, 0);
  c.lineTo(1, 0);
  c.closePath();
  c.clip();
  c.beginPath();
  c.arc(16, 15, 10.5, 0, 2 * Math.PI);
  c.fillStyle = sun;
  c.fill();
  c.restore();

  c.strokeStyle = water;
  c.lineWidth = 3.3;
  c.lineCap = 'round';
  for (const offset of [0, 6]) {
    wave(offset);
    c.stroke();
  }
  c.restore();
}

// Match the subdued colours on the Python video and map overlays.
export function mapSunrise(c, x, y, size) {
  sunrise(c, x, y, size, '#329988', '#ee9f49');
}

// Decorative silhouettes are deterministic and never imply a real trail profile.
export function foothills(c,x,y,w,h,mode='ridge'){
  c.save();c.translate(x,y);c.beginPath();c.roundRect(0,0,w,h,25);c.clip();
  const sky=c.createLinearGradient(w*.28,0,w,h*.33);
  const air=mode==='air';
  sky.addColorStop(0,'#0d303c');sky.addColorStop(.6,air?'#296066':'#446965');sky.addColorStop(1,air?'#a9cbbe':'#adc3a0');
  c.fillStyle=sky;c.fillRect(0,0,w,h);
  c.beginPath();c.arc(w*.84,h*.35,h*.2,0,Math.PI*2);c.fillStyle='#ffe2a4';c.fill();
  const ridge=(points,tint)=>{
    c.beginPath();c.moveTo(0,h);
    for(const [a,b] of points)c.lineTo(w*a,h*b);
    c.lineTo(w,h);c.fillStyle=tint;c.fill();
  };
  if(air){
    ridge([[0,.6],[.52,.64],[.66,.52],[.76,.68],[.81,.6],[.89,.63],[.97,.47],[1,.49]],'#5b9691');
    ridge([[0,.7],[.56,.89],[.74,.62],[.86,.8],[.95,.6],[1,.53]],'#357770');
    ridge([[0,.89],[.51,.95],[.7,.83],[.82,.92],[.95,.74],[1,.69]],'#1d5250');
  }else{
  ridge([[0,.8],[.59,.58],[.68,.22],[.77,.53],[.85,.26],[.9,.39],[1,.16]],'#b9ceaf');
  ridge([[0,.9],[.48,.7],[.68,.22],[.64,.58],[.72,.4],[.76,.6],[.85,.26],[.82,.52],[1,.33]],'#58857a');
  ridge([[0,.99],[.54,.81],[.68,.46],[.78,.73],[.87,.59],[1,.42]],'#2f655d');
  ridge([[0,1],[.65,.95],[.75,.82],[.83,.93],[.98,.65],[1,.66]],'#193e40');
  }
  const dusk=c.createLinearGradient(0,0,w*.83,0);
  dusk.addColorStop(0,'#113837');dusk.addColorStop(.61,'#113837f7');dusk.addColorStop(1,'#11383700');
  c.fillStyle=dusk;c.fillRect(0,0,w,h);c.restore();
}
