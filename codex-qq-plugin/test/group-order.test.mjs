import {strict as assert} from 'node:assert';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import http from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {GroupOrder} from '../src/group-order.mjs';
import {createBridgeServer} from '../src/server.mjs';

async function workspace(t) {
  const home = await mkdtemp(join(tmpdir(), 'alex-group-order-'));
  t.after(() => rm(home, {recursive:true,force:true,maxRetries:3}));
  return home;
}
const roster = (...keys) => ({groups:keys.map(groupKey => ({groupKey}))});
const ids = rows => rows.map(r => r.groupKey);

test('order survives renames, server restarts and temporary directory loss, with new groups last', async t => {
  const home = await workspace(t);
  const [a,b,c,d] = ['a','b','c','d'].map(ch=>ch.repeat(64));
  const live = roster(a,b,c);
  const prefs = new GroupOrder(home);
  await prefs.init();
  const revision = prefs.connections(live).orderRevision;
  assert.ok((await prefs.save({revision,keys:[c,b,a]}, live)).ok);
  assert.deepEqual(ids(live.groups),[a,b,c]);
  const partial = roster(a,c);
  const revision2 = prefs.connections(partial).orderRevision;
  assert.ok((await prefs.save({revision:revision2,keys:[a,c]}, partial)).ok);
  const reopened = new GroupOrder(home);
  await reopened.init();
  const again = roster(c,d,b,a);
  again.groups[0].name = '改名后的群';
  assert.deepEqual(ids(reopened.connections(again).groups),[a,b,c,d]);
  const old = reopened.connections(again).orderRevision;
  assert.equal((await reopened.save({revision:old,keys:[c,d,b,a]},live)).code,'GROUP_ORDER_CHANGED');
});

test('a corrupt order preference leaves the live directory usable without overwriting the file', async t => {
  const home = await workspace(t);
  await mkdir(join(home,'.private'));
  const file = join(home,'.private','group-order.json');
  await writeFile(file,'bad');
  const order = new GroupOrder(home);
  await order.init();
  const state = roster('e'.repeat(64),'f'.repeat(64));
  assert.equal(order.connections(state).orderRevision,null);
  assert.deepEqual(order.connections(state).groups,state.groups);
  assert.equal((await order.save({},state)).code,'GROUP_ORDER_UNAVAILABLE');
  assert.equal(await readFile(file,'utf8'),'bad');
});

test('only admin can save a complete permutation, even while paused, without changing delivery or access',async t=>{
  const home=await workspace(t);
  const state={version:1,ownerId:'owner',paused:true,attempts:[],deliveries:[],incoming:[],
    allowedGroups:[{id:'one',name:'同名群'},{id:'two',name:'同名群',enabled:false}],
    grayGroups:[{id:'three',name:'其他群'}]};
  let writes=0;
  const store={token:'a'.repeat(64), integrationToken:'b'.repeat(64),
    init:async()=>{},readCredentials:async()=>null,loadState:async()=>structuredClone(state),
    saveState:async()=>{writes++;}};
  const app=await createBridgeServer({port:0,home,store,adapterFactory:()=>({
    status:()=>({state:'disconnected'}),disconnect:async()=>{},send:async()=>assert.fail('no QQ send')})});
  try {
    const port=await app.listen();
    const call=(path,data,token=store.token)=>new Promise((resolve,reject)=>{
      const r=http.request({host:'127.0.0.1',port,path:'/api/'+path,method:data?'POST':'GET',
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}},res=>{
        let buf='';res.setEncoding('utf8');res.on('data',x=>buf+=x);
        res.on('end',()=>resolve({status:res.statusCode,...JSON.parse(buf)}));
      });
      r.on('error',reject);r.end(data?JSON.stringify(data):undefined);
    });
    const before=await call('status');
    const baselineWrites=writes;
    const [a,b,c]=ids(before.groupConnections.groups);
    const input={keys:[c,b,a], revision:before.groupConnections.orderRevision};
    const post=(data,token)=>call('group/order',data,token);
    assert.equal((await post(input,'wrong')).status,401);
    assert.equal((await post(input,store.integrationToken)).status,403);
    for(const keys of [[a,a,b],[c,b],['0'.repeat(64),b,c],[a,b,c,'x'],null]) {
      assert.equal((await post({...input,keys})).code,'INVALID_INPUT');
    }
    assert.equal((await post({...input,features:{}})).code,'INVALID_INPUT');
    assert.equal((await post(input)).code,'GROUP_ORDER_SAVED');
    assert.equal((await post(input)).code,'GROUP_ORDER_CHANGED');
    const after=await call('status');
    assert.deepEqual(ids(after.groupConnections.groups),[c,b,a]);
    assert.deepEqual(after.core.allowedGroups,before.core.allowedGroups);
    assert.deepEqual(after.core.grayGroups,before.core.grayGroups);
    assert.equal(after.core.paused,true);
    assert.deepEqual(ids(app.core.weatherAlertTargets()),[undefined,a,b]);
    for(const view of [after.weatherAlerts,after.glow,await call('glow/status'),await call('weather-alerts/status')]){
      assert.deepEqual(ids(view.targets),[undefined,b,a]);
    }
    assert.deepEqual(ids(app.core.groupRoutes().map(r=>({groupKey:r.key}))),[a,b,c]);
    assert.equal(writes,baselineWrites,'sorting must not write to the send ledger');
    assert.equal((await call('status',undefined,store.integrationToken)).groupConnections,undefined);
  } finally {await app.close();}
});
