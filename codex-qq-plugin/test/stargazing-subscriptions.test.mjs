import test from 'node:test';
import assert from 'node:assert/strict';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {BridgeCore} from '../src/core.mjs';
import {OwnerChannels} from '../src/owner-channels.mjs';
import {defaultGroupFeatures} from '../src/group-features.mjs';
import {GroupMorningService} from '../src/group-morning.mjs';
import {GroupWeatherScheduler} from '../src/group-weather-scheduler.mjs';
import {StargazingSubscriptions} from '../src/stargazing-subscriptions.mjs';
import {prepareHelpContent} from '../src/help-image.mjs';

const day='2026-12-21';
const hash=s=>createHash('sha256').update(s).digest('hex');
const image=marker=>({mimeType:'image/png',buffer:Buffer.alloc(16,marker)});
const gate=()=>{let open;const promise=new Promise(resolve=>open=resolve);return {open,promise};};
const report={date:day,image:image(2),score:0,grade:'不宜'};
const location={id:'amap-demo',name:'示例山顶',latitude:40.1,longitude:116.02};
async function fixture(t,{weather=false,generate,send,groups=1}={}){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'star-sub-'));
  await fs.mkdir(path.join(home,'.private'));
  const links=new OwnerChannels();
  await fs.writeFile(path.join(home,'.private','ordinary-owner.json'),JSON.stringify({
    version:1,ownerKey:hash('chat-scope-c2c:owner'),account:'10001',peer:'20002'}));
  await links.init(home);
  let at=Date.parse(day+'T07:25:00+08:00');
  let state={version:1,ownerId:'owner',paused:false,pauseReason:null,attempts:[],deliveries:[],incoming:[],lastDeliveryCode:null,
    allowedGroups:Array.from({length:groups},(_,i)=>({id:'g'+i,name:'群'+i,
      features:{...defaultGroupFeatures('white'),morningWeather:weather}})),grayGroups:[]};
  const sent=[],places=[],retries=[],calls=[];
  const makeCore=async()=>{
    const c=new BridgeCore({now:()=>at,loadState:async()=>state,saveState:async v=>{state=v;},ownerChannels:links,
      send:async req=>{sent.push(req);return send?send(req):{ok:true};}});
    await c.init();return c;
  };
  const core=await makeCore();
  const opts={home,core,now:()=>at,sleep:async ms=>{at+=ms;},
    locations:{resolve:async(q,o)=>{calls.push([q,o]);return location;}},
    worker:{generate:async(p,now)=>{places.push(p);return generate?generate(p,now):report;}},
    adapter:{status:()=>({state:'connected'})},runRetry:(ctx,work)=>{retries.push(ctx);return work();},
    morning:{create:async()=>({date:day,image:image(1)})}};
  const stars=new StargazingSubscriptions(opts);await stars.init();
  const service=new GroupMorningService({...opts,stars});
  t.after(async()=>{stars.close();await fs.rm(home,{recursive:true,force:true,maxRetries:3});});
  const targets=(await stars.status()).targets;
  const edit=async(index,enabled=true,where='')=>stars.configure({targetKey:targets[index].key,enabled,
    location:where,revision:(await stars.status()).revision});
  return {home,core,makeCore,stars,opts,targets,service,sent,places,retries,edit,calls,
    set:time=>{at=Date.parse(day+'T'+time+':00+08:00');}};
}

test('all targets start off; preview never subscribes, delivers, or consumes the scheduled claim',async t=>{
  const f=await fixture(t);
  assert.ok(f.targets.every(row=>!row.enabled&&row.time==='07:30'));
  assert.equal((await f.service.prepare()).code,'NO_MORNING_GROUPS');
  const targetKey=f.targets[2].key;
  const r=await f.stars.preview({targetKey,location:'某山顶'});
  assert.equal(r.score,0);assert.equal(r.place.name,location.name);
  assert.match(r.image,/^data:image\/png;base64,/);
  assert.deepEqual(f.calls,[['某山顶',{preferBest:true}]]);
  assert.ok((await f.stars.status()).targets.every(row=>!row.enabled));
  await assert.rejects(f.stars.configure({targetKey,revision:0,enabled:true,location:'',minimum:60}),/INVALID_INPUT/);
  assert.equal((await f.stars.configure({targetKey:'0'.repeat(64),revision:0,enabled:true,location:''})).code,'STAR_DENIED');
  assert.equal(f.sent.length,0);assert.equal(f.places.length,1);
});

