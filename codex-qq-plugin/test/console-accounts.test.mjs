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
