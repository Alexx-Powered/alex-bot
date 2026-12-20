import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {OrdinaryDeliveryHealth} from '../src/ordinary-delivery-health.mjs';
import {OrdinaryQQControl} from '../src/ordinary-qq-control.mjs';
import {GroupConnections} from '../src/group-connections.mjs';
import {BridgeCore} from '../src/core.mjs';

async function setup(t){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'ordinary-health-'));
  await fs.mkdir(path.join(home,'.private'));
  let state={version:1,ownerId:'OWNER',paused:false,pauseReason:null,attempts:[],deliveries:[],incoming:[],
    lastDeliveryCode:null,allowedGroups:[{id:'OPENID_A',name:'测试群'}],grayGroups:[]};
  const sent=[],frames=[],received=[];
  const official={status:()=>({state:'connected'}),send:async request=>{sent.push(request);return {ok:true};}};
  const core=new BridgeCore({loadState:async()=>structuredClone(state),saveState:async next=>{state=next;},
    send:request=>router.send(request)});
  await core.init();
  const router=new GroupConnections({core,official,onMessage:(...args)=>{
    const pending=core.handleMessage(...args);received.push(pending);return pending;
  }});
  const roster=()=>router.receive({type:'roster',account:'111',groups:[{number:'222',name:'测试群'}]});
  router.socket={readyState:1,send:raw=>{const f=JSON.parse(raw);if(f.type==='deliver')frames.push(f);}};
  const restart=async(options={})=>{
    await router.deliveryHealth?.close();
    const h=new OrdinaryDeliveryHealth({home,core,official,...options});
    await h.init();router.deliveryHealth=h;roster();return h;
  };
  t.after(async()=>{await router.deliveryHealth?.close();await fs.rm(home,{recursive:true,force:true});});
  const h=await restart();
  const key=core.groupRoutes()[0].key;
  await core.linkGroupRoute(key,'111','222','测试群');
  await core.selectGroupRoute({groupKey:key,channel:'milky',revision:1},()=>true);
  const features=core.status().allowedGroups[0].features;
  assert.ok((await core.setGroupFeatures({groupKey:key,enabled:true,features:{...features,morningWeather:true}})).ok);
  const receipt=(outcome,extra={})=>router.receive({type:'receipt',request:frames.at(-1).request,outcome,...extra});
  const morning=()=>router.send({groupId:'OPENID_A',proactiveGroup:true,requiredFeature:'morningWeather',
    text:'天气',image:{buffer:Buffer.from('89504e470d0a1a0a','hex'),mimeType:'image/png'}});
  return {core,router,official,sent,frames,received,h,restart,roster,receipt,morning};
}
async function until(check){
  for(let i=0;i<250&&!check();i++)await delay(10);
  assert.ok(check());
}

test('group reply and scheduled media share one official private incident, even across a restart',async t=>{
  const {router,h,roster,received,sent,frames,restart,morning,receipt}=await setup(t);
  assert.equal(h.view().send,'unverified');
  router.receive({type:'message',account:'111',peer:'222',sender:'777',seq:'9001',at:Date.now(),
    text:'/ping',mentioned:true});
  await until(()=>frames.length===1);
  receipt('rejected',{reason:'signature',retcode:-1});
  await Promise.all(received);
  await until(()=>h.view().notice==='sent');
  assert.equal(sent[0].ownerId,'OWNER');assert.equal(sent[0].groupId,undefined);
  assert.match(sent[0].text,/普通 QQ 发送异常.*北京时间.*\n签名服务暂不可用/);
  assert.doesNotMatch(sent[0].text,/测试群|777|ping/);
  roster();roster();
  assert.equal(router.summary().online,true);
  assert.equal(router.summary().health.send,'signature');assert.ok(h.view().receivedAt);
  const next=await restart();
  const p=morning();receipt('rejected',{reason:'signature'});
  await assert.rejects(p,{code:'QQ_SEND_REJECTED'});
  assert.equal(next.view().failures,2);assert.equal(sent.length,1);
  const recovery=morning();receipt('accepted',{seq:'37'});await recovery;
  assert.equal(next.view().send,'accepted');assert.equal(next.view().failures,0);
  const again=morning();receipt('unknown');await assert.rejects(again,{code:'QQ_SERVICE_UNAVAILABLE'});
  await until(()=>sent.length===2);
  assert.equal(next.view().send,'uncertain');
  assert.equal(frames.length,4);
});

