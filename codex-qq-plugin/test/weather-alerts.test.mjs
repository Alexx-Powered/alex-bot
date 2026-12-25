import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {BridgeCore} from '../src/core.mjs';
import {WeatherAlertsService,WeatherAlertWorker} from '../src/weather-alerts.mjs';
import {defaultGroupFeatures} from '../src/group-features.mjs';
import {renderWeatherAlert,weatherAlertHeading} from '../src/weather-alert-image.mjs';
import {QQAdapter} from '../src/qq-adapter.mjs';
import {WeatherAlertDeliveryIndex} from '../src/weather-alert-delivery-index.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
const area={code:'110108',name:'北京市·海淀',province:'北京市',level:'district'};
const image={buffer:Buffer.alloc(16),mimeType:'image/png'};
const warning=(n=1)=>({id:'11010841600000_20261108003000',series:'11010841600000:p0007',fingerprint:hash('alert'+n),code:area.code,
  headline:'海淀区气象台发布大风蓝色预警',description:'预计未来6小时有大风，请注意防范。',title:'北京市海淀区发布大风蓝色预警',
  color:'蓝色',severity:1,issuer:'海淀区气象台',hazard:'大风',publishedAt:'2026-11-08T00:30:00+08:00',checkedAt:'2026-11-08T01:00:00+08:00',
  effective:'2026/11/08 02:00',level:'区县级',province:'北京市',matches:[{area,relation:'本地'}],provinceContext:[],change:n===1?'新增':'升级'});

async function setup({render=async()=>image,send}={}){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'alex-warnings-')),messages=[];let now=Date.parse('2026-11-08T01:00:00+08:00');
  let state={version:1,ownerId:'owner',paused:false,pauseReason:null,attempts:[],deliveries:[],incoming:[],lastDeliveryCode:null,
    allowedGroups:[{id:'group',name:'test group',enabled:true,features:{...defaultGroupFeatures('white'),chat:false}}],grayGroups:[]};
  let service,number=1,fetches=0,failed=false;
  const core=new BridgeCore({loadState:async()=>state,saveState:async s=>{state=structuredClone(s);},now:()=>now,
    send:send|| (async r=>{messages.push(r);return {ok:true};}),commandHandler:(t,c)=>service.handle(t,c)});
  await core.init();
  const worker={async run(p){if(p.action==='poll'){fetches++;return failed?{ok:false,code:'ALERT_SOURCE_UNAVAILABLE'}:{ok:true,schema:'weather.alerts.v1',alerts:[warning(number)],sourceCount:1,checkedAt:new Date(now).toISOString()};}
    return {ok:true,operation:p.query?.includes('关闭')?'disable':p.query==='/实时预警'?'list':'enable',area};},close(){}};
  service=new WeatherAlertsService({home,core,worker,adapter:{status:()=>({state:'connected'})},render,now:()=>now});
  const target=core.weatherAlertTargets()[0];
  return {home,core,service,worker,target,messages,get fetches(){return fetches;},advance:()=>{number++;now+=61000;},fail:()=>{failed=true;},
    async close(){service.close();await fs.rm(home,{recursive:true,force:true});}};
}

test('real Node → Python → LangChain resolves commands without model configuration',async()=>{
  const w=new WeatherAlertWorker();try{
    const r=await w.run({action:'command',query:'/开启实时预警 北京海淀'});assert.equal(r.ok,true);assert.equal(r.area.code,'110108');
    const list=await w.run({action:'search',query:'海淀'});assert.equal(list.suggestions[0].code,'110108');
  }finally{w.close();}
});
test('unsubscribed is idle, subscribe sends once, restart keeps dedup, then update sends once',async()=>{
  const a=await setup();try{
    assert.equal((await a.service.poll()).code,'ALERT_IDLE');assert.equal(a.fetches,0);
    await a.service.configure({targetKey:a.target.key,operation:'add',query:'北京海淀'});
    assert.equal((await a.service.poll()).sent,1);assert.equal((await a.service.poll()).sent,0);assert.equal(a.messages.length,1);
    const second=new WeatherAlertsService({home:a.home,core:a.core,adapter:{status:()=>({state:'connected'})},worker:a.worker,render:async()=>image});
    assert.equal((await second.poll()).sent,0);second.close();
    a.advance();assert.equal((await a.service.poll()).sent,1);assert.equal(a.messages.length,2);
  }finally{await a.close();}
});
test('source failure preserves existing dedup and reports unhealthy, no made-up all-clear',async()=>{
  const a=await setup();try{await a.service.configure({targetKey:a.target.key,operation:'add',query:'海淀'});await a.service.poll();a.fail();
    assert.equal((await a.service.poll()).ok,false);assert.equal(a.messages.length,1);assert.equal((await a.service.status()).health.lastCode,'ALERT_SOURCE_UNAVAILABLE');
  }finally{await a.close();}
});

