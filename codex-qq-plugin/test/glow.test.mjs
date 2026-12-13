import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBridgeServer } from '../src/server.mjs';

import { BridgeCore } from '../src/core.mjs';
import { GlowService } from '../src/glow.mjs';
import { sunsetBulletin, dueBulletin, untilNextBulletin } from '../src/glow-schedule.mjs';
import { GlowWorker } from '../src/glow-worker.mjs';
import { defaultGroupFeatures } from '../src/group-features.mjs';
const image = { buffer: Buffer.alloc(128), mimeType: 'image/png' };
const rule = (enabled = true) => ({ mode: 'map', minimum: '中到大烧', enabled });
const rules = { 晚霞: rule() };
const day = '2026-12-13';
const now = Date.parse(day + 'T11:00:00+08:00');
const scene = {
  ok: true,
  city: '北京',
  kind: '晚霞',
  mode: 'map',
  day,
  caption: '今日「北京市延庆区」晚霞预计达到「中到大烧」（按光候地图估读）。当地日落 16:53，方位 240°。',
  matches: ['中到大烧'],
  rows: [],
  map: { names: ['延庆区'] },
};

test('admin glow API is scoped, validates parameters, persists changes, and preview never sends', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'alex-glow-api-'));
  let sent = 0;
  const store = {
    token: 'a'.repeat(64),
    integrationToken: 'b'.repeat(64),
    init: async () => {},
    readCredentials: async () => null,
    saveState: async () => {},
    loadState: async () => ({
      version: 1,
      ownerId: 'owner',
      paused: false,
      pauseReason: null,
      attempts: [],
      deliveries: [],
      incoming: [],
      lastDeliveryCode: null,
      allowedGroups: [],
      grayGroups: [],
    }),
  };
  const app = await createBridgeServer({
    home,
    port: 0,
    store,
    campusService: { status: async () => ({}), close() {} },
    adapterFactory: () => ({
      status: () => ({ state: 'connected' }),
      send: async () => {
        sent++;
      },
      disconnect: async () => {},
    }),
  });
  const port = await app.listen(),
    request = async (route, data, token = store.token) => {
      const response = await fetch('http://127.0.0.1:' + port + '/api/' + route, {
        method: data === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
      return { status: response.status, data: await response.json() };
    };
  try {
    for (const route of ['status', 'preview', 'configure']) {
      assert.equal(
        (await request('glow/' + route, route === 'status' ? undefined : {}, store.integrationToken)).status,
        403,
      );
    }
    assert.equal((await request('status', undefined, store.integrationToken)).data.glow, undefined);
    const status = (await request('glow/status')).data;
    assert.deepEqual(status.kinds, ['晚霞']);
    const targetKey = status.targets[0].key;
    const data = { targetKey, city: '北京', rules, revision: 0 };
    assert.deepEqual(status.targets[0].subscriptions, {});
    for (const delta of [
      { recipient: 'other' },
      { city: '西安' },
      { targetKey: 'random' },
      { rules: { ...rules, 晚霞: { ...rule(), minimum: 90 } } },
      { rules: { ...rules, 朝霞: rule() } },
      { rules: { 朝霞: rule() } },
    ]) {
      assert.equal((await request('glow/configure', { ...data, ...delta })).status, 400);
    }
    assert.equal((await request('glow/configure', data)).data.ok, true);
    assert.equal((await request('glow/configure', data)).data.code, 'GLOW_CONFLICT');
    assert.deepEqual((await request('glow/status')).data.targets[0].subscriptions.北京, rules);
    app.glow.worker = { fetch: async () => scene, render: async () => image, close() {} };
    app.glow.now = () => now;
    const payload = { city: '北京', kind: '晚霞', mode: 'map', minimum: '大烧' };
    assert.equal((await request('glow/preview', { ...payload, kind: '朝霞' })).status, 400);
    assert.equal((await request('glow/preview', payload)).data.hit, false);
    assert.equal((await request('glow/preview', { ...payload, mode: 'district', minimum: 101 })).status, 400);
    assert.equal((await request('glow/preview', { ...payload, url: 'http://localhost' })).status, 400);
    assert.equal(sent, 0);
    for (const asset of [
      '',
      'console-shell.js',
      'console-campus.js',
      'console-monitoring.js',
      'app.js',
      'glow.js',
      'style.css',
    ]) {
      assert.equal((await fetch('http://127.0.0.1:' + port + '/' + asset)).status, 200);
    }
  } finally {
    await app.close();
    await fs.rm(home, { recursive: true, force: true });
  }
});

