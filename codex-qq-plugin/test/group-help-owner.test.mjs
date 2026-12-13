import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBridgeServer } from '../src/server.mjs';
import { defaultGroupFeatures } from '../src/group-features.mjs';

test('admin can send a single group-specific help copy only to the paired owner', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'alex-help-api-'));
  const sent = [];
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
      allowedGroups: [
        { id: 'group', name: 'test-group', enabled: true, features: defaultGroupFeatures('white') },
        { id: 'disabled', name: 'disabled-group', enabled: false, features: defaultGroupFeatures('white') },
      ],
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
      send: async (r) => {
        sent.push(r);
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
    const route = 'group/help/owner-copy';
    const groups = (await request('status')).data.core.allowedGroups;
    const key = groups.find((g) => g.name === 'test-group').groupKey;
    const payload = { groupKey: key, requestId: 'a'.repeat(32) };
    assert.equal((await request(route, payload, store.integrationToken)).status, 403);
    for (const override of [
      { ownerId: 'other' },
      { groupId: 'other' },
      { text: 'other' },
      { image: 'other' },
      { requestId: 'bad' },
      { groupKey: 7 },
    ]) {
      assert.equal((await request(route, { ...payload, ...override })).status, 400);
    }
    assert.equal(
      (await request(route, { ...payload, groupKey: groups.find((g) => !g.enabled).groupKey })).data.code,
      'GROUP_ACCESS_DENIED',
    );
    assert.equal(sent.length, 0);
    const t = (await app.glow.status()).targets;
    const target = t.find((r) => r.groupKey === key);
    const rule = { 晚霞: { enabled: true, mode: 'map', minimum: '大烧' } };
    assert.equal(
      (await app.glow.configure({ targetKey: target.key, city: '天津', rules: rule, revision: 0 })).ok,
      true,
    );
    assert.deepEqual(await app.glow.helpSubscriptions(key), { 天津: rule });
    assert.deepEqual(await app.glow.helpSubscriptions(), {});
    assert.deepEqual(await app.glow.helpSubscriptions(groups.find((g) => !g.enabled).groupKey), {});
    assert.equal((await request(route, payload)).data.code, 'SENT');
    assert.equal((await request(route, payload)).data.code, 'DUPLICATE');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].ownerId, 'owner');
    assert.equal(sent[0].groupId, undefined);
    assert.equal(sent[0].replyTarget, undefined);
    assert.equal(sent[0].image.mimeType, 'image/png');
    assert.ok(sent[0].image.buffer.length < 5 * 1024 * 1024);
    await app.core.setPaused(true);
    assert.equal((await request(route, { ...payload, requestId: 'b'.repeat(32) })).data.code, 'PAUSED');
    assert.equal(sent.length, 1);
  } finally {
    await app.close();
    await fs.rm(home, { recursive: true, force: true });
  }
});