test('prepare once, then weather before a separate zero-score image; duplicate and restart stay silent',async t=>{
  const f=await fixture(t,{weather:true,groups:2});
  await f.edit(2);await f.edit(3);
  await Promise.all([f.service.prepare(),f.service.prepare()]);
  assert.equal(f.places.length,1);assert.equal(f.sent.length,0);
  f.set('07:30');
  const [r]=await Promise.all([f.service.run(),f.service.run()]);
  assert.equal(r.sent,4);
  for(const group of ['g0','g1']){
    assert.deepEqual(f.sent.filter(x=>x.groupId===group).map(x=>x.image.buffer[0]),[1,2]);
  }
  assert.ok(f.sent.every(s=>s.text===''));
  await f.service.run();assert.equal(f.sent.length,4);
  f.stars.close();
  const core=await f.makeCore(),opts={...f.opts,core};
  const stars=new StargazingSubscriptions(opts);t.after(()=>stars.close());await stars.init();
  assert.equal((await stars.status()).targets.filter(t=>t.enabled).length,2);
  await new GroupMorningService({...opts,stars}).run();
  assert.equal(f.sent.length,4);assert.equal(f.places.length,1);
});

test('a slow chart never blocks weather, cancelling during rendering drops only the cancelled chart',async t=>{
  const hold=gate(),started=gate();
  const f=await fixture(t,{weather:true,generate:async()=>{started.open();await hold.promise;return report;}});
  await f.edit(2);
  const warm=f.service.prepare();await started.promise;
  f.set('07:30');const sending=f.service.run();
  for(let i=0;i<100&&!f.sent.length;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(f.sent[0].image.buffer[0],1);
  await f.edit(2,false);
  hold.open();await warm;await sending;
  assert.equal(f.sent.length,1);
});

test('custom time works even without morning weather, and a fixed site overrides the morning location',async t=>{
  const f=await fixture(t);
  const g=f.core.status().allowedGroups[0];
  assert.ok((await f.core.setGroupFeatures({groupKey:g.groupKey,enabled:true,features:g.features,
    morningSchedule:{time:'08:10',location:'北京',place:{id:'beijing',name:'北京',latitude:39.9,longitude:116.4}}})).ok);
  await f.edit(2,true,'某山顶');
  assert.deepEqual(await f.stars.help(g.groupKey),{time:'08:10',name:location.name});
  const scheduler=new GroupWeatherScheduler({...f.opts,stars:f.stars});t.after(()=>scheduler.close());
  f.set('07:30');await f.service.run();assert.equal(f.sent.length,0);
  f.set('08:05');await scheduler.tick();assert.equal(f.places[0].name,location.name);
  f.set('08:10');await scheduler.tick();await scheduler.tick();
  assert.deepEqual(f.sent.map(x=>x.groupId),['g0']);
  assert.equal(f.sent[0].image.buffer[0],2);
});

test('separate owner channels never inherit each other or a group subscription',async t=>{
  const f=await fixture(t);
  await f.edit(1);
  assert.equal(await f.stars.help(),null);
  const sub=await f.stars.help(undefined,f.targets[1].key);
  assert.deepEqual(sub,{name:'北京',time:'07:30'});
  const guide=prepareHelpContent({features:{weather:true},privateChat:true,subscriptions:{stars:sub}});
  assert.match(JSON.stringify(guide),/北京 · 观星指数/);
  f.set('07:30');await f.service.run();
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0].ownerChannel,'milky');
  assert.equal(f.sent[0].groupId,undefined);
});

test('cancellation, stale edits, removal, global pause and missed window never replay a card',async t=>{
  const f=await fixture(t);
  await f.edit(2);
  assert.equal((await f.stars.configure({targetKey:f.targets[2].key,revision:0,enabled:true,location:''})).code,'STAR_CONFLICT');
  await f.service.prepare();
  await f.core.setPaused(true);f.set('07:30');await f.service.run();
  await f.core.setPaused(false);await f.service.run();assert.equal(f.sent.length,0);
  const g=f.core.status().allowedGroups[0];
  await f.stars.forget(g.groupKey);assert.equal(await f.stars.help(g.groupKey),null);
  await f.core.setGroupFeatures({groupKey:g.groupKey,enabled:true,features:{...g.features,weather:false}});
  assert.equal((await f.edit(2)).code,'STAR_DENIED');
  f.set('07:40');assert.equal((await f.service.run()).code,'MORNING_NOT_DUE');
  assert.equal(f.sent.length,0);
});

