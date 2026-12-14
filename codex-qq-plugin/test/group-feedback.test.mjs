import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BridgeCore} from '../src/core.mjs';
import {FEEDBACK_ACK, feedbackBody, GroupFeedback} from '../src/group-feedback.mjs';
import {GroupConnections} from '../src/group-connections.mjs';
import {prepareHelpContent} from '../src/help-image.mjs';
import {createBridgeServer} from '../src/server.mjs';

const start = Date.parse('2026-12-14T15:59:59Z');
const limits = {minuteAttempts:30};
const initial = () => ({version:1,ownerId:'owner',paused:false,pauseReason:null,attempts:[],incoming:[],
  deliveries:[],lastDeliveryCode:null,allowedGroups:[{id:'alpha',name:'北方群'},{id:'beta',name:'南方群'},
    {id:'off',name:'停用',enabled:false},{id:'muted',name:'禁词',disabledWakeWords:['default-4']}],
  grayGroups:[{id:'gamma',name:'测试群'}]});
function event(id,text,groupId='alpha',senderId='member') {
  return {kind:'group',groupId,id,senderId,text,replyTarget:{scope:'group',targetId:groupId,msgId:id}};
}
async function root(t){
  const home=await mkdtemp(join(tmpdir(),'alex-feedback-'));
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:3}));
  return home;
}

test('feedback is a literal addressed group command, including when chat is off',()=>{
  for(const cmd of ['反馈','issue','ISSUE','/issue','反馈/issue']) {
    assert.equal(feedbackBody(cmd+'  a\n b'),'a\n b');
    assert.equal(feedbackBody(cmd),'');
  }
  for(const text of ['请反馈 天气','我有反馈','issues 文本','反馈一下','foo issue test']) assert.equal(feedbackBody(text),null);
  for (const privateChat of [true,false]) {
    const help=prepareHelpContent({features:{chat:false},privateChat,words:['大肥鱼']});
    const matches=help.utilities.filter(item=>item.group==='群聊反馈');
    assert.equal(matches.length, Number(!privateChat));
    if (!privateChat) assert.match(matches[0].detail,/issue/);
  }
});

test('durable per-member per-group daily quota is shared by aliases and survives restart',async t=>{
  const home=await root(t);
  let state=initial(), now=start;
  const sent=[],calls=[];
  async function open(){
    const feedbackStore=new GroupFeedback(home);
    const core=new BridgeCore({loadState:async()=>state,saveState:async v=>{state=v;},feedbackStore,
      now:()=>now,limits,send:async m=>{sent.push(m);return {ok:true};},
      observeMessage:()=>calls.push('social'),commandHandler:()=>{calls.push('model');throw Error('offline');}});
    await core.init();
    return {core,feedbackStore};
  }
  const first=await open();
  const send=m=>first.core.handleMessage(m,now+300000);
  const messages=['反馈 第一条','issue 第二条','反馈 第三条','issue 第四条'].map((cmd,i)=>event('x'+i,'大肥鱼 '+cmd));
  await Promise.all(messages.map(send));
  assert.deepEqual(sent.map(m=>m.text),[FEEDBACK_ACK,FEEDBACK_ACK,FEEDBACK_ACK,'你今天在本群已反馈 3 条，请明天再试。']);
  assert.equal(FEEDBACK_ACK,'已收到反馈，马上去拿小皮鞭抽开发者~');
  assert.equal((await send(messages[0])).code,'DUPLICATE');
  const second=await open();
  await second.core.handleMessage(event('x5','大肥鱼 反馈 重启'));
  assert.match(sent.at(-1).text,/3 条/);
  await send(event('x6','大肥鱼 反馈 不同群','beta'));
  await send(event('x7','大肥鱼 issue 不同人','alpha','other'));
  now+=1000;
  await second.core.handleMessage({...event('x8','反馈 跨天'),mentioned:true});
  assert.equal(sent.at(-1).text,FEEDBACK_ACK);
  const items=(await second.feedbackStore.list(null)).items;
  assert.equal(items.length,6);
  assert.equal(items[0].content,'跨天');
  assert.deepEqual(calls,[]);
  assert.doesNotMatch(JSON.stringify(state),/第一条|第二条|不同人/);
});

test('capture precedes a blocked command, does not touch memory and never confirms failed storage',async()=>{
  const entered=Promise.withResolvers(), release=Promise.withResolvers(), saved=Promise.withResolvers();
  const seen=[],sent=[];
  const core=new BridgeCore({loadState:async()=>initial(),saveState:async()=>{},limits,now:()=>start,
    observeMessage:d=>seen.push(d.text),commandHandler:async()=>{entered.resolve();await release.promise;return {text:'done'};},
    feedbackStore:{save:async item=>{saved.resolve(item);if(item.content==='坏盘')throw Error();return 'STORED';}},
    send:async req=>{sent.push(req.text);return {ok:true};}});
  await core.init();
  const blocked=core.handleMessage(event('z','大肥鱼 其他任务'),start+300000);
  await entered.promise;
  const job=core.handleMessage(event('f','大肥鱼 反馈 不要进模型'),start+300000);
  assert.equal((await saved.promise).content,'不要进模型');
  assert.deepEqual(seen,['其他任务']);
  release.resolve();
  await Promise.all([blocked,job]);
  assert.equal(sent.at(-1),FEEDBACK_ACK);
  await core.handleMessage(event('bad','大肥鱼 反馈 坏盘'));
  assert.match(sent.at(-1),/无法保存/);
});

