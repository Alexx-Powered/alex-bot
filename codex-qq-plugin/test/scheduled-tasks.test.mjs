import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PrivateStore} from '../src/storage.mjs';
import {BridgeCore} from '../src/core.mjs';
import {ConversationAgent} from '../src/conversation-agent.mjs';
import {PythonAgentWorker} from '../src/python-agent.mjs';
import {defaultGroupFeatures} from '../src/group-features.mjs';

function fixture(handler,state,sendOverride){
  let clock=Date.now();
  const sent=[],snapshots=[];
  const core=new BridgeCore({now:()=>clock,loadState:async()=>state??{
    version:1,ownerId:'owner',paused:false,attempts:[],deliveries:[],incoming:[],
    allowedGroups:[{id:'A',name:'甲群',features:{...defaultGroupFeatures('white'),scheduledTasks:true}},
      {id:'B',name:'乙群',features:{...defaultGroupFeatures('white'),scheduledTasks:true}}]},
    saveState:async next=>{state=structuredClone(next);snapshots.push(state);},
    send:async request=>{sent.push(request);return sendOverride?.(request)??{ok:true};},
    commandHandler:handler,limits:{minuteAttempts:30}});
  let id=0;
  const ask=(text,groupId,senderId=groupId?'member':'owner',msgId='msg-'+(++id))=>core.handleMessage({
    kind:groupId?'group':'c2c',groupId,id:msgId,text,senderId,mentioned:true,
    replyTarget:{scope:groupId?'group':'c2c',msgId,targetId:groupId??senderId}});
  return {core,ask,sent,snapshots,state:()=>state,advance:ms=>{clock+=ms;},setClock:value=>{clock=value;}};
}

test('spoken CRUD crosses the real Node/Python LangChain boundary and dispatches the edited reminder once',async t=>{
  const home=await mkdtemp(join(tmpdir(),'qq-schedule-'));
  const worker=new PythonAgentWorker({home,workerPath:fileURLToPath(new URL('./fixtures/schedule-worker.py',import.meta.url))});
  t.after(async()=>{worker.close();await rm(home,{recursive:true,force:true,maxRetries:12,retryDelay:100});});
  const agent=new ConversationAgent({worker,configStore:{read:async()=>({enabled:true,model:'deepseek-flash',apiKey:'offline-fixture',baseURL:'https://api.deepseek.com'})},
    policyLoader:async()=>({enabled:false,topics:[],maxChars:300,instructions:''}),modelBudget:{acquire:async()=>({ok:true})}});
  const f=fixture((text,ctx)=>agent.handle(text,ctx));await f.core.init();
  const ask=async text=>{assert.equal((await f.ask(text)).code,'SENT');return f.sent.at(-1).text;};
  assert.match(await ask('十分钟后提醒我交作业'),/已新增单次提醒/);
  assert.match(await ask('五分钟后在这里发一句会议开始'),/已新增单次消息/);
  const all=await ask('我都有哪些定时任务？');
  assert.match(all,/提醒 交作业/);assert.match(all,/消息 会议开始/);
  assert.match(await ask('把交作业那条改到半个小时后'),/已修改单次提醒/);
  assert.match(await ask('取消那条会议消息'),/已删除/);
  assert.doesNotMatch(await ask('现在还有哪些安排？'),/会议/);
  const due=f.state().scheduledTasks[0].due;
  f.setClock(due-1);await f.core.deliverScheduledTasks(()=>true);
  assert.equal(f.sent.length,6);
  f.setClock(due);await Promise.all([f.core.deliverScheduledTasks(()=>true),f.core.deliverScheduledTasks(()=>true)]);
  assert.equal(f.sent.length,7);assert.equal(f.sent.at(-1).text,'提醒：交作业');
  assert.equal(f.state().scheduledTasks.length,0);
});

const due=Date.UTC(2031,0,1);
const create=(body='开会',frequency='once')=>({action:'create',row:{body,frequency,kind:'message',due}});
test('group delivery stays in the originating group and member, honors pause and connection, and survives reboot',async()=>{
  let view;
  const handler=async (text,ctx)=>{
    view=ctx.scheduledTasks;
    return {text:text==='安排'?await ctx.applySchedule(create()):'查看'};
  };
  const f=fixture(handler);await f.core.init();f.setClock(due-60000);
  await f.ask('安排','A','first','evt');
  assert.equal((await f.ask('安排','A','first','evt')).code,'DUPLICATE');
  await f.ask('看看','A','other');assert.deepEqual(view,[]);
  await f.ask('看看','B','first');assert.deepEqual(view,[]);
  await f.ask('看看','A','first');assert.equal(view.length,1);
  const restart=fixture(handler,f.state());await restart.core.init();restart.setClock(due);
  await restart.core.setPaused(true);await restart.core.deliverScheduledTasks(()=>true);
  await restart.core.setPaused(false);await restart.core.deliverScheduledTasks(()=>false);
  assert.equal(restart.state().scheduledTasks.length,1);assert.equal(restart.sent.length,0);
  await restart.core.deliverScheduledTasks(()=>true);
  assert.equal(restart.sent.length,1);assert.equal(restart.sent[0].groupId,'A');
  assert.equal(restart.sent[0].proactiveGroup,true);assert.equal(restart.sent[0].text,'开会');
  const reservation=restart.snapshots.find(s=>s.deliveries.at(-1)?.state==='inFlight'&&!s.scheduledTasks.length);
  assert.ok(reservation);
  const crash=fixture(handler,reservation);await crash.core.init();await crash.core.setPaused(false);
  await crash.core.deliverScheduledTasks(()=>true);assert.equal(crash.sent.length,0);
});