test('generation retries are bounded across restarts; weather proceeds and owner gets only one sanitized notice',async t=>{
  const f=await fixture(t,{weather:true,generate:async()=>{throw Error('private upstream text');}});
  await f.edit(2);
  await f.service.prepare();f.set('07:30');
  const outcome=await f.service.run();
  assert.equal(outcome.ok,false);
  assert.equal(f.places.length,4);
  assert.deepEqual(f.retries.map(t=>[t.part,t.retry]),[['stars',1],['stars',2],['stars',3]]);
  assert.equal(f.sent[0].groupId,'g0');assert.equal(f.sent[0].image.buffer[0],1);
  assert.match(f.sent[1].text,/观星早报/);assert.doesNotMatch(f.sent[1].text,/private upstream/);
  f.stars.close();
  const stars=new StargazingSubscriptions(f.opts);t.after(()=>stars.close());
  await new GroupMorningService({...f.opts,stars}).run();
  assert.equal(f.sent.length,2);assert.equal(f.places.length,4);
});

test('unknown delivery is never replayed and one rejected group does not suppress another',async t=>{
  const f=await fixture(t,{groups:2,send:async req=>{
    if(req.groupId==='g0')throw Object.assign(Error(),{code:'QQ_SERVICE_UNAVAILABLE',messageAttempted:true});
    return {ok:true};
  }});
  await f.edit(2);await f.edit(3);f.set('07:30');
  const outcome=await f.service.run();
  assert.equal(outcome.groupFailures,1);assert.equal(outcome.sent,1);
  await f.service.run();
  assert.deepEqual(f.sent.map(r=>r.groupId),['g0','g1']);
});

test('admin-only endpoint exposes the same targets as the console, preview never saves or sends',async t=>{
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'star-http-'));
  const store={token:'a'.repeat(64),integrationToken:'b'.repeat(64),init:async()=>{},readCredentials:async()=>null,
    saveState:async()=>{},loadState:async()=>({version:1,ownerId:'owner',paused:false,pauseReason:null,attempts:[],
      deliveries:[],incoming:[],lastDeliveryCode:null,allowedGroups:[{id:'g0',name:'示例群',features:defaultGroupFeatures('white')}],grayGroups:[]})};
  const launches=[];
  const {createBridgeServer}=await import('../src/server.mjs');
  const app=await createBridgeServer({home,port:0,store,groupMorningNow:()=>Date.parse(day+'T07:25:00+08:00'),
    campusService:{status:async()=>({}),close(){}},adapterFactory:()=>({
      status:()=>({state:'connected'}),disconnect:async()=>{},send:async msg=>{launches.push(msg);return {ok:true};}})});
  t.after(async()=>{await app.close();await fs.rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:50});});
  app.stars.worker={generate:async()=>report};
  const port=await app.listen(),base='http://127.0.0.1:'+port;
  function api(path,body,token=store.token){
    return fetch(base+'/api/'+path,{method:body?'POST':'GET',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      ...(body?{body:JSON.stringify(body)}:{})});
  }
  const status=await (await api('status')).json();
  assert.equal((await fetch(base+'/stargazing.js')).status,200);
  assert.deepEqual(status.stars,await (await api('stars/status')).json());
  const {key:targetKey}=status.stars.targets.find(t=>t.scope==='group');
  assert.equal((await api('stars/status',null,store.integrationToken)).status,403);
  const edit={targetKey,enabled:true,revision:0,location:''};
  assert.equal((await api('stars/configure',edit,store.integrationToken)).status,403);
  assert.equal((await api('stars/configure',{...edit,time:'12:00'})).status,400);
  assert.equal((await (await api('stars/preview',{targetKey,location:''})).json()).score,0);
  assert.equal((await (await api('stars/status')).json()).revision,0);
  assert.ok((await (await api('stars/configure',edit)).json()).ok);
  assert.equal((await (await api('stars/status')).json()).targets[1].enabled,true);
  assert.equal(launches.length,0);
});

test('holiday follows the calendar and a saved rule is never carried across a removed group',async t=>{
  const f=await fixture(t);
  await f.edit(2);
  const holiday=new StargazingSubscriptions({...f.opts,now:()=>Date.parse('2026-10-01T07:25:00+08:00')});
  t.after(()=>holiday.close());
  assert.equal((await holiday.status()).targets[2].place.id,'tianjin');
  const g=f.core.status().allowedGroups[0];
  await f.stars.forget(g.groupKey);
  assert.equal((await f.stars.status()).targets[2].enabled,false);
});

test('a denial on weather skips only that recipient for the accompanying image',async t=>{
  const f=await fixture(t,{weather:true,groups:2,send:async r=>{
    if(r.groupId==='g0')throw Object.assign(Error(),{code:'QQ_TARGET_PERMISSION_DENIED',phase:'send',bizCode:40034105});
    return {ok:true};
  }});
  await f.edit(2);await f.edit(3);
  f.set('07:30');await f.service.run();
  assert.deepEqual(f.sent.map(x=>[x.groupId,x.image.buffer[0]]),[['g0',1],['g1',1],['g1',2]]);
});

