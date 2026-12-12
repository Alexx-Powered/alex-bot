import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir,totalmem} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setImmediate as turn,setTimeout as sleep} from 'node:timers/promises';
import {BridgeCore} from '../src/core.mjs';
import {ConversationAgent} from '../src/conversation-agent.mjs';
import {PythonAgentWorker} from '../src/python-agent.mjs';
import {createAdmission,deferredMedia,mediaLimits,withHeavyWork} from '../src/heavy-work.mjs';
import {MediaPool,measureAgent} from '../src/media-pool.mjs';

const fixture=fileURLToPath(new URL('./fixtures/media-burst-worker.py',import.meta.url));
const group=(id,text,groupId='first')=>({kind:'group',id,groupId,senderId:'member',mentioned:true,text,
  replyTarget:{scope:'group',targetId:groupId,msgId:id}});
const stamp=new Date().toISOString();
const always=()=>true;
const limits=mediaLimits();
const small=totalmem()<=2*1024**3;
const slots=small?2:limits.video+limits.image;
test('operators can lower media slots but cannot exceed either ceiling or deadlock with zero slots',()=>{
  assert.deepEqual(mediaLimits({}),{video:4,image:8});
  assert.deepEqual(mediaLimits({QQ_VIDEO_CONCURRENCY:'1',QQ_IMAGE_CONCURRENCY:'2'}),{video:1,image:2});
  assert.deepEqual(mediaLimits({QQ_VIDEO_CONCURRENCY:'8',QQ_IMAGE_CONCURRENCY:'12'}),{video:4,image:8});
  for(const value of ['0','-1','1.5','abc'])assert.throws(()=>mediaLimits({QQ_VIDEO_CONCURRENCY:value}),/INVALID_MEDIA_CONCURRENCY/);
});
async function until(check,ms=5000) {
  const deadline=Date.now()+ms;
  while(!await check()){
    if(Date.now()>deadline)assert.fail('condition not met before deadline');
    await sleep(10);
  }
}
async function bridge(handler,{minuteAttempts=30,now=Date.now}={}) {
  let state={version:1,ownerId:'owner',paused:false,pauseReason:null,attempts:[],deliveries:[],incoming:[],
    lastDeliveryCode:null,allowedGroups:[{id:'first',name:'甲群'},{id:'second',name:'乙群'},{id:'third',name:'丙群'}]};
  const sends=[];
  const core=new BridgeCore({now,limits:{minuteAttempts},loadState:async()=>state,
    saveState:async s=>{state=structuredClone(s);},commandHandler:(...args)=>measureAgent(()=>handler(...args)),
    send:async request=>{sends.push(request);return {ok:true};}});
  await core.init();
  return {core,sends,state:()=>state,receive:(msg,deadline=now()+300000)=>core.handleMessage(msg,deadline)};
}

