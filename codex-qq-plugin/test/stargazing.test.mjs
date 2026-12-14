import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ConversationAgent } from '../src/conversation-agent.mjs';
import { defaultGroupFeatures, toolFeature } from '../src/group-features.mjs';
import { prepareHelpContent } from '../src/help-image.mjs';
import { PythonAgentWorker } from '../src/python-agent.mjs';
import { deferredMedia, mediaKind } from '../src/heavy-work.mjs';

test('stargazing appears once in private and group help only with weather permission', () => {
  assert.equal(toolFeature('stargazing_image'), 'weather');
  assert.equal(mediaKind('stargazing_image'), 'image');
  for (const privateChat of [true, false]) {
    for (const weather of [false, true]) {
      const m = prepareHelpContent({ privateChat, features: { weather }, words: ['大肥鱼'] });
      const matches = m.weather.filter((r) => r.command.includes('观星指数'));
      assert.equal(matches.length, Number(weather));
      assert.equal(m.weather.filter((row) => row.command.includes('观星云图')).length, Number(weather));
      if (weather) assert.equal(matches[0].command, (privateChat ? '' : '大肥鱼 ') + '发 观星指数 北京延庆');
    }
  }
});

test('real LangChain stargazing route preserves optional day, permissions and in-flight revocation', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'alex-stargazing-'));
  const worker = new PythonAgentWorker({ home });
  t.after(async () => {
    worker.close();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  let allowed = true;
  const jobs = [];
  const mediaPool = {
    run: async (name, args, now, active) => {
      assert.equal(active(), true);
      jobs.push({ name, args });
      if (args.day) allowed = false;
      return { text: '', image: { buffer: Buffer.alloc(60), mimeType: 'image/png' } };
    },
  };
  const agent = new ConversationAgent({
    worker,
    mediaPool,
    configStore: { read: async () => ({ enabled: true, apiKey: 'offline-test' }) },
    policyLoader: async () => ({ enabled: false, topics: [], instructions: '', maxChars: 500 }),
    modelBudget: {
      acquire: async () => {
        throw Error('fixed command must not request a model');
      },
    },
  });
  const ctx = {
    scope: 'group',
    access: 'white',
    features: { ...defaultGroupFeatures('white'), chat: false },
    currentSpeaker: 'member-ab',
    sessionKey: 'star-session',
    groupContext: [],
    authorize: (access, feature) => access === 'chat' || (allowed && feature === 'weather'),
    [deferredMedia]: true,
  };
  const first = await agent.handle('发 观星指数 北京延庆', ctx);
  assert.equal(first.requiredFeature, 'weather');
  assert.equal((await first[deferredMedia]()).image.mimeType, 'image/png');
  const sky = await agent.handle('发 观星云图 珠峰大本营', ctx);
  assert.equal(sky.requiredFeature, 'weather');
  assert.equal((await sky[deferredMedia]()).image.mimeType, 'image/png');
  const later = await agent.handle('发 观星指数 北京延庆 明晚', ctx);
  assert.equal(await later[deferredMedia](), null);
  assert.deepEqual(jobs, [
    { name: 'stargazing_image', args: { city: '北京延庆' } },
    { name: 'stargazing_image', args: { city: '珠峰大本营', view: 'clouds' } },
    { name: 'stargazing_image', args: { city: '北京延庆', day: 'tomorrow' } },
  ]);
  const disabled = await agent.handle('发 观星指数 北京延庆', {
    ...ctx,
    features: { ...ctx.features, weather: false },
  });
  assert.equal(disabled?.[deferredMedia], undefined);
  assert.equal(jobs.length, 3);
});