test('cancel, old account, uncorrelated receipt and official traffic cannot create an ordinary incident',async t=>{
  const {h,router,sent,morning,receipt}=await setup(t);
  const p=morning();receipt('cancelled');await assert.rejects(p,{code:'QQ_SEND_CANCELLED'});
  receipt('rejected',{reason:'signature'});
  const retired=h.capture();h.attach('444');retired('rejected');retired('accepted');
  assert.equal(h.view().send,'unverified');assert.equal(sent.length,0);
  await router.send({ownerId:'OWNER',text:'official'});
  assert.equal(h.view().lastSuccessAt,null);
});

test('owner pause, offline, reconnect and uncertain official receipt do not bypass or repeat an alert',async t=>{
  const {h,core,sent,official,restart}=await setup(t);
  await core.setPaused(true);h.capture()('signature');await h.flush();
  assert.equal(h.view().notice,'waiting');assert.equal(sent.length,0);
  const next=await restart();
  official.status=()=>({state:'disconnected'});await core.setPaused(false);await next.flush();
  assert.equal(sent.length,0);
  official.status=()=>({state:'connected'});await next.flush();
  assert.equal(next.view().notice,'sent');assert.equal(sent.length,1);
  next.capture()('accepted');
  core.notifyOfficialOwner=async input=>{sent.push(input);return {ok:false,code:'DELIVERY_UNCERTAIN'};};
  next.capture()('unavailable');
  await until(()=>next.view().notice==='uncertain');
  const last=await restart();
  last.capture()('signature');await last.flush();assert.equal(sent.length,2);
});

test('gateway startup and historical evidence never fabricate a success or send a historical DM',async t=>{
  const {h,sent,restart}=await setup(t);
  const now=Date.now();
  const snapshot={started:now-90000,failureAt:now-85000,failureCode:'signature',successAt:now-62000};
  const control=new OrdinaryQQControl({call:async op=>{
    assert.equal(op,'evidence');return {...snapshot,gatewayStarted:snapshot.started,secret:'private'};
  }});
  assert.deepEqual(await control.evidence(),snapshot);
  h.seed(await control.evidence());assert.equal(h.view().send,'accepted');
  assert.equal(h.view().lastFailureCode,'signature');
  const next=await restart();
  next.seed({...snapshot,started:now-50000});
  assert.equal(next.view().send,'unverified');
  next.seed({...snapshot,started:now-50000,failureAt:now-9000});
  assert.equal(next.view().send,'signature');assert.equal(sent.length,0);
  next.seed({...snapshot,successAt:now+60000});assert.equal(next.view().send,'signature');
  assert.equal(next.view().notice,null);
});

test('pre-submit quota deferral uses a stable key and only a correlated gateway error refines rejection',async t=>{
  const {restart,core}=await setup(t);
  const now=Date.now(),calls=[];
  const h=await restart({now:()=>now,inspect:async()=>({failureAt:now-8,failureCode:'signature'})});
  core.notifyOfficialOwner=async value=>{calls.push(value);return calls.length===1?{code:'RATE_LIMIT_MINUTE'}:{ok:true};};
  h.capture()('rejected');
  await until(()=>calls.length===1);
  await until(()=>h.view().notice==='waiting');
  for(let i=0;i<30&&h.view().notice!=='sent';i++){await delay(8);await h.flush();}
  assert.equal(calls.length,2);
  assert.equal(calls[0].idempotencyKey,calls[1].idempotencyKey);
  assert.match(calls[1].text,/签名服务暂不可用/);assert.equal(h.view().send,'signature');
});
