import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {BridgeCore} from '../src/core.mjs';
import {GroupConnections} from '../src/group-connections.mjs';
import {OwnerChannels} from '../src/owner-channels.mjs';
import {GlowService} from '../src/glow.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const valid={version:1,ownerKey:hash('chat-scope-c2c:OWNER'),account:'10001',peer:'20002'};
const png={mimeType:'image/png',buffer:Buffer.from('89504e470d0a1a0a','hex')};
async function fixture(t,link=valid){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'owner-qq-'));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const privateDir=path.join(home,'.private');
  await fs.mkdir(privateDir);
  if(link)await fs.writeFile(path.join(privateDir,'ordinary-owner.json'),JSON.stringify(link));
  let state={version:1,ownerId:'OWNER',paused:false,pauseReason:null,attempts:[],deliveries:[],incoming:[],
    lastDeliveryCode:null,allowedGroups:[],grayGroups:[]};
  let now=Date.now();
  const sent=[],frames=[],pending=[],contexts=[];
  const official={status:()=>({state:'connected'}),send:async request=>{sent.push(request);return {ok:true};}};
  const f={home,sent,frames,pending,contexts,official,step:ms=>{now+=ms;}};
  f.init=async()=>{
    const ownerChannels=new OwnerChannels();await ownerChannels.init(home);
    const core=new BridgeCore({loadState:async()=>structuredClone(state),saveState:async next=>{state=next;},
      now:()=>now,ownerChannels,send:request=>router.send(request),
      commandHandler:async(text,ctx)=>{
        contexts.push(ctx);
        if(text==='remind')return {text:await ctx.applySchedule({action:'create',
          row:{body:'test',due:now+60000,kind:'reminder',frequency:'once'}})};
        if(text==='photo')return {text:'ignored',image:png};
        return {text:'reply '+text};
      }});
    await core.init();
    const router=new GroupConnections({core,official,now:()=>now,onMessage:(...args)=>{
      const p=core.handleMessage(...args);pending.push(p);return p;
    }});
    router.socket={readyState:1,send:raw=>{
      const frame=JSON.parse(raw);frames.push(frame);
      if(frame.type.startsWith('deliver'))queueMicrotask(()=>router.receive({
        type:'receipt',request:frame.request,outcome:f.outcome??'accepted',seq:'9007199254740997'}));
    }};
    f.core=core;f.router=router;
    f.roster=(account='10001')=>router.receive({type:'roster',account,groups:[{number:'20002',name:'同号群'}]});
    f.roster();
    f.dm=(text,seq='12',override={})=>{
      const n=pending.length;
      router.receive({type:'friend',sender:'20002',peer:'20002',account:'10001',at:now,text,seq,...override});
      return pending[n];
    };
    f.bot=(text,id='12')=>core.handleMessage({kind:'c2c',senderId:'OWNER',id,text,
      replyTarget:{scope:'c2c',msgId:id,targetId:'OWNER'}},now+300000);
  };
  f.private=()=>frames.filter(f=>f.type==='deliver_friend');
  await f.init();return f;
}

test('private replies follow the originating account, with independent context and persistent replay protection',async t=>{
  const f=await fixture(t);
  assert.equal(f.frames[0].ownerPeer,'20002');
  assert.deepEqual(f.router.summary().ownerPrivate,{online:true,official:true,milky:false});
  assert.equal((await f.dm('photo')).code,'SENT');
  assert.equal(f.private()[0].peer,'20002');
  assert.equal(f.private()[0].parts[0].type,'image');
  assert.equal(f.sent.length,0);
  assert.equal((await f.bot('hello')).code,'SENT');
  assert.equal(f.sent[0].ownerId,'OWNER');
  const [primary,secondary]=f.core.weatherAlertTargets();
  assert.equal(f.contexts[0].scopeKey,secondary.key);
  assert.equal(f.contexts[1].scopeKey,primary.key);
  assert.notEqual(f.contexts[0].sessionKey,f.contexts[1].sessionKey);
  assert.equal(f.dm('photo'),undefined);
  await f.init();
  assert.equal((await f.dm('photo')).code,'DUPLICATE');
  assert.equal(f.private().length,1);
  assert.equal(f.frames.some(v=>v.type==='deliver'),false);
});