test('16 group messages through LangChain saturate both process pools and send 16 private copies',async t=>{
  const home=await mkdtemp(join(tmpdir(),'qq-media-'));
  const started=join(home,'started');
  await mkdir(started);
  const worker=new PythonAgentWorker({home});
  const pool=new MediaPool({createWorker:()=>new PythonAgentWorker({home,workerPath:fixture,timeoutMs:90000})});
  t.after(async()=>{
    pool.close();worker.close();
    await rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  });
  let enabled=true,modelCalls=0;
  const agent=new ConversationAgent({worker,mediaPool:pool,configStore:{read:async()=>({enabled,apiKey:'offline-test'})},
    policyLoader:async()=>({enabled:false,topics:[],instructions:'',maxChars:500}),
    modelBudget:{acquire:async()=>{modelCalls++;throw Error('unexpected model call');}}});
  let routed=0;
  const f=await bridge(async(text,context)=>{
    const result=await agent.handle(text,context);
    if(result?.[deferredMedia])routed++;
    return result;
  });
  const videos=['云图','温度','降水','风力','PM2.5'].map(layer=>'发 明天48小时动态'+layer+' 华北');
  const images=['北京','天津','广州','成都','长沙','南京','昆明','深圳','杭州'].map(city=>'全球雷达 '+city);
  const texts=[...videos,...images,videos[0],images[0]];
  const burst=Promise.all(texts.map((text,i)=>f.receive(group('m'+i,text,i>=14?'second':'first'))));
  assert.equal((await f.receive(group('over','/ping'))).code,'BUSY');
  try {
    await until(async()=>routed===16&&(await readdir(started)).length===slots,30000);
    const jobs=await readdir(started);
    if (!small) assert.equal(jobs.filter(x=>x.startsWith('video-')).length,limits.video);
    if (!small) assert.equal(jobs.filter(x=>x.startsWith('image-')).length,limits.image);
    assert.equal(new Set(jobs.map(x=>x.split('-')[1])).size,slots);
    assert.equal(f.sends.length,0);
  } finally {await writeFile(join(home,'release'),'');}
  assert.deepEqual((await burst).map(x=>x.code),Array(16).fill('SENT'));
  assert.equal((await readdir(started)).length,14);
  assert.equal(f.state().deliveries.length,16);
  assert.equal(f.state().attempts.length,16);
  assert.equal(f.sends.filter(x=>x.video?.buffer.includes(Buffer.from('avc1'))).length,6);
  assert.equal(f.sends.filter(x=>x.image?.buffer.readUInt32BE(16)===1080).length,10);
  const byId=new Map(f.sends.map(x=>[x.replyTarget.msgId,x]));
  assert.equal(byId.size,16);
  for(const [a,b,k] of [['m0','m14','video'],['m5','m15','image']]){
    assert.equal(byId.get(a).groupId,'first');assert.equal(byId.get(b).groupId,'second');
    const first=byId.get(a)[k].buffer, second=byId.get(b)[k].buffer;
    assert.deepEqual(first,second);
    first.fill(0);assert.notDeepEqual(first,second);
  }
  assert.equal(modelCalls,0);
  enabled=false;
  assert.equal((await f.receive(group('m0',videos[0]))).code,'DUPLICATE');
  assert.equal((await f.receive(group('follow','发 明天48小时动态云图','second'))).code,'SENT');
  assert.ok(f.sends.at(-1).video);
  assert.equal((await readdir(started)).length,14);
  assert.equal((await f.receive(group('sampled',videos[4]))).code,'SENT');
  assert.ok(f.sends.at(-1).video);
  assert.equal((await readdir(started)).length,15);
  assert.equal((await f.receive(group('missing','发 天气 测试山'))).code,'SENT');
  assert.equal(f.sends.at(-1).text,'请补充地名');
  assert.deepEqual(await readdir(join(home,'.private','worker-replies')),[]);
  assert.deepEqual(await readdir(join(home,'.private','weather-video')),[]);
});

function simulated(t,render){
  const pool=new MediaPool({createWorker:()=>({
    busy:false,close(){},async run(packet){
      assert.equal(this.busy,false);this.busy=true;
      try{return {reply:await render(packet)};}finally{this.busy=false;}
    }
  })});
  t.after(()=>pool.close());
  return pool;
}
for(const [kind,name,laneLimit] of [['video','wind_video',limits.video],['image','weather_image',limits.image]]){
  const limit=small?Math.min(2,laneLimit):laneLimit;
  test('16 unique '+kind+' jobs in two waves use FIFO slots and release on failure',async t=>{
    const order=[],gate=Promise.withResolvers();
    let active=0,peak=0;
    const pool=simulated(t,async({args})=>{
      order.push(args.city);peak=Math.max(peak,++active);
      try{await gate.promise;if(args.city===1)throw Error('failed');return {text:String(args.city)};}
      finally{active--;}
    });
    const start=i=>pool.run(name,{city:i},stamp,always);
    const batch=Array.from({length:8},(_,i)=>start(i));
    await until(()=>active===limit);
    batch.push(...Array.from({length:8},(_,i)=>start(i+8)));
    const done=Promise.allSettled(batch);
    gate.resolve();
    assert.equal((await done).filter(r=>r.status==='rejected').length,1);
    assert.equal(peak,limit);assert.equal(active,0);
    assert.deepEqual(order,Array.from({length:16},(_,i)=>i));
  });
}