async function setup(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'alex-glow-test-'));
  const messages = [];
  let state = {
    version: 1,
    ownerId: 'owner',
    paused: false,
    pauseReason: null,
    attempts: [],
    deliveries: [],
    incoming: [],
    lastDeliveryCode: null,
    allowedGroups: [
      {
        id: 'group',
        name: 'group',
        enabled: true,
        features: { ...defaultGroupFeatures('white'), chat: false, weather: true },
      },
    ],
    grayGroups: [],
  };
  let service,
    fetches = 0,
    stamp = now;
  const core = new BridgeCore({
    loadState: async () => state,
    saveState: async (s) => {
      state = structuredClone(s);
    },
    now: () => stamp,
    send: async (r) => {
      messages.push(r);
      return { ok: true };
    },
    commandHandler: (q, c) => service.handle(q, c),
  });
  await core.init();
  const worker = {
    async fetch() {
      fetches++;
      return scene;
    },
    async render() {
      return image;
    },
    close() {},
  };
  const options = {
    home,
    core,
    worker,
    adapter: { status: () => ({ state: 'connected' }) },
    now: () => stamp,
  };
  service = new GlowService(options);
  t.after(async () => {
    service.close();
    await fs.rm(home, { recursive: true, force: true });
  });
  const [owner, group] = core.weatherAlertTargets();
  const enable = async (target = group, other = rules) => {
    const status = await service.status();
    const response = await service.configure({
      targetKey: target.key,
      city: '北京',
      rules: other,
      revision: status.revision,
    });
    assert.equal(response.ok, true);
  };
  return {
    core,
    service,
    worker,
    options,
    group,
    owner,
    messages,
    enable,
    setTime: (v) => (stamp = v),
    get fetches() {
      return fetches;
    },
  };
}

test('defaults off, scoped weather grant, ordered parts and persistence through restart', async (t) => {
  const a = await setup(t);
  await a.service.poll();
  assert.equal(a.fetches, 0);
  await a.enable();
  await Promise.all([a.service.poll(), a.service.poll()]);
  assert.equal(a.fetches, 1);
  assert.equal(a.messages.length, 2);
  assert.equal(a.messages[0].text, scene.caption);
  assert.ok(a.messages[1].image);
  assert.equal(a.messages[0].groupId, 'group');
  const next = new GlowService(a.options);
  await next.poll();
  next.close();
  assert.equal(a.messages.length, 2);
});
test('shared snapshot, separate targets and thresholds, no late replay', async (t) => {
  const a = await setup(t);
  await a.enable(a.owner);
  await a.enable(a.group, { ...rules, 晚霞: { ...rule(), minimum: '大烧' } });
  await a.service.poll();
  assert.equal(a.fetches, 1);
  assert.equal(a.messages.length, 2);
  assert.equal(a.messages[0].groupId, undefined);
  await a.enable();
  a.setTime(now + 60000);
  await a.service.poll();
  assert.equal(a.messages.length, 2);
});
test('turning off during render cancels both parts', async (t) => {
  const a = await setup(t);
  await a.enable();
  a.worker.render = async () => {
    await a.enable(a.group, { ...rules, 晚霞: rule(false) });
    return image;
  };
  await a.service.poll();
  assert.equal(a.messages.length, 0);
});
test('ambiguous text blocks image and replay', async (t) => {
  const a = await setup(t);
  await a.enable();
  let calls = 0;
  a.core.notifyWeatherAlert = async () => {
    calls++;
    return { code: 'UNCERTAIN' };
  };
  await a.service.poll();
  await a.service.poll();
  assert.equal(calls, 1);
});
test('an offline rejection before image can retry only that same edition', async (t) => {
  const a = await setup(t);
  await a.enable();
  const parts = [];
  a.core.notifyWeatherAlert = async (r) => {
    parts.push(r.text ? 'text' : 'image');
    return { code: parts.length === 2 ? 'NOT_CONNECTED' : 'SENT' };
  };
  await a.service.poll();
  a.worker.fetch = async () => ({ ...scene, caption: 'revised' });
  await a.service.poll();
  assert.deepEqual(parts, ['text', 'image']);
  a.worker.fetch = async () => scene;
  await a.service.poll();
  assert.deepEqual(parts, ['text', 'image', 'image']);
});
test('pause and removed target suppress subscriptions', async (t) => {
  const a = await setup(t);
  await a.enable();
  await a.core.setPaused(true);
  await a.service.poll();
  assert.equal(a.fetches, 0);
  await a.service.forget(a.group.groupKey);
  assert.deepEqual((await a.service.status()).targets[1].subscriptions, {});
});
test('commands restricted to weather permission and supported cities', async (t) => {
  const a = await setup(t);
  let query;
  a.worker.fetch = async (p) => {
    query = p;
    return scene;
  };
  const context = { authorize: (_, feature) => feature === 'weather' };
  assert.equal((await a.service.handle('发 晚霞 北京', context)).image, image);
  assert.deepEqual(query, { city: '北京', kind: '晚霞', mode: 'wide' });
  assert.equal((await a.service.handle('发 朝霞 天津市', context)).image, image);
  assert.equal((await a.service.handle('发 晚霞 北京', { authorize: () => false })).image, undefined);
  assert.equal(await a.service.handle('天气 北京', context), null);
});

