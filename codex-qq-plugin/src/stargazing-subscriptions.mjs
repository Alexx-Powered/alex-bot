import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {atomicJson} from './storage.mjs';
import {CITIES} from './locations.mjs';
import {morningPlan} from './morning-calendar.mjs';
import {starReport} from './stargazing-pair.mjs';
import {defaultMorningTime,morningScheduleKey,morningNames,resolveMorningLocations,
  validMorningLocations,validSavedLocations} from './morning-settings.mjs';
import {MORNING_MAX_RETRIES} from './group-features.mjs';
import {measureSpan} from './telemetry.mjs';
import {StargazingWorker} from './stargazing-worker.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const keyOK=k=>typeof k==='string'&&/^[a-f0-9]{64}$/.test(k);
const failed=code=>({ok:false,code,attempted:0,sent:0});
const exact=(value,fields)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===fields.length&&fields.every(k=>Object.hasOwn(value,k));
const validInput=(input,fields)=>exact(input,[...fields,'location',
  ...(Object.hasOwn(input??{},'secondLocation')?['secondLocation']:[])])&&validMorningLocations(input);
const known=new Set(['LOCATION_DUPLICATE','LOCATION_NOT_FOUND','LOCATION_SOURCE_UNAVAILABLE','LOCATION_AMBIGUOUS',
  'LOCATION_INPUT_INVALID','STAR_NO_NIGHT','STAR_TIMEOUT','STAR_UNAVAILABLE','MORNING_CANCELLED','HEAVY_WORK_BUSY']);
const errorCode=e=>known.has(e?.code)?e.code:'STAR_UNAVAILABLE';
const empty=()=>({version:1,revision:0,rules:{},attempts:{},history:{}});
const dict=v=>v&&typeof v==='object'&&!Array.isArray(v);
function validate(state){
  if(!exact(state,['version','revision','rules','attempts','history'])||state.version!==1||
     !Number.isSafeInteger(state.revision)||state.revision<0||
     ![state.rules,state.attempts,state.history].every(dict))throw Error('STAR_STORAGE');
  for(const [k,r] of Object.entries(state.rules)){
    if(!keyOK(k)||!exact(r,['revision','enabled','location','place',
        ...(r?.secondLocation?['secondLocation','secondPlace']:[])])||typeof r.enabled!=='boolean'||
      !Number.isSafeInteger(r.revision)||r.revision<1||r.revision>state.revision||!validSavedLocations(r))throw Error('STAR_STORAGE');
  }
  for(const [k,r] of Object.entries(state.attempts)){
    if(!keyOK(k)||!Number.isSafeInteger(r?.at)||!Number.isInteger(r.count)||r.count<1||r.count>1+MORNING_MAX_RETRIES)
      throw Error('STAR_STORAGE');
  }
  for(const [k,r] of Object.entries(state.history)){
    if(!keyOK(k)||!Number.isSafeInteger(r?.at)||!['claimed','sent','failed'].includes(r.state))throw Error('STAR_STORAGE');
  }
  return state;
}