test('wake words, disabled groups, pause, empty content and verified targets are enforced',async()=>{
  const writes=[],sent=[];
  const core=new BridgeCore({loadState:async()=>initial(),saveState:async()=>{},limits,
    feedbackStore:{save:async item=>{writes.push(item);return 'STORED';}},
    send:async req=>{sent.push(req);return {ok:true};}});
  await core.init();
  for(const g of ['unknown','off','muted']) await core.handleMessage(event('q','大肥鱼 反馈 测试',g));
  await core.handleMessage(event('1','反馈 未唤醒'));
  await core.handleMessage({...event('2','大肥鱼 反馈 错群'),replyTarget:event('2','','beta').replyTarget});
  await core.handleMessage(event('3','大肥鱼 反馈   '));
  assert.equal(sent.length,1);
  assert.match(sent[0].text,/内容/);
  await core.handleMessage(event('4','大肥鱼 ISSUE 通过','gamma'));
  assert.equal(sent.at(-1).groupId,'gamma');
  await core.setPaused(true);
  await core.handleMessage(event('5','大肥鱼 反馈 暂停'));
  assert.deepEqual(writes.map(r=>r.content),['通过']);
});

test('Milky replay cannot dispatch chat, expired replies, duplicate submissions or obsolete routes',async()=>{
  const state=initial(),received=[],wire=[],items=[];
  let router;
  const core=new BridgeCore({loadState:async()=>state,saveState:async()=>{},now:()=>start,limits,
    commandHandler:async()=>{throw Error('must not call');},
    feedbackStore:{save:async item=>{items.push(item);return 'STORED';}},send:r=>router.send(r)});
  await core.init();
  router=new GroupConnections({core,official:{status:()=>({state:'disconnected'})},now:()=>start,
    onMessage:(...args)=>{const job=core.handleMessage(...args);received.push(job);return job;}});
  router.socket={readyState:1,send:raw=>{const msg=JSON.parse(raw);wire.push(msg);
    if(msg.type==='deliver')queueMicrotask(()=>router.receive({type:'receipt',request:msg.request,outcome:'accepted',seq:'1000'}));}};
  router.receive({type:'roster',account:'111',groups:[{number:'222',name:'北方群'}]});
  await core.waitForPendingOperations();
  const {groupKey}=await router.open({number:'222',rosterKey:router.summary().rosterKey});
  const {features}=core.status().allowedGroups.find(g=>g.groupKey===groupKey);
  assert.ok((await core.setGroupFeatures({groupKey,features,enabled:true})).ok);
  router.sync();
  const rule=wire.filter(m=>m.type==='subscriptions').at(-1).feedback[0];
  assert.ok(rule.words.includes('大肥鱼'));
  const frame={type:'feedback',...rule,account:'111',sender:'555',senderName:'群名片',seq:'12',at:start-600000,text:'大肥鱼 反馈 停机期间'};
  router.receive(frame);
  router.receive({...frame,seq:'13',text:'大肥鱼 发 天气 北京'});
  router.receive({...frame,seq:'14',revision:rule.revision+1});
  router.receive({...frame,seq:'15',at:start,text:'大肥鱼 issue 刚收到'});
  await Promise.all(received);
  router.receive(frame);
  assert.equal(wire.filter(m=>m.type==='feedback_done'&&m.seq==='12').length,2);
  assert.deepEqual(items.map(r=>r.content),['停机期间','刚收到']);
  assert.deepEqual([items[0].identity,items[0].author,items[0].at],['QQ 555','群名片',start-600000]);
  assert.deepEqual(wire.filter(m=>m.type==='deliver').map(m=>m.parts[0].text),[FEEDBACK_ACK]);
});

test('a verified adapter event reaches the admin inbox, never status or integration tokens',async t=>{
  const home=await root(t);
  let state=initial(), handlers;
  const sent=[];
  const store={token:'a'.repeat(64),integrationToken:'b'.repeat(64),init:async()=>{},readCredentials:async()=>null,
    loadState:async()=>state,saveState:async s=>{state=s;}};
  const app=await createBridgeServer({home,store,port:0,sendLimits:limits,
    adapterFactory:h=>{handlers=h;return {status:()=>({state:'disconnected'}),send:async r=>{sent.push(r);return {ok:true};},disconnect:async()=>{}};},
    conversationAgent:{handle:async()=>{throw Error('no model');}}});
  try{
    const url='http://127.0.0.1:'+await app.listen()+'/api/';
    const read=(path,token=store.token)=>fetch(url+path,{headers:{Authorization:'Bearer '+token}});
    const now=Date.now();
    await handlers.onMessage({...event('m','大肥鱼 issue <img onerror=alert(1)>\n第二行'),senderName:'小雨'},now+300000,now);
    assert.equal(sent[0].text,FEEDBACK_ACK);
    assert.equal((await read('group/feedback','x')).status,401);
    assert.equal((await read('group/feedback',store.integrationToken)).status,403);
    assert.equal((await read('group/feedback?before=nope')).status,400);
    assert.doesNotMatch(await (await read('status')).text(),/onerror|小雨/);
    const {items}=await (await read('group/feedback')).json();
    assert.equal(items[0].content,'<img onerror=alert(1)>\n第二行');
    assert.equal(items[0].author,'小雨');
    assert.equal(items[0].at,now);
    assert.equal(items[0].groupName,'北方群');
    assert.match(items[0].identity,/^群成员 #/);
  } finally {await app.close();}
});
