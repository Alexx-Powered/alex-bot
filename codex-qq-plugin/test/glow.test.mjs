import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBridgeServer } from '../src/server.mjs';

import { BridgeCore } from '../src/core.mjs';
import { GlowService } from '../src/glow.mjs';
import { bulletinFor, dueBulletin, untilNextBulletin } from '../src/glow-schedule.mjs';
import { defaultGroupFeatures } from '../src/group-features.mjs';
const image = { buffer: Buffer.alloc(128), mimeType: 'image/png' };
const rule = (enabled = true) => ({ mode: 'map', minimum: '中到大烧', enabled });
const rules = { 朝霞: rule(false), 晚霞: rule() };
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
    const targetKey = status.targets[0].key;
    const data = { targetKey, city: '北京', rules, revision: 0 };
    assert.deepEqual(status.targets[0].subscriptions, {});
    for (const delta of [
      { recipient: 'other' },
      { city: '西安' },
      { targetKey: 'random' },
      { rules: { ...rules, 晚霞: { ...rule(), minimum: 90 } } },
    ]) {
      assert.equal((await request('glow/configure', { ...data, ...delta })).status, 400);
    }
    assert.equal((await request('glow/configure', data)).data.ok, true);
    assert.equal((await request('glow/configure', data)).data.code, 'GLOW_CONFLICT');
    assert.deepEqual((await request('glow/status')).data.targets[0].subscriptions.北京, rules);
    app.glow.worker = { fetch: async () => scene, render: async () => image, close() {} };
    app.glow.now = () => now;
    const payload = { city: '北京', kind: '晚霞', mode: 'map', minimum: '大烧' };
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

test('fixed Beijing slots, independent of process time zone, advance across leap day and New Year', () => {
  for (const [date, next] of [
    ['2026-12-13', '2026-12-14'],
    ['2026-12-31', '2027-01-01'],
    ['2028-02-28', '2028-02-29'],
    ['2028-02-29', '2028-03-01'],
  ]) {
    const eleven = Date.parse(date + 'T03:00:00Z'),
      eighteen = Date.parse(date + 'T10:00:00Z');
    for (const [tick, kind, day] of [
      [eleven, '晚霞', date],
      [eighteen, '朝霞', next],
    ]) {
      assert.equal(untilNextBulletin(tick - 1), 1);
      assert.equal(dueBulletin(tick - 1), null);
      assert.equal(dueBulletin(tick).kind, kind);
      assert.equal(dueBulletin(tick + 59999).day, day);
      assert.equal(dueBulletin(tick + 60000), null);
      assert.equal(dueBulletin(tick + 2 * 3600000), null);
    }
    assert.equal(untilNextBulletin(eleven), 7 * 3600000);
    assert.equal(untilNextBulletin(eighteen), 17 * 3600000);
  }
});
test('18:00 queries tomorrow only, refuses day-zero data and deduplicates by target date', async (t) => {
  const a = await setup(t);
  const morning = {
    ...scene,
    kind: '朝霞',
    day: '2026-12-14',
    caption: '明日「天津市东丽区」朝霞预计达到「中到大烧」。',
  };
  let queries = 0;
  await a.enable(a.group, { 朝霞: rule(), 晚霞: rule(false) });
  a.worker.fetch = async (p) => {
    assert.equal(p.kind, '朝霞');
    queries++;
    return queries === 1 ? { ...morning, day } : morning;
  };
  await a.service.poll();
  assert.equal(queries, 0);
  a.setTime(now + 7 * 3600000 - 1);
  await a.service.poll();
  assert.equal(queries, 0);
  a.setTime(now + 7 * 3600000);
  await a.service.poll();
  assert.equal(a.messages.length, 0);
  await a.service.poll();
  await a.service.poll();
  assert.equal(a.messages.length, 2);
  assert.equal(a.messages[0].text, morning.caption);
  const restart = new GlowService(a.options);
  await restart.poll();
  restart.close();
  assert.equal(a.messages.length, 2);
  a.setTime(now + 19 * 3600000);
  await a.service.poll();
  assert.equal(queries, 2);
});
test('preview has the same issue day as dispatch and leaves manual same-day commands untouched', async (t) => {
  const a = await setup(t);
  const data = { kind: '朝霞', city: '北京', mode: 'map', minimum: '中到大烧' };
  assert.equal((await a.service.preview(data)).ok, false);
  a.worker.fetch = async () => ({ ...scene, day: '2026-12-14', kind: '朝霞', caption: '明日朝霞' });
  const preview = await a.service.preview(data);
  assert.equal(preview.day, '2026-12-14');
  assert.equal(preview.runAt, now + 7 * 3600000);
  assert.equal(preview.past, false);
  assert.equal(a.messages.length, 0);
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
