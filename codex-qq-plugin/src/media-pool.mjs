import {resolve} from 'node:path';
import {APP_ROOT} from './runtime-paths.mjs';
import {PythonAgentWorker} from './python-agent.mjs';
import {deferredMedia,mediaKind,withHeavyWork,withHeavyWorkGuard} from './heavy-work.mjs';
import {measureSpan} from './telemetry.mjs';

// Let the gateway release its command lock as soon as routing finishes, while
// keeping the render, errors and provider timings inside the original agent span.
export function measureAgent(work) {
  const routed=Promise.withResolvers();
  const completed=measureSpan('agent',async()=>{
    const result=await work();
    if (typeof result?.[deferredMedia]!=='function') return result;
    routed.resolve({requiredFeature:result.requiredFeature,[deferredMedia]:()=>completed});
    return result[deferredMedia]();
  });
  completed.then(routed.resolve,routed.reject);
  return routed.promise;
}

function copyReply(reply) {
  const out={...reply};
  for (const field of ['image','video']) {
    if (reply[field]) out[field]={...reply[field],buffer:Buffer.from(reply[field].buffer)};
  }
  return out;
}

// Only the public, validated tool arguments cross into the render pool. Each
// subscriber keeps its own authorization, deadline, receipt and mutable bytes.
class SharedRenders {
  #pending=new Map();
  async run(key,kind,allowed,render) {
    if (!allowed()) return {cancelled:true};
    let job=this.#pending.get(key);
    const joined=Boolean(job);
    if (!job) {
      const subscribers=new Set([allowed]);
      const stopped=()=>[...subscribers].some(check=>check())?null:'REQUEST_CANCELLED';
      const ready=withHeavyWorkGuard(stopped,()=>withHeavyWork(render,kind))
        .finally(()=>this.#pending.delete(key));
      job={subscribers,ready};
      this.#pending.set(key,job);
    } else job.subscribers.add(allowed);
    const reply=await (joined?measureSpan('media_join',()=>job.ready):job.ready);
    return allowed()?copyReply(reply):{cancelled:true};
  }
}

export class MediaPool {
  #shared=new SharedRenders();
  #workers={video:[],image:[]};
  #cache=new Map();
  #closed=false;
  constructor({home,createWorker=kind=>new PythonAgentWorker({
    home,workerPath:resolve(APP_ROOT,'python','media_worker.py'),
    timeoutMs:kind==='video'?190000:150000,idleMs:5000
  })}) { this.createWorker=createWorker; }

  async run(name,args,now,allowed) {
    const kind=mediaKind(name);
    if (!kind || this.#closed || !Number.isFinite(Date.parse(now))) throw Error('INVALID_MEDIA_JOB');
    const windowMs=name==='satellite_video'||name==='radar_image'||name==='stargazing_image'?600000:3600000;
    const params=Object.keys(args).sort().map(k=>[k,args[k]]);
    const key=JSON.stringify([name,params,Math.floor(Date.parse(now)/windowMs)]);
    const current=()=>!this.#closed&&allowed();
    if (!current()) return {cancelled:true};
    const cached=this.#cache.get(key);
    if (cached && cached.expires>Date.now()) {
      this.#cache.delete(key);
      this.#cache.set(key,cached);
      return measureSpan('video_cache_hit',()=>copyReply(cached.reply));
    }
    this.#cache.delete(key);
    return this.#shared.run(key,kind,current,async()=>{
      if (this.#closed) throw Error('MEDIA_POOL_CLOSED');
      const workers=this.#workers[kind];
      let worker=workers.find(w=>!w.busy);
      if (!worker) {
        worker=this.createWorker(kind);
        workers.push(worker);
      }
      const result=await worker.run({type:'media_render',name,args,now,replyFormat:'attachment-v1'},
        ()=>{throw Error('MEDIA_RPC_DENIED');},value=>value);
      const reply=result.reply;
      if (result.location_error && ['LOCATION_INPUT_INVALID','LOCATION_NOT_FOUND'].includes(result.location_error) &&
          !reply.video && !reply.image) return {...reply,locationError:result.location_error};
      if (!this.#closed && reply.video && Number.isFinite(result.cacheUntil) &&
          result.cacheUntil>Date.now() && result.cacheUntil<=Date.now()+300000) {
        if (this.#cache.size>=4) this.#cache.delete(this.#cache.keys().next().value);
        this.#cache.set(key,{expires:result.cacheUntil,reply});
      }
      return reply;
    });
  }

  close() {
    this.#closed=true;
    for (const workers of Object.values(this.#workers)) {
      for (const worker of workers) worker.close();
      workers.length=0;
    }
    this.#cache.clear();
  }
}