test('16 identical jobs share a failure, retry once and never mix dates, layers, hours, sources or windows',async t=>{
  let calls=0;
  const pool=simulated(t,async()=>{if(++calls===1)throw Error('failed');return {text:'ok'};});
  const call=(name='cloud_video',args={city:'北京',hours:48},when=stamp)=>pool.run(name,args,when,always);
  const many=()=>Promise.allSettled(Array.from({length:16},()=>call()));
  assert.equal((await many()).filter(r=>r.status==='rejected').length,16);assert.equal(calls,1);
  assert.equal((await many()).filter(r=>r.status==='fulfilled').length,16);assert.equal(calls,2);
  await Promise.all([call(),call('cloud_video',{hours:48,city:'北京'}),call('cloud_video',{city:'北京'}),
    call('cloud_video',{city:'北京',hours:48,day:'tomorrow'}),call('wind_video'),
    call('radar_image',{target:'北京'}),call('radar_image',{target:'北京',source:'global'}),
    call(undefined,undefined,new Date(Date.parse(stamp)+3600000).toISOString())]);
  assert.equal(calls,9);
  await assert.rejects(call('chat_memory'),/INVALID_MEDIA_JOB/);
});

test('group removal while all slots are held cancels only the leader and leaves lightweight messages responsive',async t=>{
  const gate=Promise.withResolvers();
  const held=Array.from({length:4},()=>withHeavyWork(()=>gate.promise,'video'));
  let calls=0,routed=0;
  const pool=simulated(t,async()=>{calls++;return {text:'共享完成'};});
  const f=await bridge((text,context)=>{
    routed++;
    return {[deferredMedia]:()=>pool.run('wind_video',{city:text},stamp,()=>context.authorize('white','weather'))};
  });
  const a=f.receive(group('a','北京'));
  const b=f.receive(group('b','北京','second'));
  const c=f.receive(group('c','杭州'));
  await until(()=>routed===3);
  assert.equal((await f.receive(group('fast','/ping','second'))).code,'SENT');
  assert.equal(calls,0);
  await f.core.removeAllowedGroup({groupKey:f.core.status().allowedGroups.find(x=>x.name==='甲群').groupKey});
  gate.resolve();await Promise.all(held);
  assert.deepEqual((await Promise.all([a,b,c])).map(x=>x.code),['GROUP_ACCESS_DENIED','SENT','GROUP_ACCESS_DENIED']);
  assert.equal(calls,1);
  assert.deepEqual(f.sends.map(x=>x.replyTarget.msgId),['fast','b']);
});

test('completion checks pause epoch, expiry and the real send budget under the ledger lock',async()=>{
  for (const reason of ['PAUSED','REQUEST_EXPIRED','quota']){
    let now=Date.now(),started=0;
    const gate=Promise.withResolvers();
    const f=await bridge(()=>({[deferredMedia]:()=>{started++;return gate.promise;}}),{minuteAttempts:1,now:()=>now});
    const a=f.receive(group('a','one'),now+5000),b=f.receive(group('b','two'),now+5000);
    await until(()=>started===2);
    if(reason==='PAUSED'){await f.core.setPaused(true);await f.core.setPaused(false);}
    if(reason==='REQUEST_EXPIRED')now+=6000;
    gate.resolve({text:'完成'});
    assert.deepEqual((await Promise.all([a,b])).map(x=>x.code),reason==='quota'?['SENT','REQUEST_EXPIRED']:[reason,reason]);
    assert.equal(f.sends.length,reason==='quota'?1:0);
  }
});

