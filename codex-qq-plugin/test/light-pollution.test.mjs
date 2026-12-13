import test from 'node:test';
import assert from 'node:assert/strict';
import { BridgeCore } from '../src/core.mjs';
import { defaultGroupFeatures } from '../src/group-features.mjs';
import { prepareHelpContent } from '../src/help-image.mjs';
import { deferredMedia } from '../src/heavy-work.mjs';
import { LightPollutionService, parseLightMap } from '../src/light-pollution.mjs';

const allow = { authorize: (access, feature) => access === 'white' && feature === 'weather' };
const reply = () => ({
  image: { buffer: Buffer.alloc(96), mimeType: 'image/png' },
  text: '',
  requiredFeature: 'weather',
});

test('light atlas uses the weather help row and accepts just a location', () => {
  for (const cmd of [
    '发 光污染地图 北京',
    '光污染 北京',
    '发一张北京的光污染地图',
    '查 北京光污染图',
    '光污染分布图：北京',
  ])
    assert.equal(parseLightMap(cmd), '北京');
  for (const text of ['天气 北京', '光污染是什么？', '为什么有光污染', '北京天气', '发 晚霞 天津'])
    assert.equal(parseLightMap(text), null);
  assert.equal(parseLightMap('光污染地图'), '');
  const help = (weather) =>
    prepareHelpContent({ features: { weather }, words: ['大肥鱼'] }).weather.map((t) => t.command);
  assert.ok(help(true).includes('大肥鱼 发 光污染地图 北京'));
  assert.ok(!help(false).some((t) => t.includes('光污染')));
});

test('group wake word and weather permission route one image with chat off', async (t) => {
  let calls = 0;
  const sent = [];
  const service = new LightPollutionService({
    run: async (q) => {
      calls++;
      assert.equal(q, '北京');
      return reply();
    },
  });
  t.after(() => service.close());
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
  const core = new BridgeCore({
    loadState: async () => state,
    saveState: async (s) => {
      state = structuredClone(s);
    },
    send: async (r) => {
      sent.push(r);
      return { ok: true };
    },
    commandHandler: (q, c) => service.handle(q, c),
  });
  await core.init();
  const event = {
    kind: 'group',
    groupId: 'group',
    id: 'map1',
    senderId: 'member',
    text: '发 光污染 北京',
    replyTarget: { scope: 'group', targetId: 'group', msgId: 'map1' },
  };
  assert.equal((await core.handleMessage(event)).code, 'IGNORED');
  assert.equal(calls, 0);
  assert.equal((await core.handleMessage({ ...event, text: '大肥鱼 发 光污染 北京' })).code, 'SENT');
  assert.equal(calls, 1);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].image);
});

test('disabled group, revoked permissions and closure do not render or deliver a stale image', async () => {
  let calls = 0,
    enabled = true;
  const service = new LightPollutionService({
    run: async () => {
      calls++;
      enabled = false;
      return reply();
    },
  });
  const ctx = { authorize: () => enabled, [deferredMedia]: true };
  assert.equal(await service.handle('发 晚霞 北京', ctx), null);
  assert.match((await service.handle('光污染地图', ctx)).text, /地点/);
  assert.match((await service.handle('发 光污染 北京', { authorize: () => false })).text, /未开启/);
  const job = await service.handle('发 光污染 北京', ctx);
  enabled = false;
  assert.equal(await job[deferredMedia](), null);
  assert.equal(calls, 0);
  enabled = true;
  assert.equal(await job[deferredMedia](), null);
  assert.equal(calls, 1);
  enabled = true;
  service.close();
  assert.equal(await job[deferredMedia](), null);
  assert.equal(calls, 1);
});

test('same-site requests share one render but have independent image buffers; failures are sanitized', async () => {
  let n = 0;
  const service = new LightPollutionService({
    run: async (q) => {
      n++;
      if (q !== '北京') throw new Error('secret');
      return reply();
    },
  });
  const [a, b] = await Promise.all(
    ['光污染 北京', '发 光污染地图 北京'].map((s) => service.handle(s, allow)),
  );
  assert.equal(n, 1);
  assert.deepEqual(a, b);
  assert.notEqual(a.image.buffer, b.image.buffer);
  const bad = await service.handle('光污染 天津', allow);
  assert.match(bad.text, /暂时不可用/);
  assert.doesNotMatch(bad.text, /secret/);
  assert.equal((await service.handle('光污染 天津', allow)).image, undefined);
  assert.equal(n, 3);
  service.close();
});
