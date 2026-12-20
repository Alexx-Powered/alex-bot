import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const page = (name) => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');

test('top status distinguishes a stale success from a live, failed or uncertain send', () => {
  const label = runInNewContext(page('ordinary-qq.js') + '\nordinarySummary');
  const now = Date.now();
  const state = {lastSuccessAt:now, send:'accepted'};
  assert.equal(label(true, state, now)[0], '已连接 · 最近发送成功');
  assert.equal(label(true, {...state, send:'unverified'}, now)[1], 'pending');
  assert.equal(label(true, state, now + 86400001)[1], 'pending');
  assert.equal(label(true, {...state, failures:1, send:'uncertain'}, now)[0], '已连接 · 回执未确认');
  assert.equal(label(true, {...state, accountOffline:true}, now)[0], '账号已下线');
  assert.equal(label(false, state, now)[1], 'offline');
});

test('owner pairing rows and the test notification hint distinguish linked, online and opted-in accounts', () => {
  const render=runInNewContext(page('ordinary-qq.js')+'\nrenderOwnerPairing');
  const elements={};
  const el=name=>{
    assert.ok(page('index.html').includes('id="'+name+'"'),name);
    return elements[name]??={dataset:{}};
  };
  const show=(secondary,paused=false)=>render(el,{paired:true,paused},{state:'disconnected'},secondary,
    {milky:Date.parse('2026-12-21T00:08:42+08:00'),official:Date.parse('2026-12-20T16:28:54+08:00')});
  const active={online:true,official:false,milky:true};
  show(active);
  assert.match(el('pairOfficialBadge').textContent,/离线/);
  assert.match(el('pairOrdinaryBadge').textContent,/在线/);
  assert.match(el('pairOfficialReply').textContent,/16:28:54/);
  assert.match(el('pairOrdinaryReply').textContent,/00:08:42/);
  assert.equal(el('testNotify').disabled,false);
  assert.match(el('testNotifyHint').textContent,/小瘦鱼/);
  assert.doesNotMatch(el('testNotifyHint').textContent,/官方/);
  show({...active,official:true});
  assert.match(el('testNotifyHint').textContent,/官方 Bot和小瘦鱼/);
  assert.equal(el('testNotify').disabled,true);
  show(active,true);assert.equal(el('testNotify').disabled,true);
  show(undefined);assert.equal(el('pairOrdinaryBadge').textContent,'未绑定');
  assert.equal(el('pairOrdinaryReply').textContent,'');
});

test('monitoring distinguishes ordinary and official chats without guessing for old records',()=>{
  const scene=runInNewContext(page('console-monitoring.js')+'\ntraceScene');
  assert.equal(scene({scope:'c2c',transport:'milky'}),'私聊 · 小瘦鱼');
  assert.equal(scene({scope:'c2c',transport:'official'}),'私聊 · 官方 Bot');
  assert.equal(scene({scope:'group',transport:'milky'}),'群聊 · 小瘦鱼');
  assert.equal(scene({scope:'c2c'}),'私聊');
});

test('private notice switches persist independently and revert an unsuccessful save', async () => {
  const elements = {};
  for (const name of ['ownerPrivate','ownerPrivateState','ownerOfficialNotices','ownerOrdinaryNotices','ownerNoticeStatus']) {
    assert.ok(page('index.html').includes('id="'+name+'"'));
    elements[name]={dataset:{},classList:{toggle(){}},addEventListener(_,fn){this.change=fn;}};
  }
  const calls=[];
  const create=runInNewContext(page('ordinary-qq.js')+'\ncreateOwnerChannelsPanel',
    {document:{getElementById:name=>elements[name]}});
  const render=create(async (route,data)=>{
    calls.push({route,...data});return {ok:calls.length===1};
  },async()=>{});
  render({online:true,official:true,milky:false});
  assert.equal(elements.ownerOfficialNotices.checked,true);
  assert.equal(elements.ownerOrdinaryNotices.checked,false);
  elements.ownerOrdinaryNotices.checked=true;
  await elements.ownerOrdinaryNotices.change();
  assert.deepEqual(calls[0],{route:'owner/notifications',official:true,milky:true});
  elements.ownerOfficialNotices.checked=false;
  await elements.ownerOfficialNotices.change();
  assert.equal(elements.ownerOfficialNotices.checked,true);
  assert.equal(elements.ownerOrdinaryNotices.checked,true);
  assert.match(elements.ownerNoticeStatus.textContent,/未能保存/);
});

test('connection tab has two sibling accounts, separate controls and an explicit global pause notice', () => {
  const html = page('index.html').split('id="panel-connection"')[1].split('id="panel-pairing"')[0];
  const cards = [...html.matchAll(/<section class="account-card"[^>]*>([\s\S]*?)<\/section>/g)].map(
    (m) => m[1],
  );
  assert.equal(cards.length, 2);
  for (const [i, ids] of [
    ['0', ['ordinaryTitle', 'ordinaryBadge', 'ordinaryRefresh', 'ordinaryLogin', 'ordinaryScan']],
    ['1', ['officialTitle', 'officialBadge', 'credentials', 'connect', 'disconnect']],
  ]) {
    for (const id of ids) {
      assert.ok(cards[i].includes('id="' + id + '"'));
      assert.equal(cards[1 - i].includes('id="' + id + '"'), false);
    }
  }
  assert.match(html, /暂停所有消息发送/);
});

test('opening the ordinary account reads state only, without changing official status or starting a login', async () => {
  const elements = new Map();
  const byId = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        dataset: {},
        textContent: '',
        classList: { add() {}, remove() {} },
        addEventListener() {},
      });
    return elements.get(id);
  };
  const context = {
    document: { getElementById: byId, addEventListener() {} },
    window: { addEventListener() {} },
    performance,
    setTimeout: () => 1,
    clearTimeout() {},
  };
  const create = runInNewContext(page('ordinary-qq.js') + '\ncreateOrdinaryQQPanel', context);
  byId('officialBadge').textContent = '未连接';
  const calls = [];
  let state = 'online', health;
  const controller = create(async (route) => {
    calls.push(route);
    return { ok: true, state, health, services: { yogurt: 'active', nonebot: 'active', listening: true } };
  });
  controller.show(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(byId('ordinaryBadge').textContent, '已连接');
  assert.equal(byId('officialBadge').textContent, '未连接');
  controller.show(false);
  health = {send:'signature',failures:4,rosterFresh:true,rosterAt:Date.now(),receivedAt:Date.now()-500,
    lastFailureAt:Date.now(),lastFailureCode:'signature',notice:'sent'};
  controller.show(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(byId('ordinaryBadge').textContent, '已连接 · 发送异常');
  assert.equal(byId('ordinaryBadge').dataset.state, 'error');
  assert.match(byId('ordinarySend').textContent, /签名服务/);
  assert.match(byId('ordinaryRoster').textContent, /已同步/);
  assert.match(byId('ordinaryReceive').textContent, /最近收到/);
  assert.match(byId('ordinaryHistory').textContent, /连续异常 4 次/);
  assert.match(byId('ordinaryNotice').textContent, /官方 Bot 私聊提醒/);
  controller.show(false);
  state = 'offline';
  controller.show(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(byId('ordinaryBadge').textContent, '未连接');
  assert.deepEqual(calls, Array(3).fill('ordinary-qq/status'));
  controller.show(false);
});
