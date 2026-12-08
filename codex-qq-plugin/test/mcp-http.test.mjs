import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createBridgeServer } from '../src/server.mjs';
import { McpDevices } from '../src/mcp-devices.mjs';

test('device authorization persists and revocation takes effect on existing HTTP clients', async t => {
  const home = await mkdtemp(path.join(tmpdir(),'qq-mcp-device-'));
  t.after(() => rm(home,{recursive:true,force:true}));
  const dir = path.join(home,'.private');
  await mkdir(dir);
  const owner = 'qqm_' + randomBytes(32).toString('base64url');
  const store = {token:'a'.repeat(64),integrationToken:'b'.repeat(64),async init(){},
    async readCredentials(){return null;},async loadState(){return null;},async saveState(){}};
  await writeFile(path.join(dir,'mcp-owner.json'),JSON.stringify({name:'TEST-PC',hash:createHash('sha256').update(owner).digest('hex'),createdAt:new Date().toISOString()}));
  await writeFile(path.join(dir,'integration-token'),store.integrationToken);
  const app = await createBridgeServer({port:0, home, store,sendLimits:{dailyAttempts:30,minuteAttempts:5,reservedNotifications:2},
    campusService:{status:async()=>({}),close(){}},adapterFactory:()=>({status:()=>({state:'disconnected'}),disconnect:async()=>{}})});
  const port = await app.listen();
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + port;
  const api = (route,token,data,headers={}) => fetch(base + route,{method:data ? 'POST' : 'GET',
    headers:{Authorization:'Bearer ' + token,'Content-Type':'application/json',...headers},body:data ? JSON.stringify(data) : undefined});
  const issue = name => api('/api/mcp/devices/issue',store.token,{name}).then(r => r.json());
  const revoke = id => api('/api/mcp/devices/revoke',store.token,{id});
  const first = await issue('laptop');
  assert.ok(first.ok);
  const pair = await Promise.all([issue('phone'),issue('Phone')]);
  assert.equal(pair.filter(r => r.ok).length,1);
  const second = pair.find(r => r.ok);
  assert.equal((await issue('test-pc')).code,'DEVICE_NAME_IN_USE');
  const persisted = await readFile(path.join(dir,'mcp-devices.json'),'utf8');
  assert(!persisted.includes(first.token));
  assert.equal((await revoke('owner')).status,403);
  for (const token of [first.token,owner,store.integrationToken]) {
    assert.notEqual((await api('/api/mcp/devices/issue',token,{name:'denied'})).status,200);
  }
  for (const token of [store.integrationToken,store.token,'invalid']) assert.equal((await api('/mcp',token)).status,401);
  assert.equal((await api('/mcp',owner,{}, {Origin:'https://invalid.example'})).status,403);
  const client = new Client({name:'test',version:'1'});
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'),{requestInit:{headers:{Authorization:'Bearer ' + first.token}}}));
  t.after(()=>client.close());
  const names = (await client.listTools()).tools.map(tool=>tool.name).sort();
  assert.deepEqual(names,['qq_broadcast','qq_morning_test','qq_notify','qq_status','qq_weather_briefing','qq_weather_preview']);
  const result = await client.callTool({name:'qq_status',arguments:{}});
  assert.equal(JSON.parse(result.content[0].text).ok,true);
  assert.equal((await revoke(first.id)).status,200);
  await assert.rejects(client.listTools(),/401|Unauthorized/i);
  const restored = new McpDevices(home);
  assert.equal(await restored.authorized('Bearer '+first.token),false);
  for (const token of [owner,second.token]) assert.equal(await restored.authorized('Bearer '+token),true);
  const listed = await (await api('/api/mcp/devices',store.token)).json();
  assert.equal(listed.devices.find(row => row.id === first.id).revokedAt !== null,true);
  assert(!JSON.stringify(listed).includes('hash'));
});