export class StargazingSubscriptions {
  #state=empty();
  #load;
  #tail=Promise.resolve();
  #plans=new Map();
  #images=new Map();
  #closed=false;
  #abort=new AbortController();
  constructor({home,core,locations,worker=new StargazingWorker(home),now=Date.now,
    sleep=delay,runRetry=(_ctx,work)=>work()}){
    Object.assign(this,{core,locations,worker,sleep,runRetry});
    this.now=()=>Number(now());
    this.file=path.join(home,'.private','stargazing-subscriptions.json');
  }
  async init(){
    this.#load??=fs.readFile(this.file,'utf8').then(s=>{this.#state=validate(JSON.parse(s));},
      e=>{if(e.code!=='ENOENT')throw e;});
    await this.#load;
  }
  #edit(fn){
    const job=this.#tail.then(async()=>{
      await this.init();
      const next=structuredClone(this.#state);
      const result=fn(next);
      if(!result?.ok)return result;
      await fs.mkdir(path.dirname(this.file),{recursive:true,mode:0o700});
      await atomicJson(this.file,validate(next));
      this.#state=next;
      return result;
    });
    this.#tail=job.catch(()=>{});
    return job;
  }
  #targets(){
    const {allowedGroups=[]}=this.core.status();
    const schedules=new Map(allowedGroups.map(g=>[g.groupKey,g.morningSchedule]));
    const fallback=CITIES[morningPlan(this.now()).city];
    return this.core.weatherAlertTargets().map(t=>{
      const schedule=t.groupKey?schedules.get(t.groupKey):undefined;
      const rule=this.#state.rules[t.key];
      const defaultPlace=schedule?.place??fallback;
      const defaultSecondPlace=schedule?.secondPlace;
      const secondPlace=rule?.place?rule.secondPlace:defaultSecondPlace;
      return {...t,schedule,time:schedule?.time??defaultMorningTime,
        enabled:rule?.enabled===true,location:rule?.location??'',place:rule?.place??defaultPlace,
        ...(rule?.secondLocation?{secondLocation:rule.secondLocation}:{}),
        ...(secondPlace?{secondPlace}:{}),...(defaultSecondPlace?{defaultSecondPlace}:{}),
        followsCalendar:!schedule?.place,defaultPlace};
    });
  }
  schedules(){
    if(!Object.keys(this.#state.rules).length)return [];
    return this.#targets().filter(t=>t.enabled&&t.allowed&&t.schedule).map(t=>t.schedule);
  }
  async status(){
    try{
      await this.init();
      return {ok:true,revision:this.#state.revision,targets:this.#targets().map(({schedule,...target})=>target)};
    }catch{return {ok:false,code:'STAR_STORAGE',targets:[]};}
  }
  async help(groupKey,ownerKey){
    try{
      await this.init();
      const row=this.#targets().find(t=>groupKey?t.groupKey===groupKey:t.scope==='c2c'&&(!ownerKey||t.key===ownerKey));
      if(row?.enabled&&row.allowed)return {name:morningNames(row),time:row.time};
    }catch{}
    return null;
  }
  async configure(input){
    if(!validInput(input,['targetKey','revision','enabled'])||!keyOK(input.targetKey)||
       !Number.isSafeInteger(input.revision)||typeof input.enabled!=='boolean')
      throw Error('INVALID_INPUT');
    const {targetKey:key,revision,enabled}=input;
    try{await this.init();}catch{return failed('STAR_STORAGE');}
    if(this.#state.revision!==revision)return failed('STAR_CONFLICT');
    const target=this.#targets().find(t=>t.key===key);
    if(!target||(enabled&&!target.allowed))return failed('STAR_DENIED');
    let points;
    try{if(enabled)points=await resolveMorningLocations(this.locations,input,this.#state.rules[key]);}
    catch(e){return failed(errorCode(e));}
    return this.#edit(s=>{
      if(s.revision!==revision)return failed('STAR_CONFLICT');
      const current=this.#targets().find(t=>t.key===key);
      if(!current||(enabled&&!current.allowed))return failed('STAR_DENIED');
      // Turning off must not depend on geocoding. Retain the last saved point.
      const saved=points??s.rules[key]??{location:'',place:null};
      s.rules[key]={...saved,revision:++s.revision,enabled};
      return {ok:true,revision:s.revision};
    }).catch(()=>failed('STAR_STORAGE'));
  }
  async forget(groupKey){
    const key=this.core.weatherAlertTargets().find(t=>t.groupKey===groupKey)?.key;
    if(!key)return;
    await this.init();
    if(this.#state.rules[key])await this.#edit(s=>{delete s.rules[key];s.revision++;return {ok:true};});
  }
  async preview(input){
    if(!validInput(input,['targetKey'])||!keyOK(input.targetKey))
      throw Error('INVALID_INPUT');
    try{
      await this.init();
      const target=this.#targets().find(t=>t.key===input.targetKey);
      if(!target?.allowed)return failed('STAR_DENIED');
      const {place,secondPlace}=input.location
        ?await resolveMorningLocations(this.locations,input,this.#state.rules[target.key])
        :{place:target.defaultPlace,secondPlace:target.defaultSecondPlace};
      const report=await starReport(this.worker,{place,secondPlace},this.now(),()=>!this.#closed);
      if(report.date!==morningPlan(this.now()).date||this.#closed)return failed('STAR_UNAVAILABLE');
      const {image,...summary}=report;
      return {ok:true,...summary,place,...(secondPlace?{secondPlace}:{}),image:'data:image/png;base64,'+image.buffer.toString('base64')};
    }catch(e){return failed(errorCode(e));}
  }

  #ready(clock){
    const now=this.now();
    return !this.#closed&&this.core.sendingEnabled()&&now>=clock.prepare&&now<clock.cutoff&&
      morningPlan(now).date===clock.date;
  }
  #prune(now){
    for(const cache of [this.#plans,this.#images]){
      for(const [key,item] of cache)if(item.cutoff<=now)cache.delete(key);
    }
  }
  #plan(clock,schedule){
    this.#prune(this.now());
    const scope=morningScheduleKey(schedule);
    const id=clock.date+'/'+(scope??'default');
    if(this.#plans.has(id))return this.#plans.get(id);
    const jobs=[];
    for(const t of this.#targets()){
      if(!t.enabled||!t.allowed||morningScheduleKey(t.schedule)!==scope)continue;
      // One image per chat and date, even if the morning time or location changes.
      const key=hash(t.key+'/'+clock.date);
      if(this.#state.history[key])continue;
      const revision=this.#state.rules[t.key].revision;
      const guard=this.core.weatherTargetGuard(t.key);
      const active=()=>this.#ready(clock)&&this.#state.rules[t.key]?.revision===revision&&guard();
      const forecast=hash(JSON.stringify([clock.date,clock.due,t.place.name,t.place.latitude,t.place.longitude,
        ...(t.secondPlace?[t.secondPlace.name,t.secondPlace.latitude,t.secondPlace.longitude]:[])]));
      let item=this.#images.get(forecast);
      if(!item){
        item={cutoff:clock.cutoff,guards:[]};
        this.#images.set(forecast,item);
        item.promise=Promise.resolve().then(()=>this.#generate(clock,t,forecast,()=>item.guards.some(test=>test())))
          .catch(()=>failed('STAR_STORAGE'));
      }
      item.guards.push(active);
      jobs.push({key,active,item,target:t});
    }
    if(!jobs.length)return null;
    const plan={jobs,cutoff:clock.cutoff};
    this.#plans.set(id,plan);
    const timer=setTimeout(()=>this.#prune(this.now()),Math.max(1,clock.cutoff-this.now()+100));
    timer.unref();
    plan.timer=timer;
    return plan;
  }
  async #generate(clock,target,key,active){
    for(;;){
      if(!active())return failed('MORNING_CANCELLED');
      const claim=await this.#edit(s=>{
        const at=this.now();
        for(const book of [s.history,s.attempts]){
          for(const [id,r] of Object.entries(book))if(r.at<at-3*86400000)delete book[id];
        }
        if(!active())return failed('MORNING_CANCELLED');
        const count=(s.attempts[key]?.count??0)+1;
        if(count>1+MORNING_MAX_RETRIES)return failed('MORNING_RETRIES_EXHAUSTED');
        s.attempts[key]={at,count};
        return {ok:true,count};
      });
      if(!claim.ok)return claim;
      const work=async()=>{
        try{
          const report=await measureSpan('morning_stars_prepare',()=>starReport(this.worker,target,this.now(),active));
          if(!active())return failed('MORNING_CANCELLED');
          if(report.date!==clock.date||!report.image)return failed('STAR_UNAVAILABLE');
          return {ok:true,code:'MORNING_PREPARED',image:report.image};
        }catch(e){return failed(errorCode(e));}
      };
      const outcome=claim.count===1?await work():await this.runRetry(
        {operation:'morning.retry',date:clock.date,part:'stars',retry:claim.count-1},work);
      if(outcome.ok||!active()||['STAR_NO_NIGHT','MORNING_CANCELLED'].includes(outcome.code)||
        claim.count> MORNING_MAX_RETRIES||this.now()+15000>=clock.cutoff)return outcome;
      await this.sleep(15000,undefined,{signal:this.#abort.signal}).catch(()=>{});
    }
  }
  async #deliver(clock,job,image){
    const {active,key,target}=job;
    const authorize=()=>this.now()>=clock.due&&active();
    const claim=await this.#edit(s=>{
      if(!authorize())return failed('MORNING_CANCELLED');
      if(s.history[key])return failed('DUPLICATE');
      s.history[key]={at:this.now(),state:'claimed'};
      return {ok:true};
    });
    if(!claim.ok)return claim;
    // Only pre-submit quota failures can be retried; ambiguous receipts stay claimed.
    let result=failed('MORNING_CANCELLED');
    while(authorize()){
      result=await this.core.notifyWeatherAlert({targetKey:target.key,image,authorize,
        deliveryDeadline:clock.cutoff,idempotencyKey:'stargazing:'+key});
      if(!['RATE_LIMIT_MINUTE','RATE_LIMIT_TARGET'].includes(result.code)||this.now()+1000>=clock.cutoff)break;
      await this.sleep(1000,undefined,{signal:this.#abort.signal}).catch(()=>{});
    }
    await this.#edit(s=>{
      if(['ALERT_CANCELLED','PAUSED','RATE_LIMIT_MINUTE','RATE_LIMIT_TARGET','RATE_LIMIT_DAY','NOT_CONNECTED'].includes(result.code))
        delete s.history[key];
      else s.history[key].state=result.ok?'sent':'failed';
      return {ok:true};
    });
    return result;
  }
  async process(clock,schedule,afterWeather){
    const sending=Boolean(afterWeather);
    if(!clock.canPrepare||(sending&&!clock.inWindow)||!this.#ready(clock))return null;
    try{
      await this.init();
      const plan=this.#plan(clock,schedule);
      if(!plan)return null;
      const denied=sending?await afterWeather:null;
      const result={ok:true,prepared:0,attempted:0,sent:0,groupFailures:0,skipped:0};
      const errors=new Set();
      for(const job of plan.jobs){
        if(!job.active()||denied?.has(job.target.groupKey)){result.skipped++;continue;}
        const report=await job.item.promise;
        if(!job.active()||report.code==='MORNING_CANCELLED'){result.skipped++;continue;}
        if(!report.ok){errors.add(report.code);continue;}
        result.prepared++;
        if(!sending)continue;
        const receipt=await measureSpan('morning_stars_delivery',()=>this.#deliver(clock,job,report.image));
        if(['MORNING_CANCELLED','ALERT_CANCELLED','DUPLICATE'].includes(receipt.code)){result.skipped++;continue;}
        result.attempted++;
        if(receipt.ok)result.sent++;
        else result.groupFailures++;
      }
      if(errors.size){
        const code=[...errors][0];
        const out={...result,ok:false,code,failedParts:[{part:'stars',code}]};
        if(sending&&this.#ready(clock)){
          const reason=code==='STAR_NO_NIGHT'?'当地没有完整的天文夜。':'天气资料或制图服务暂不可用。';
          const notice=await this.core.notify({text:'【观星早报】'+clock.date+' '+(schedule?.time??defaultMorningTime)+
            ' 生成失败。'+reason+'（'+code+'）',idempotencyKey:'stars-failure:'+clock.date+':'+clock.due});
          out.failureNotice={ok:notice.ok,code:notice.code};
        }
        return out;
      }
      result.code=sending?(result.groupFailures?'MORNING_GROUP_FAILURES':result.sent?'SENT':'DUPLICATE'):'MORNING_PREPARED';
      return result;
    }catch{return {...failed('STAR_STORAGE'),failedParts:[{part:'stars',code:'STAR_STORAGE'}]};}
  }
  close(){
    this.#closed=true;this.#abort.abort();
    for(const plan of this.#plans.values())clearTimeout(plan.timer);
    this.#plans.clear();this.#images.clear();this.worker.close?.();
  }
}
