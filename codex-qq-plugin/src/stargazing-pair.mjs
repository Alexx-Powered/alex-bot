import {createCanvas,Image} from '@napi-rs/canvas';
import {encodePngTiles} from './png-strips.mjs';
import {withHeavyWork} from './heavy-work.mjs';

const blank=createCanvas(1,1).toBuffer('image/png');
const unavailable=()=>Object.assign(Error('STAR_UNAVAILABLE'),{code:'STAR_UNAVAILABLE'});

// Two complete sky cards, with one shared gutter. A variable number of detail rows
// only changes the bottom margin. Never stretch the cloud maps or timelines.
export async function pairStarImages(left,right){
  const cards=[];
  try{
    for(const {buffer} of [left,right]){
      const image=new Image();
      cards.push(image);
      image.src=buffer;
      await image.decode();
    }
    const [a,b]=cards;
    if(a.width!==b.width||!a.width||!a.height||!b.height)throw unavailable();
    const inset=Math.floor(a.width*7/520);
    const width=2*(a.width-inset),height=Math.max(a.height,b.height);
    const buffer=await encodePngTiles({width,height,renderTile(top,h){
      const tile=createCanvas(width,h);
      try{
        const c=tile.getContext('2d');
        c.fillStyle='#0a1b2b';
        c.fillRect(0,0,width,h);
        c.drawImage(a,0,-top);
        c.drawImage(b,inset,0,b.width-inset,b.height,width/2,-top,b.width-inset,b.height);
        return c.getImageData(0,0,width,h).data;
      }finally{tile.width=tile.height=1;}
    }});
    if(buffer.length>5*1024*1024)throw unavailable();
    return {buffer,mimeType:'image/png'};
  }finally{
    for(const image of cards){image.src=blank;await image.decode();}
  }
}

export async function starReport(worker,{place,secondPlace},at,active=()=>true){
  const check=()=>{if(!active())throw Object.assign(Error('MORNING_CANCELLED'),{code:'MORNING_CANCELLED'});};
  check();
  const first=await worker.generate(place,at,active);
  if(!secondPlace)return first;
  check();
  const second=await worker.generate(secondPlace,at,active);
  if(first.date!==second.date||!first.image||!second.image)throw unavailable();
  const image=await withHeavyWork(()=>{
    check();
    return pairStarImages(first.image,second.image);
  },'image');
  const summaries=[first,second].map(({score,grade,dusk,dawn})=>({score,grade,dusk,dawn}));
  return {date:first.date,summaries,image};
}