const baseEvent={family:'p0007',station:'11000041600000',stage:'黄色',detail:'原始正文',relay:'8级风',stamp:100,until:200,low:null};
const edition=(n,fields={})=>({...warning(n),deliveryEvent:{...baseEvent,...fields},
  publishedAt:new Date((fields.stamp??baseEvent.stamp)*1000).toISOString()});

test('existing raw receipt seeds a target episode; relays stay silent through restart, closure and reissue still send',async()=>{
  const a=await setup();
  let service=a.service;
  try{
    await service.configure({targetKey:a.target.key,operation:'add',query:'海淀'});
    await service.poll(); // Old, raw-hash-only ledger.
    const poll=a.worker.run.bind(a.worker);
    const city={station:'11010841600000',detail:'本地正文',stamp:108,until:208};
    let alerts=[edition(2,city),edition(1)];
    a.worker.run=async p=>p.action==='poll'?{ok:true,schema:'weather.alerts.v1',alerts,sourceCount:alerts.length}:poll(p);
    assert.equal((await service.poll()).sent,0);
    const persisted=JSON.parse(await fs.readFile(path.join(a.home,'.private/weather-alerts.json'),'utf8'));
    assert.deepEqual(persisted.history.map(h=>h.state),['sent','covered']);
    assert.deepEqual(persisted.pending,{});
    service.close();
    service=new WeatherAlertsService({home:a.home,core:a.core,worker:a.worker,adapter:{status:()=>({state:'connected'})},render:async()=>image});
    assert.equal((await service.poll()).sent,0);
    alerts=[edition(3,{...city,stage:'解除黄色',stamp:120})];
    assert.equal((await service.poll()).sent,1);
    alerts=[edition(4,{...city,stamp:135})];
    assert.equal((await service.poll()).sent,1);
  }finally{service.close();await a.close();}
});

test('episode matching isolates targets, places and local storms, and keeps first validity and temperature as anchors',()=>{
  const index=new WeatherAlertDeliveryIndex([]);
  const plan=(fields={},codes=['320100'],target='group')=>{
    const event={...baseEvent,...fields};
    const decision=index.plan(target,{deliveryEvent:event,matches:codes.map(code=>({area:{code}}))});
    index.add(decision.observation);
    return decision.matches.map(m=>m.area.code);
  };
  const first={station:'32011141600000',low:[0,2],regional:true};
  const next={station:'32011641600000',low:[1,3],regional:true,stamp:105,until:205};
  assert.deepEqual(plan(first),['320100']);
  assert.deepEqual(plan(next,['320100','320116']),['320116']);
  assert.deepEqual(plan(next,['320100'],'other group'),['320100']);
  assert.deepEqual(plan({...next,station:'32011741600000',low:[2,4],stamp:110}),['320100']);
  assert.deepEqual(plan({...next,stamp:209,until:309}),['320100']);
  assert.deepEqual(plan({...next,stage:'橙色',stamp:215}),['320100']);
  assert.deepEqual(plan({...next,stage:'黄色',stamp:220}),['320100']);
  assert.deepEqual(plan({...next,detail:'风险变化',relay:'10级风',stamp:225}),['320100']);
  const local={family:'p0008',station:'32011141600000',regional:false};
  assert.deepEqual(plan(local),['320100']);
  assert.deepEqual(plan({...local,station:'32011641600000'}),['320100']);
});

