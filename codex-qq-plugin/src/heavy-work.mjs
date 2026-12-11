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
const limits=mediaLimits();
const lane = limit => ({limit, active:0, waiters:[]});
const lanes = {exclusive:lane(1), video:lane(limits.video), image:lane(limits.image)};
let waiting = 0;
const videos = new Set(['cloud_video','satellite_video','precipitation_video','pm25_video','temperature_video','wind_video']);
const images = new Set(['weather_image','air_quality_image','radar_image']);
export const mediaKind = tool => videos.has(tool) ? 'video' : images.has(tool) ? 'image' : undefined;
export const deferredMedia = Symbol('deferredMedia');
const admission = new AsyncLocalStorage();
export const withHeavyWorkGuard = (stopReason, work) => admission.run(stopReason, work);
// Legacy toolbox callbacks do not pass a kind to their render leaf.
const renderKind = new AsyncLocalStorage();
export const withRenderKind = (kind, work) => renderKind.run(kind, work);
const busyError = () => Object.assign(Error('HEAVY_WORK_BUSY'),{code:'HEAVY_WORK_BUSY'});
export async function acquireHeavyWork(kind='exclusive') {
  if (!Object.hasOwn(lanes,kind)) throw new TypeError('UNKNOWN_WORK_KIND');
  const pool = lanes[kind];
  if (pool.active >= pool.limit) {
    if (waiting >= 16) throw busyError();
    waiting++;
    await measureSpan('heavy_queue',()=>new Promise(resolve => pool.waiters.push(resolve)));
  } else pool.active++;
  let released=false;
  const release=()=>{
    if(released)return;
    released=true;
    const next = pool.waiters.shift();
    if (next) { waiting--; next(); }
    else pool.active--;
  };
  let stop;
  try { stop=admission.getStore()?.(); } catch(error) { release(); throw error; }
  if(stop){release();throw Object.assign(Error(stop),{code:stop});}
  return release;
}
export async function withHeavyWork(work,kind=renderKind.getStore()) {
  const release=await acquireHeavyWork(kind);
  try{return await work();}
  finally{release();}
}