test('only the pinned pair can invoke owner commands, losing the route cannot redirect a reply',async t=>{
  const f=await fixture(t);
  for(const values of [{account:'222'},{sender:'222'},{peer:'333'},{sender:'10001'},{seq:'0'},{at:1}]){
    assert.equal(f.dm('/pause','9',values),undefined);
  }
  assert.equal((await f.core.handleMessage({kind:'c2c',senderId:'OWNER',id:'fake',text:'/pause'},
    Date.now()+10000,'milky')).code,'SENDER_DENIED');
  assert.ok(f.core.sendingEnabled());
  f.roster('30003');assert.equal(f.frames.at(-1).ownerPeer,undefined);
  assert.equal(f.dm('other'),undefined);
  assert.equal(f.router.privateOnline(),false);
  f.roster();
  const job=f.dm('/ping');f.roster('30003');assert.equal((await job).ok,false);
  assert.equal(f.sent.length,0);
  assert.equal(f.private().length,0);
  f.roster();assert.equal((await f.dm('/pause','25')).code,'PAUSED');
  assert.equal(f.dm('blocked','26'),undefined);
  assert.equal((await f.core.notify({text:'no',idempotencyKey:'blocked'})).code,'PAUSED');
});

test('missing link or changed official identity leaves ordinary owner access disabled',async t=>{
  for(const cfg of [null,{...valid,ownerKey:hash('changed')},{...valid,peer:valid.account}]){
    const f=await fixture(t,cfg);
    assert.equal(f.frames[0].ownerPeer,undefined);
    assert.equal(f.dm('bad'),undefined);
    assert.equal(f.core.weatherAlertTargets().length,1);
    assert.equal(f.router.summary().ownerPrivate,undefined);
    assert.ok((await f.bot('/ping')).ok);
  }
});

test('separate owner notice subscriptions survive restart, with no automatic fallback and a single incident path',async t=>{
  const f=await fixture(t);
  const note=idempotencyKey=>f.core.notify({idempotencyKey,text:'通知',ownerChannel:'milky',peer:'888'});
  const prefs=(official,milky)=>f.core.configureOwnerNotifications({official,milky});
  assert.ok((await note('official')).ok);
  assert.equal(f.sent.length,1);assert.equal(f.private().length,0);
  assert.equal((await f.core.configureOwnerNotifications({official:false,milky:true,peer:'999'})).ok,false);
  assert.ok((await prefs(false,true)).ok);await f.init();
  assert.deepEqual(f.core.ownerPreferences(),{official:false,milky:true});
  assert.ok((await note('ordinary')).ok);
  assert.equal(f.private().length,1);assert.equal(f.sent.length,1);
  assert.ok((await f.core.notifyOfficialOwner({text:'故障',idempotencyKey:'fault'})).ok);
  assert.equal(f.sent.length,2);assert.equal(f.private().length,1);
  assert.equal((await note('over-limit')).code,'RATE_LIMIT_MINUTE');
  f.step(61000);f.roster();
  f.outcome='unknown';
  assert.equal((await note('uncertain')).code,'DELIVERY_UNCERTAIN');
  assert.equal((await note('uncertain')).code,'DUPLICATE');assert.equal(f.sent.length,2);
  f.outcome='accepted';await prefs(true,true);
  assert.ok((await note('both')).ok);assert.equal((await note('both')).code,'DUPLICATE');
  assert.equal(f.sent.length,3);assert.equal(f.private().length,3);
  f.step(61000);f.roster();
  await prefs(false,false);
  assert.equal((await note('none')).code,'NOT_SUBSCRIBED');
  assert.ok((await f.dm('/ping')).ok);assert.ok((await f.bot('/ping')).ok);
});

test('weather and sunset permissions select a single target even with both general switches off',async t=>{
  const f=await fixture(t);
  const [bot,qq]=f.core.weatherAlertTargets();
  await f.core.configureOwnerNotifications({official:false,milky:false});
  const send=(targetKey,id)=>f.core.notifyWeatherAlert({targetKey,image:png,idempotencyKey:id,authorize:()=>true});
  assert.equal((await send(hash('outsider'),'no')).code,'ALERT_TARGET_DENIED');
  assert.ok((await send(bot.key,'weather:official')).ok);
  assert.ok((await send(qq.key,'weather:milky')).ok);
  assert.equal(f.sent.length,1);assert.equal(f.private().length,1);
  assert.equal((await send(qq.key,'weather:milky')).code,'DUPLICATE');
  const glow=new GlowService({home:f.home,core:f.core,adapter:f.official});
  t.after(()=>glow.close());
  const view=await glow.status();
  assert.deepEqual(view.targets.map(t=>t.key),[bot.key,qq.key]);
  assert.deepEqual(await glow.helpSubscriptions(undefined,qq.key),{});
});

test('a reminder belongs to the private channel that created it',async t=>{
  const f=await fixture(t);
  await f.dm('remind');
  await f.bot('hi');
  assert.equal(f.contexts[1].scheduledTasks.length,0);
  f.step(61000);f.roster();
  await f.core.deliverScheduledTasks((r,c)=>!r&&c==='milky');
  assert.equal(f.private().length,2);
  assert.match(f.private().at(-1).parts[0].text,/提醒/);
  assert.equal(f.sent.length,1);
});