test('real group wake word routes a forecast while chat is off and ignores unaddressed requests', async (t) => {
  const a = await setup(t);
  const message = {
    kind: 'group',
    groupId: 'group',
    id: 'sunset1',
    senderId: 'member',
    text: '发 晚霞 北京',
    replyTarget: { scope: 'group', targetId: 'group', msgId: 'sunset1' },
  };
  assert.equal((await a.core.handleMessage(message)).code, 'IGNORED');
  assert.equal(a.fetches, 0);
  assert.equal((await a.core.handleMessage({ ...message, text: '大肥鱼 发 晚霞 北京' })).code, 'SENT');
  assert.equal(a.messages.length, 1);
  assert.ok(a.messages[0].image);
});
test('malformed subscription file fails closed and does not overwrite it', async (t) => {
  const a = await setup(t);
  await a.enable();
  await fs.writeFile(a.service.file, '{bad');
  const next = new GlowService(a.options);
  assert.equal((await next.status()).code, 'GLOW_STORAGE');
  await assert.rejects(next.poll());
  assert.equal(a.fetches, 0);
  assert.equal(await fs.readFile(a.service.file, 'utf8'), '{bad');
  next.close();
});

test('the only daily slot is 11:00 Beijing time, including leap day and year rollover', () => {
  for (const [date, next] of [
    ['2026-12-13', '2026-12-14'],
    ['2026-12-31', '2027-01-01'],
    ['2028-02-28', '2028-02-29'],
    ['2028-02-29', '2028-03-01'],
  ]) {
    const tick = Date.parse(date + 'T03:00:00Z');
    const evening = tick + 7 * 3600000;
    const tomorrow = Date.parse(next + 'T03:00:00Z');
    assert.equal(untilNextBulletin(tick - 1), 1);
    assert.equal(dueBulletin(tick - 1), null);
    assert.equal(dueBulletin(tick).kind, '晚霞');
    assert.equal(dueBulletin(tick + 59999).day, date);
    assert.equal(dueBulletin(tick + 60000), null);
    assert.equal(dueBulletin(evening), null);
    assert.equal(untilNextBulletin(tick), 86400000);
    assert.equal(evening + untilNextBulletin(evening), tomorrow);
    assert.equal(sunsetBulletin(tomorrow).day, next);
  }
});
test('old dawn grants never run, while sunset thresholds and earlier delivery receipts survive', async (t) => {
  const a = await setup(t);
  const district = { mode: 'district', minimum: 77, enabled: true };
  const receipt = 'a'.repeat(64),
    history = { [receipt]: { edition: 'b'.repeat(64), state: 'sent', at: now - 60000 } };
  const old = {
    version: 1,
    revision: 5,
    targets: {
      [a.group.key]: { 北京: { 朝霞: rule(), 晚霞: rule() }, 天津: { 朝霞: rule(), 晚霞: district } },
      [a.owner.key]: { 北京: { 朝霞: rule(), 晚霞: rule(false) } },
    },
    history,
  };
  await fs.mkdir(path.dirname(a.service.file), { recursive: true });
  await fs.writeFile(a.service.file, JSON.stringify(old));
  const state = await a.service.status();
  assert.deepEqual(state.kinds, ['晚霞']);
  assert.deepEqual(state.targets.find((t) => t.key === a.group.key).subscriptions, {
    北京: rules,
    天津: { 晚霞: district },
  });
  assert.equal(state.revision, 5);
  a.setTime(now + 7 * 3600000);
  await a.service.poll();
  assert.equal(a.fetches, 0);
  assert.equal(a.messages.length, 0);
  assert.deepEqual(JSON.parse(await fs.readFile(a.service.file, 'utf8')), old);
  const calls = [];
  a.worker.fetch = async (q) => {
    calls.push(q);
    return q.city === '北京' ? scene : { ...scene, city: '天津', matches: [] };
  };
  a.setTime(now);
  await a.service.poll();
  assert.deepEqual(
    calls.map((q) => [q.city, q.kind, q.mode]),
    [
      ['北京', '晚霞', 'map'],
      ['天津', '晚霞', 'district'],
    ],
  );
  assert.equal(a.messages.length, 2);
  const persisted = JSON.parse(await fs.readFile(a.service.file, 'utf8'));
  assert.deepEqual(persisted.history[receipt], history[receipt]);
  assert.deepEqual(persisted.targets[a.group.key].天津, { 晚霞: district });
  const next = new GlowService(a.options);
  await next.poll();
  next.close();
  assert.equal(a.messages.length, 2);
});
test('sunset preview is today only, rejects dawn and does not send', async (t) => {
  const a = await setup(t);
  const data = { kind: '晚霞', city: '北京', mode: 'map', minimum: '中到大烧' };
  await assert.rejects(a.service.preview({ ...data, kind: '朝霞' }), /INVALID_INPUT/);
  assert.equal(a.fetches, 0);
  const preview = await a.service.preview(data);
  assert.equal(preview.day, day);
  assert.equal(preview.runAt, now);
  assert.equal(preview.past, false);
  a.setTime(now + 7 * 3600000);
  assert.equal((await a.service.preview(data)).past, true);
  a.worker.fetch = async () => ({ ...scene, day: '2026-12-14' });
  assert.equal((await a.service.preview(data)).ok, false);
  assert.equal(a.messages.length, 0);
});
test('worker rejects both former morning subscription requests without requesting data', async () => {
  const worker = new GlowWorker();
  try {
    for (const mode of ['district', 'map', 'wide'])
      await assert.rejects(
        worker.fetch({ city: '北京', kind: '朝霞', mode, runAt: now }),
        /GLOW_UNAVAILABLE/,
      );
  } finally {
    worker.close();
  }
});
test('subscription console contains only the sunset entry, one rule and no period selector', async () => {
  const publicFile = (name) => fs.readFile(new URL('../public/' + name, import.meta.url), 'utf8');
  const html = await publicFile('index.html'),
    panel = html.split('id="panel-glow"')[1].split('id="panel-wakewords"')[0];
  assert.match(panel, /11:00/);
  assert.equal((panel.match(/id="glowEnabled"/g) || []).length, 1);
  assert.doesNotMatch(panel + (await publicFile('glow.js')), /18:00|朝霞|glowPeriod|明日|双模式/);
  assert.match(html, /晚霞订阅/);
  assert.match(await publicFile('group-console.js'), /晚霞订阅/);
});
test('a slow stale render cannot issue after the five-minute delivery deadline', async (t) => {
  const a = await setup(t);
  await a.enable();
  a.worker.render = async () => {
    a.setTime(now + 300000);
    return image;
  };
  await a.service.poll();
  assert.equal(a.messages.length, 0);
});
test('minute quota delays only the same image and never resends its text', async (t) => {
  const a = await setup(t);
  await a.enable();
  let waits = 0;
  a.service.wait = async (ms) => {
    assert.equal(ms, 61000);
    waits++;
    a.setTime(now + ms);
  };
  const sends = [];
  a.core.notifyWeatherAlert = async (r) => {
    sends.push(r.idempotencyKey);
    return { code: sends.length === 2 ? 'RATE_LIMIT_MINUTE' : 'SENT' };
  };
  await a.service.poll();
  assert.equal(waits, 1);
  assert.equal(sends.length, 3);
  assert.equal(sends[1], sends[2]);
  assert.notEqual(sends[0], sends[1]);
});