test('16 staggered requests share four renders and the last reply waits for the 15/minute window',async t=>{
  let now=Date.now(),started=0,routed=0;
  const gate=Promise.withResolvers();
  const pool=simulated(t,async({name})=>{started++;await gate.promise;return {text:name};});
  const names=['weather_image','air_quality_image','temperature_video','pm25_video'];
  const f=await bridge((text,context)=>({[deferredMedia]:()=>{
    routed++;
    return pool.run(text,{city:'北京'},stamp,()=>context.authorize('white'));
  }}),{minuteAttempts:15,now:()=>now});
  const batch=[];
  for(let i=0;i<16;i++){
    if(i===8)await turn();
    batch.push(f.receive(group('quota'+i,names[i%4],i%3?'first':'second')));
  }
  await turn();
  assert.equal(routed,16);assert.equal(started,4);
  gate.resolve();await turn();
  assert.equal(f.sends.length,15);
  now+=59999;await turn();
  assert.equal(f.sends.length,15);
  // Advance the injected clock, then wake the real interruptible quota timer
  // through an unrelated group change instead of sleeping for a full minute.
  now++;
  await f.core.removeAllowedGroup({groupKey:f.core.status().allowedGroups.find(x=>x.name==='丙群').groupKey});
  assert.ok((await Promise.all(batch)).every(x=>x.code==='SENT'));
  assert.equal(f.sends.length,16);assert.equal(f.state().deliveries.length,16);
  for (const row of f.sends) assert.equal(row.text,names[Number(row.replyTarget.msgId.slice(5))%4]);
});

test('a real LangGraph decision and a fixed command share only validated arguments, never a speaker or grant',async t=>{
  const home=await mkdtemp(join(tmpdir(),'qq-media-model-'));
  const workerPath=fileURLToPath(new URL('./fixtures/group-protocol-worker.py',import.meta.url));
  const worker=new PythonAgentWorker({home,workerPath});
  t.after(async()=>{worker.close();await rm(home,{recursive:true,force:true,maxRetries:4,retryDelay:150});});
  const jobs=[],gate=Promise.withResolvers();
  const pool=simulated(t,async packet=>{jobs.push(packet);await gate.promise;return {text:packet.name};});
  let decisions=0,routed=0;
  const agent=new ConversationAgent({worker,mediaPool:pool,
    configStore:{read:async()=>({enabled:true,apiKey:'offline-test',model:'deepseek-flash',baseURL:'https://api.deepseek.com'})},
    policyLoader:async()=>({enabled:false,topics:[],instructions:'',maxChars:500}),
    modelBudget:{acquire:async()=>{decisions++;return {ok:true};}}});
  const f=await bridge(async(text,context)=>{
    const reply=await agent.handle(text,context);
    if(reply?.[deferredMedia])routed++;
    return reply;
  });
  const batch=Promise.all(['帮忙看看东京那边的全球雷达','全球雷达 东京','想看看从明天开始华北两天的云量变化，做成动画',
    '发 明天48小时动态云图 华北'].map((text,i)=>f.receive(group('model'+i,text,i%2?'second':'first'))));
  try {await until(()=>routed===4,20000);} finally {gate.resolve();}
  assert.ok((await batch).every(x=>x.code==='SENT'));
  assert.equal(decisions,2);assert.equal(jobs.length,2);
  assert.deepEqual(jobs.map(x=>x.args),[{target:'东京',source:'global'},{city:'华北',day:'tomorrow',hours:48}]);
  for(const job of jobs)assert.deepEqual(Object.keys(job).sort(),['args','name','now','replyFormat','type']);
});

test('2 GiB hosts share two slots across videos and images, retaining queue and lane limits',async()=>{
  const acquire=createAdmission(2*1024**3,{video:2,image:1});
  const a=await acquire('video'), b=await acquire('video');
  const started=[];
  const jobs=Array.from({length:16},(_,i)=>acquire(i===2?'video':'image').then(done=>{
    started.push(i);
    return done;
  }));
  await assert.rejects(acquire('video'),{code:'HEAVY_WORK_BUSY'});
  a();a();
  const first=await jobs[0];
  assert.deepEqual(started,[0]);
  b();
  const second=await jobs[2];
  assert.deepEqual(started,[0,2]);
  first();second();
  for(const job of jobs)(await job)();
  assert.equal(started.length,16);
});