test('an uncertain send covers relays; an explicit rejection or paused attempt does not',async()=>{
  for(const [code,deliveryState,expected] of [['QQ_SEND_TIMEOUT','uncertain',0],['QQ_TARGET_PERMISSION_DENIED','rejected',1],['PAUSED',undefined,1]]){
    const a=await setup();
    try{
      await a.service.configure({targetKey:a.target.key,operation:'add',query:'海淀'});
      let alerts=[edition(1)],calls=0;
      a.worker.run=async()=>({ok:true,schema:'weather.alerts.v1',alerts});
      a.core.notifyWeatherAlert=async()=>++calls===1?{ok:false,code,deliveryState}:{ok:true,code:'SENT'};
      await a.service.poll();
      alerts=[edition(2,{station:'11010841600000',stamp:112})];
      assert.equal((await a.service.poll()).sent,expected,code);
      assert.equal(calls,1+expected,code);
    }finally{await a.close();}
  }
});

test('a later relay cannot prolong an episode beyond the first outlook',()=>{
  const index=new WeatherAlertDeliveryIndex([]);
  for(const [station,stamp,until,expected] of [['110000',100,200,1],['110108',180,280,0],['110108',201,301,1]]){
    const result=index.plan('group',edition(1,{station:station+'41600000',stamp,until}));
    assert.equal(result.matches.length,expected);
    index.add(result.observation);
  }
});
test('persisted pre-send claim after crash is never automatically replayed',async()=>{
  const a=await setup();try{await a.service.configure({targetKey:a.target.key,operation:'add',query:'海淀'});
    const file=path.join(a.home,'.private/weather-alerts.json'),state=JSON.parse(await fs.readFile(file,'utf8'));
    state.history.push({key:hash(a.target.key+':'+warning().fingerprint),state:'claimed',at:Date.now()});await fs.writeFile(file,JSON.stringify(state));
    const restarted=new WeatherAlertsService({home:a.home,core:a.core,adapter:{status:()=>({state:'connected'})},worker:a.worker,render:async()=>image});
    try{assert.equal((await restarted.poll()).sent,0);assert.equal(a.messages.length,0);}finally{restarted.close();}
  }finally{await a.close();}
});
test('loss of chat permission while area resolves prevents subscription creation',async()=>{
  const a=await setup();try{const r=await a.service.configure({targetKey:a.target.key,operation:'add',query:'海淀',authorize:()=>false});
    assert.equal(r.code,'ALERT_TARGET_DENIED');assert.equal((await a.service.status()).targets[0].regions.length,0);
  }finally{await a.close();}
});
test('closing region during render cancels delivery and survives restart',async()=>{
  let release,entered;const gate=new Promise(r=>release=r),start=new Promise(r=>entered=r);
  const a=await setup({render:async()=>{entered();await gate;return image;}});try{
    await a.service.configure({targetKey:a.target.key,operation:'add',query:'海淀'});const poll=a.service.poll();await start;
    await a.service.configure({targetKey:a.target.key,operation:'toggle',code:area.code,enabled:false});release();await poll;
    assert.equal(a.messages.length,0);assert.equal((await a.service.status()).targets[0].regions[0].enabled,false);
  }finally{release();await a.close();}
});
test('current group command works with chat disabled and never changes owner subscriptions',async()=>{
  const a=await setup();try{const result=await a.core.handleMessage({kind:'group',groupId:'group',id:'message1',senderId:'member',text:'大肥鱼 /开启实时预警 北京海淀',replyTarget:{scope:'group',targetId:'group',msgId:'message1'}});
    assert.equal(result.code,'SENT');assert.equal(a.messages[0].groupId,'group');assert.match(a.messages[0].text,/已开启/);
    const s=await a.service.status();assert.equal(s.targets.find(t=>t.scope==='group').regions.length,1);assert.equal(s.targets.find(t=>t.scope==='c2c').regions.length,0);
  }finally{await a.close();}
});
test('invalid target cannot subscribe and forged alert permit cannot authorize sending',async()=>{
  const a=await setup();try{
    assert.equal((await a.service.configure({targetKey:'f'.repeat(64),operation:'add',query:'海淀'})).code,'ALERT_TARGET_DENIED');
    assert.equal(a.core.canDeliver({groupId:'group',proactiveGroup:true,requiredFeature:'weather',weatherAlertPermit:{current:()=>true}}),false);
  }finally{await a.close();}
});
test('one source request is shared across concurrent polls and conversations; only selected target gets image',async()=>{
  const a=await setup();try{const group=a.core.weatherAlertTargets().find(t=>t.scope==='group');await a.service.configure({targetKey:group.key,operation:'add',query:'海淀'});
    await Promise.all([a.service.poll(),a.service.poll()]);assert.equal(a.fetches,1);assert.equal(a.messages.length,1);assert.equal(a.messages[0].groupId,'group');
  }finally{await a.close();}
});
test('stale console revision is rejected, pause retains subscriptions and suppresses query',async()=>{
  const a=await setup();try{await a.service.configure({targetKey:a.target.key,operation:'add',query:'海淀'});
    assert.equal((await a.service.configure({targetKey:a.target.key,operation:'master',enabled:false,revision:0})).code,'ALERT_CONFIG_CHANGED');
    await a.core.setPaused(true);assert.equal((await a.service.poll()).code,'PAUSED');assert.equal(a.fetches,0);assert.equal((await a.service.status()).targets[0].enabled,true);
  }finally{await a.close();}
});
test('actual card produces valid PNG matching weather width',async()=>{
  const result=await renderWeatherAlert({...warning(),change:'升级',previousColor:'黄色',color:'橙色'});
  assert.equal(result.mimeType,'image/png');assert.deepEqual([...result.buffer.subarray(0,8)],[137,80,78,71,13,10,26,10]);assert.equal(result.buffer.readUInt32BE(16),1867);assert.ok(result.buffer.length<5*1024*1024);
});
test('a red bulletin includes the outdoor warning, while its lifting has the standard cleared layout',async()=>{
  const bulletin={...warning(),color:'红色',effective:'2026/11/08 00:30'};
  const red=await renderWeatherAlert(bulletin);
  const lifted=await renderWeatherAlert({...bulletin,cancelled:true,change:'解除'});
  const standard=await renderWeatherAlert({...bulletin,color:'黄色'});
  assert.equal(lifted.buffer.readUInt32BE(20),standard.buffer.readUInt32BE(20));
  assert.ok(red.buffer.readUInt32BE(20)>lifted.buffer.readUInt32BE(20));
});
test('a cancellation names the warning and turns deep green only once effective',async()=>{
  async function header(fields){
    const card=await renderWeatherAlert({...warning(),...fields});
    const image=await loadImage(card.buffer);
    const c=createCanvas(1,1).getContext('2d');
    // Check the level behind the text. The right half now depicts the actual hazard.
    c.drawImage(image,Math.round(image.width*.18),Math.round(image.width*.25),1,1,0,0,1,1);
    return [...c.getImageData(0,0,1,1).data].slice(0,3);
  }
  const yellow={color:'黄色'},end={...warning(),cancelled:true,change:'解除',effective:'2026/11/08 01:00'};
  const active=await header(yellow),cleared=await header({...end,...yellow});
  assert.notDeepEqual(cleared,active);
  assert.ok(cleared[1]>cleared[0]+40 && cleared[1]>cleared[2] && cleared[1]<168,
    'the effective cancellation uses the dark teal header');
  assert.ok(active[0]>225 && active[1]>165 && active[2]<185,'yellow must retain its warm warning colour');
  assert.deepEqual(await header({...end,color:'红色'}),cleared);
  const scheduled={...end,effective:'2026-11-08T02:00:00+08:00'};
  const pendingColor=await header({...scheduled,...yellow});
  assert.notDeepEqual(pendingColor,active);
  assert.notDeepEqual(pendingColor,cleared);
  assert.ok(pendingColor[2]>pendingColor[0] && pendingColor[2]-pendingColor[1]<40);
  for(const color of ['橙色','红色','蓝色']){
    assert.deepEqual(await header({...scheduled,color}),pendingColor);
    assert.notDeepEqual(await header({color}),pendingColor);
    assert.deepEqual(await header({...scheduled,color,checkedAt:scheduled.effective}),cleared);
  }
  assert.deepEqual(weatherAlertHeading({...end,...yellow}),{title:'大风预警已解除',label:'11/08 01:00 · 原黄色预警',cleared:true});
  assert.equal(weatherAlertHeading({...end,hazard:'暴雨',color:'未分色',previousColor:'红色'}).label,'11/08 01:00 · 原红色预警');
  assert.equal(weatherAlertHeading({...end,color:'未分色'}).label,'11/08 01:00 · 解除通知');
  const pending=weatherAlertHeading({...end,effective:'2026-11-08T02:00:00+08:00'});
  assert.equal(pending.cleared,false);assert.equal(pending.title,'大风预警即将解除');
  const tj={...scheduled,hazard:'重污染天气',color:'橙色',checkedAt:'2026-12-24T19:26:08+08:00',effective:'2026-12-25T08:00:00+08:00'};
  assert.equal(weatherAlertHeading(tj).label,'12/25 08:00 起解除 · 此前橙色预警仍有效');
  assert.equal(weatherAlertHeading({...tj,checkedAt:'2026-12-25T00:00:00Z'}).cleared,true);
  assert.equal(weatherAlertHeading({...tj,checkedAt:'2026-12-24T23:59:59Z'}).cleared,false);
  assert.match(weatherAlertHeading({...tj,liftTimePending:true}).label,/时间待确认/);
});
test('QQ adapter rechecks subscription after media upload and suppresses closed subscription',async()=>{
  let check=true,posted=0;const handlers=new Map();const bot={on:(n,f)=>handlers.set(n,f),start:()=>new Promise(()=>{}),stop(){},
    api:{post:async()=>{check=false;return {file_info:'file'};}},send:async()=>{posted++;}};
  const adapter=new QQAdapter({createBot:()=>bot,canSend:({weatherAlertPermit})=>weatherAlertPermit?.current()===true});
  await adapter.connect({appId:'123',appSecret:'offline'});await handlers.get('ready')({});
  try{await assert.rejects(adapter.send({ownerId:'owner',text:'',image:await renderWeatherAlert(warning()),weatherAlertPermit:{current:()=>check}}),/QQ_SEND_CANCELLED/);assert.equal(posted,0);}finally{await adapter.disconnect();}
});

