import {createCanvas} from '@napi-rs/canvas';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';

// Original illustrations, not observations. Each file contains an 8-bit
// grayscale plane. Tint with the signal palette only when a card needs it.
const width=960,height=480;
// At most seven subjects. Keep only the latest palette for each subject.
const cache=new Map();
let scratch;
const channels=ink=>[1,3,5].map(i=>Number.parseInt(ink.slice(i,i+2),16));
function renderField(name,colors){
  const key=colors.join(':');
  let entry=cache.get(name);
  if(entry?.key===key)return entry.field;
  if(!entry){
    const file=new URL('./warning-textures/'+name+'.gray.gz',import.meta.url);
    const gray=gunzipSync(readFileSync(file),{maxOutputLength:width*height});
    if(gray.length!==width*height)throw new Error('Incomplete weather warning illustration');
    entry={gray,field:createCanvas(width,height)};
    cache.set(name,entry);
  }
  // All calls finish synchronously. Every pixel is replaced on a palette change.
  const {field,gray}=entry;
  const ctx=field.getContext('2d');
  scratch??=ctx.createImageData(width,height);
  const q=scratch.data;
  const tones=colors.map(channels);
  const lut=Array.from({length:256},(_,i)=>{
    const level=marine.has(name)||name==='bare-wood' ? (i-12)/231 : (i-39)/173;
    const t=Math.min(1,Math.max(0,level));
    const u=t**.92*2,a=Math.min(1,Math.floor(u));
    return tones[a].map((v,j)=>v+(tones[a+1][j]-v)*(u-a));
  });
  for(let j=0;j<gray.length;j++){
    const tint=lut[gray[j]],k=4*j;
    q[k]=tint[0];q[k+1]=tint[1];q[k+2]=tint[2];q[k+3]=255;
  }
  ctx.putImageData(scratch,0,0);
  entry.key=key;
  return field;
}
const marine=new Set(['sea','waves','squall']);
const available=new Set([...marine,'bend','avenue','motorway','bare-wood']);
export function warningTexture(p,name){
  if(!available.has(name))throw new Error('Unknown warning illustration');
  const {c,shade,mid,light}=p;
  let field;
  try{
    field=renderField(name,[shade,mid,light]);
  }catch(error){
    // A missing or damaged decorative asset must not block the bulletin.
    console.warn('Warning illustration unavailable',name,error.code||error.name);
    return;
  }
  c.save();
  try{
    c.imageSmoothingQuality='high';
    if(marine.has(name)){
      // Keep the selected wave crop and horizon aligned with the distant bolt.
      c.globalAlpha*=.86;
      c.drawImage(field,0,0,256,144);
    }else{
      // Keep the perspective intact when a long title increases the band height.
      const m=c.getTransform();
      const aspect=256*Math.hypot(m.a,m.b)/(144*Math.hypot(m.c,m.d));
      const w=Math.min(width,height*aspect),h=Math.min(height,width/aspect);
      c.globalAlpha*=name==='bare-wood' ? .73 : .97;
      c.drawImage(field,(width-w)*.73,(height-h)*.52,w,h,0,0,256,144);
    }
  }finally{c.restore();}
}
