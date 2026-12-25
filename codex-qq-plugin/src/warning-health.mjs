// Correct for the taller caption band on multi-issuer alerts. Every radius
// below is in the same units horizontally and vertically, including the rim.
function isotropic(p,x,y,draw){
  const m=p.c.getTransform();
  const ratio=Math.hypot(m.a,m.b)/Math.hypot(m.c,m.d);
  p.at(x,y,0,()=>{p.c.scale(1,ratio);draw();});
}

function brain(p){
  const {at,glow,path,paint,shade,light,mid,blend}=p;
  glow(183,76,101,86,shade,.43);
  at(184,80,-.06,()=>{
    const boundary='M-54 5 C-64 -4 -59 -21 -48 -24 C-48 -35 -38 -42 -29 -40 C-25 -49 -12 -50 -4 -46 C7 -52 16 -48 20 -43 C32 -44 39 -37 40 -31 C51 -29 54 -21 53 -16 C64 -9 65 2 58 8 C58 19 44 22 38 18 Q30 23 25 19 Q19 25 10 25 C4 34 -11 35 -16 30 C-25 34 -35 26 -36 16 Q-50 18 -54 5Z';
    // Use the approved side profile; let the folds read as a few open contours.
    path(boundary,mid);
    path(boundary,blend(-15,-49,15,33,paint(light,.52),paint(mid,.18),paint(shade,.32)),paint(light,.9),1.55);
    const folds=[
      'M-54 3 C-52 -15 -29 -6 -38 -23 Q-41 -28 -47 -24',
      'M-29 -40 C-33 -30 -19 -27 -23 -16 C-26 -8 -35 -9 -35 3',
      'M-5 -46 C-19 -40 -11 -32 -12 -25 C-13 -14 -24 -13 -23 -2',
      'M20 -43 C3 -39 18 -24 5 -17 S-9 -5 -6 2',
      'M40 -31 C22 -36 32 -20 20 -12 C13 -7 4 -11 3 -2',
      'M53 -16 C40 -20 46 -6 34 -3 C20 1 21 13 10 13 Q-3 13 -5 26',
      'M-33 23 C-29 12 -23 7 -14 9 C-2 11 2 6 10 4',
      'M28 15 Q33 4 43 6 Q54 8 56 1',
    ];
    for(const d of folds)path(d,null,paint(light,.79),1.24);
    path('M-48 -30 Q-39 -39 -33 -30 M0 -37 C-9 -31 4 -26 -7 -18 M16 -9 Q9 -7 9 -3 M-20 26 Q-17 16 -7 16 M33 -13 Q35 -24 45 -23',null,paint(light,.5),.97);
  });
}

function airborne(p){
  const {tau,light,shade,paint,glow,ellipse,dot,poly}=p;
  glow(185,72,97,96,shade,.63);
  function sphere(x,y,r,a){
    isotropic(p,x,y,()=>{
      glow(0,0,r*1.33,r*1.33,light,.26*a);
      // Project a phyllotactic distribution of points on the front hemisphere.
      const count=Math.round(r*r*.37);
      for(let i=0;i<count;i++){
        const z=(i+.5)/count,d=r*Math.sqrt(1-z*z),t=i*Math.PI*(3-Math.sqrt(5));
        dot(Math.cos(t)*d,Math.sin(t)*d,.58+z*.58,paint(light,a*(.87-.47*z)));
      }
      ellipse(0,0,r,r,paint(light,a*.79),1.12);
      const n=Math.round(r*.73);
      for(let j=0;j<n;j++){
        const t=tau*j/n,u=Math.cos(t),v=Math.sin(t);
        const end=r*(1.14+.08*Math.sin(5*t)**2);
        poly([r*u,r*v,end*u,end*v],paint(light,a*.71),.87);
        dot(end*u,end*v,1.62*r/44,paint(light,a*.95));
      }
    });
  }
  sphere(108,113,22,.39);
  sphere(252,12,22,.46);
  sphere(184,72,46,1);
}

export function healthScene(p,f){
  if(f.kind==='stroke')brain(p);
  else airborne(p);
}