test('partial source failure retains previous and pending, recovery stays deduplicated',async()=>{
  const a=await setup();try{
    await a.service.configure({targetKey:a.target.key,operation:'add',query:'海淀'});
    const original=a.worker.run.bind(a.worker);await a.service.poll();
    a.worker.run=async p=>p.action==='poll'?{ok:true,schema:'weather.alerts.v1',alerts:[],checkedAt:new Date().toISOString(),sourceCount:0,sourceFailures:['cma']}:original(p);
    await a.service.poll();
    assert.equal((await a.service.status()).health.lastCode,'ALERT_SOURCE_PARTIAL');
    const state=JSON.parse(await fs.readFile(path.join(a.home,'.private/weather-alerts.json'),'utf8'));
    assert.equal(state.previous.length,1);assert.equal(state.history.length,1);
    a.worker.run=original;assert.equal((await a.service.poll()).sent,0);assert.equal(a.messages.length,1);
  }finally{await a.close();}
});


test('partial preview cannot misreport no warnings',async()=>{
  const a=await setup();try{
    a.worker.run=async()=>({ok:true,schema:'weather.alerts.v1',alerts:[],sourceFailures:['beijing_air']});
    const result=await a.service.preview('110108');assert.equal(result.ok,false);assert.equal(result.code,'ALERT_SOURCE_PARTIAL');assert.equal(a.messages.length,0);
  }finally{await a.close();}
});