test('native reminder follows its event member through edit and restart; list and acknowledgements stay quiet',async()=>{
  for (const self of [false,true]) {
    const f=fixture(async (text,ctx)=>{
      assert.doesNotMatch(JSON.stringify(ctx.scheduledTasks),/RECIPIENT|AUTHOR/);
      const row={kind:'reminder',frequency:'once',body:'交作业',due};
      return {text:await ctx.applySchedule(text==='改到明天'?
        {action:'edit',id:ctx.scheduledTasks[0].id,row:{...row,due:due+60000}}:{action:'create',row})};
    });
    await f.core.init(); f.setClock(due-600000);
    await f.core.handleMessage({kind:'group',groupId:'A',id:'one',senderId:'AUTHOR',mentioned:true,
      text:self?'十分钟后提醒我交作业':'十分钟后提醒 〔所选群成员〕 交作业',mentionedMembers:self?[]:['RECIPIENT'],
      replyTarget:{scope:'group',targetId:'A',msgId:'one'}});
    await f.ask('改到明天','A','AUTHOR');
    assert.equal(f.sent.length,2); assert.ok(f.sent.every(row=>!row.mention));
    const restarted=fixture(undefined,f.state()); await restarted.core.init();
    restarted.setClock(due+60000); await restarted.core.deliverScheduledTasks(()=>true);
    assert.equal(restarted.sent.length,1);
    assert.equal(restarted.sent[0].groupId,'A');
    assert.deepEqual(restarted.sent[0].mention,{channel:'official',memberId:self?'AUTHOR':'RECIPIENT'});
  }
});

test('typed nicknames, everyone and multiple selected members cannot create a targeted reminder',async()=>{
  const f=fixture(async(_,ctx)=>({text:await ctx.applySchedule({action:'create',audience:'mentioned',
    row:{kind:'reminder',frequency:'once',body:'交作业',due}})}));
  await f.core.init(); f.setClock(due-60000);
  for(const [i,members] of [[],[null],['all'],['A','B']].entries()){
    const id='invalid-'+i;
    await f.core.handleMessage({kind:'group',groupId:'A',id,senderId:'AUTHOR',mentioned:true,
      text:'提醒 @xxx 交作业',mentionedMembers:members,replyTarget:{scope:'group',targetId:'A',msgId:id}});
    assert.match(f.sent.at(-1).text,/实际 @ 一位/);
  }
  assert.equal(f.state().scheduledTasks?.length??0,0);
});

test('on-disk opt-in preserves the previous group feature shape and round-trips through PrivateStore',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'qq-schedule-storage-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:12,retryDelay:100}));
  const store=new PrivateStore(dir);
  await mkdir(join(dir,'.private'));
  const features={...defaultGroupFeatures('white'),scheduledTasks:true};
  await store.saveState({allowedGroups:[{id:'A',features}],scheduledTasks:[]});
  const disk=JSON.parse(await readFile(join(dir,'.private','state.json'),'utf8'));
  assert.equal('scheduledTasks' in disk.allowedGroups[0].features,false);
  assert.deepEqual(disk.scheduledTaskGroups,['A']);
  assert.equal((await store.loadState()).allowedGroups[0].features.scheduledTasks,true);
});

test('recurring schedule catches up once and remains on its original Beijing clock',async()=>{
  for(const [frequency,days] of [['daily',1],['weekly',7]]){
    const f=fixture(async(_,ctx)=>({text:await ctx.applySchedule(create('检查日历',frequency))}));
    await f.core.init();f.setClock(due-60000);await f.ask('安排');
    f.setClock(due+days*86400000*3+1);await f.core.deliverScheduledTasks(()=>true);
    assert.equal(f.state().scheduledTasks[0].due,due+4*days*86400000);
    await f.core.deliverScheduledTasks(()=>true);assert.equal(f.sent.length,2);
  }
});

test('removing group or disabling its feature clears only that group; old settings requests retain the switch',async()=>{
  for(const op of ['remove','disable']){
    const f=fixture(async(_,ctx)=>({text:await ctx.applySchedule(create())}));
    await f.core.init();f.setClock(due-60000);await f.ask('安排','A');await f.ask('安排','B');
    const key=f.core.groupRoutes().find(row=>row.id==='A').key;
    const legacy={...defaultGroupFeatures('white')};delete legacy.scheduledTasks;
    await f.core.setGroupFeatures({groupKey:key,features:legacy,enabled:true});assert.equal(f.state().scheduledTasks.length,2);
    if(op==='remove')await f.core.removeAllowedGroup({groupKey:key});
    else await f.core.setGroupFeatures({groupKey:key,enabled:true,features:defaultGroupFeatures('white')});
    f.setClock(due);await f.core.deliverScheduledTasks(()=>true);
    assert.equal(f.sent.at(-1).groupId,'B');assert.equal(f.state().scheduledTasks.length,0);
  }
});

test('revocation while the model is running suppresses the mutation',async()=>{
  let entered,release;
  const waiting=new Promise(resolve=>{entered=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  const f=fixture(async(_,ctx)=>{entered();await gate;return {text:await ctx.applySchedule(create())};});
  await f.core.init();f.setClock(due-60000);
  const work=f.ask('安排','A');await waiting;
  const change=f.core.setGroupFeatures({groupKey:f.core.groupRoutes()[0].key,features:defaultGroupFeatures('white'),enabled:true});
  release();await work;await change;
  assert.equal(f.sent.length,0);assert.deepEqual(f.state().scheduledTasks??[],[]);
});
