import {totalmem} from 'node:os';
import { AsyncLocalStorage } from 'node:async_hooks';
import {measureSpan} from './telemetry.mjs';

// Only acquire around a leaf operation. The morning and chat routers share a
// Python worker which may call back into another leaf while a request is open.
// Smaller hosts can reduce each lane without changing the hard ceilings.
export function mediaLimits(env=process.env) {
  const limit=(name,max)=>{
    const raw=env[name];
    if (raw===undefined) return max;
    if (!/^[1-9]\d*$/.test(raw)) throw new Error('INVALID_MEDIA_CONCURRENCY: '+name);
    return Math.min(max,Number(raw));
  };
  return {video:limit('QQ_VIDEO_CONCURRENCY',4),image:limit('QQ_IMAGE_CONCURRENCY',8)};
}
const videos = new Set(['cloud_video','satellite_video','precipitation_video','pm25_video','temperature_video','wind_video']);
const images = new Set(['weather_image','air_quality_image','radar_image','stargazing_image']);
export const mediaKind = tool => videos.has(tool) ? 'video' : images.has(tool) ? 'image' : undefined;
export const deferredMedia = Symbol('deferredMedia');
const admission = new AsyncLocalStorage();
export const withHeavyWorkGuard = (stopReason, work) => admission.run(stopReason, work);
// Legacy toolbox callbacks do not pass a kind to their render leaf.
const renderKind = new AsyncLocalStorage();
export const withRenderKind = (kind, work) => renderKind.run(kind, work);
const busyError = () => Object.assign(Error('HEAVY_WORK_BUSY'),{code:'HEAVY_WORK_BUSY'});
// The 2 GiB ECS was tested with two concurrent renders, including mixed loads.
export function createAdmission(bytes=totalmem(),limits=mediaLimits()) {
  const capacity=bytes<=2*1024**3?2:limits.video+limits.image;
  const active={exclusive:0,video:0,image:0};
  const queue=[];
  const available=kind=>kind==='exclusive'?active.exclusive===0:
    active[kind]<limits[kind] && active.video+active.image<capacity;
  return async function acquire(kind='exclusive') {
    if (!Object.hasOwn(active,kind)) throw new TypeError('UNKNOWN_WORK_KIND');
    if (!available(kind)) {
      if (queue.length>=16) throw busyError();
      await measureSpan('heavy_queue',()=>new Promise(resolve=>queue.push({kind,resolve})));
    } else active[kind]++;
    let released=false;
    const release=()=>{
      if (released) return;
      released=true;
      active[kind]--;
      const index=queue.findIndex(job=>available(job.kind));
      if (index>=0) {
        const [next]=queue.splice(index,1);
        active[next.kind]++;
        next.resolve();
      }
    };
    let stop;
    try { stop=admission.getStore()?.(); } catch(error) { release(); throw error; }
    if(stop){release();throw Object.assign(Error(stop),{code:stop});}
    return release;
  };
}
export const acquireHeavyWork=createAdmission();
export async function withHeavyWork(work,kind=renderKind.getStore()) {
  const release=await acquireHeavyWork(kind);
  try{return await work();}
  finally{release();}
}
