// Fed to node on stdin in an isolated validation project. No QQ adapter or model client.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {BridgeCore} from './src/core.mjs';
import {PrivateStore} from './src/storage.mjs';
import {AgentConfigStore} from './src/agent-config.mjs';

const home = process.env.QQ_BRIDGE_HOME;
const store = new PrivateStore(home);
await store.init();
const config = new AgentConfigStore(home);
const seed = process.argv[2] === 'seed';
let sends = 0;
let state = await store.loadState();
const core = new BridgeCore({
  loadState: async () => structuredClone(state),
  saveState: async value => {
    state = structuredClone(value);
    if (seed) await store.saveState(state);
  },
  send: async () => { sends++; return {ok:true}; }
});
await core.init();
assert.equal(await store.readCredentials(), null);
if (seed) {
  assert.equal(core.status().paired, false);
  const {pairingCode} = await core.startPairing();
  const senderId = 'nas-fixture-owner';
  const result = await core.handleMessage({kind:'c2c',id:'fixture-pair',senderId,
    text:'/pair ' + pairingCode, replyTarget:{scope:'c2c',targetId:senderId,msgId:'fixture-pair'}});
  assert.equal(result.code, 'PAIRING_PENDING');
  assert.equal((await core.confirmPairing()).code, 'PAIRED');
  assert.equal((await core.notify({text:'fixture',idempotencyKey:'nas-fixture-delivery'})).code,'SENT');
  assert.equal(sends, 1);
  await core.setPaused(true);
  await config.save({enabled:false, model:'deepseek-chat', apiKey:randomBytes(18).toString('hex')});
} else {
  assert.equal(core.status().paired,true);
  assert.equal(core.status().paused,true);
  await core.setPaused(false); // The probe's state changes stay in memory.
  assert.equal((await core.notify({text:'fixture', idempotencyKey:'nas-fixture-delivery'})).code, 'DUPLICATE');
  assert.equal(sends,0);
}
const persisted = await config.read();
assert.equal(persisted.enabled,false);
assert.match(persisted.apiKey,/^[0-9a-f]{36}$/);
const digest = createHash('sha256');
for (const file of [process.env.QQ_MASTER_KEY_FILE, ...['admin-token','integration-token','state.json','agent-config.json']
  .map(name=>path.join(home,'.private',name))]) digest.update(await readFile(file));
console.log(JSON.stringify({digest:digest.digest('hex'), delivery:seed?'SIMULATED':'DUPLICATE', sends}));