const west={id:'west',name:'西山',latitude:40,longitude:115};
const east={id:'east',name:'东山',latitude:41,longitude:117};
const pair={location:west.name,place:west,secondLocation:east.name,secondPlace:east};
function starSample(p){
  const left=p.id===west.id,canvas=createCanvas(520,left?88:62),ctx=canvas.getContext('2d');
  ctx.fillStyle=left?'red':'blue';ctx.fillRect(10,0,500,canvas.height);
  return {...report,score:left?80:35,image:{mimeType:'image/png',buffer:canvas.toBuffer('image/png')}};
}
test('follow two weather locations in order, send only one per product and skip a replay',async t=>{
  const f=await fixture(t,{weather:true,generate:starSample});
  const g=f.core.status().allowedGroups[0];
  assert.ok((await f.core.setGroupFeatures({...g,morningSchedule:{...pair,time:'08:10'}})).ok);
  await f.edit(2);
  const core=await f.makeCore(),stars=new StargazingSubscriptions({...f.opts,core});
  await stars.init();t.after(()=>stars.close());
  assert.deepEqual(await stars.help(g.groupKey),{name:'西山、东山',time:'08:10'});
  const generated=[];
  const scheduler=new GroupWeatherScheduler({...f.opts,core,stars,morning:{create:async options=>{
    generated.push([options.fixedPlace,options.secondPlace]);
    return {date:day,image:image(1)};
  }}});
  t.after(()=>scheduler.close());
  f.set('08:05');await scheduler.tick();
  assert.equal(f.sent.length,0);
  f.set('08:10');await scheduler.tick();
  assert.deepEqual(generated,[[west,east]]);
  assert.deepEqual(f.places,[west,east]);
  assert.equal(f.sent.length,2);
  assert.equal(f.sent[0].image.buffer[0],1);
  const im=await loadImage(f.sent[1].image.buffer);
  assert.deepEqual([im.width,im.height],[1026,88]);
  const c=createCanvas(im.width,im.height).getContext('2d');
  c.drawImage(im,0,0);
  const pixel=(x,y)=>[...c.getImageData(x,y,1,1).data];
  assert.deepEqual(pixel(509,20),[255,0,0,255]);
  assert.deepEqual(pixel(516,20),[0,0,255,255]);
  assert.deepEqual(pixel(550,82),[10,27,43,255]);
  const replay=new GroupWeatherScheduler({...f.opts,core,stars});
  t.after(()=>replay.close());
  await replay.tick();assert.equal(f.sent.length,2);
});
test('independent pair preview, atomic save, restart and return to one point',async t=>{
  const f=await fixture(t,{generate:starSample});
  const targetKey=f.targets[2].key;
  f.opts.locations.resolve=async name=>name===west.name?west:east;
  const params={targetKey,location:west.name,secondLocation:east.name};
  const result=await f.stars.preview(params);
  assert.deepEqual(result.summaries.map(x=>x.score),[80,35]);
  assert.equal(f.sent.length,0);
  assert.equal((await f.stars.configure({...params,revision:0,enabled:true,secondLocation:'西山'})).code,'LOCATION_DUPLICATE');
  assert.ok((await f.stars.configure({...params,revision:0,enabled:true})).ok);
  const fresh=new StargazingSubscriptions(f.opts);t.after(()=>fresh.close());
  await fresh.init();
  assert.deepEqual((await fresh.status()).targets[2].secondPlace,east);
  assert.ok((await fresh.configure({targetKey,revision:1,enabled:true,location:'西山'})).ok);
  assert.equal((await fresh.status()).targets[2].secondPlace,undefined);
  await assert.rejects(fresh.preview({...params,location:''}),/INVALID_INPUT/);
});
test('two pairs with a shared first point keep separate observation forecasts',async t=>{
  const f=await fixture(t,{weather:true,groups:2,generate:starSample});
  f.opts.locations.resolve=async name=>name===west.name?west:east;
  await f.edit(2,true,west.name);
  assert.ok((await f.stars.configure({targetKey:f.targets[3].key,revision:1,enabled:true,location:west.name,secondLocation:east.name})).ok);
  await f.service.prepare();
  f.set('07:30');await f.service.run();
  assert.equal(f.sent.length,4);
  const widths=f.sent.filter(r=>r.image.buffer.length>16).map(r=>r.image.buffer.readUInt32BE(16)).sort((a,b)=>a-b);
  assert.deepEqual(widths,[520,1026]);
});
