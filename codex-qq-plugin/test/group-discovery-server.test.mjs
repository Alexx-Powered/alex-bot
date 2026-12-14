import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {WebSocketServer} from 'ws';
import {createBridgeServer} from '../src/server.mjs';

test('a roster alone exposes a manageable ordinary group and saves its own timed subscription',async t=>{
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'qq-roster-'));
  t.after(()=>fs.rm(home,{recursive:true,force:true,maxRetries:4}));
  const socketPath=process.platform==='win32'?'\\\\.\\pipe\\qq-roster-'+randomUUID():path.join(home,'groups.sock');
  const gateway=http.createServer(), ws=new WebSocketServer({server:gateway,path:'/groups'});
  const wire=[];
  const subscribed=once(ws,'connection').then(([peer])=>{
    peer.on('message',raw=>wire.push(JSON.parse(raw)));
    peer.send(JSON.stringify({type:'roster',account:'10001',groups:[{number:'10002',name:'同名群'}]}));
  });
  gateway.listen(socketPath);await once(gateway,'listening');
  t.after(async()=>{ws.close();await new Promise(resolve=>gateway.close(resolve));});
  const previous=process.env.QQ_GROUP_CHANNEL_SOCKET;
  process.env.QQ_GROUP_CHANNEL_SOCKET=socketPath;
  let state={version:1,ownerId:'owner',paused:false,attempts:[],deliveries:[],incoming:[],
    allowedGroups:[{id:'official-id',name:'同名群'}],grayGroups:[]};
  const store={token:'a'.repeat(64),integrationToken:'b'.repeat(64),init:async()=>{},readCredentials:async()=>null,
    loadState:async()=>structuredClone(state),saveState:async updated=>{state=structuredClone(updated);}};
  let app;
  try{
    app=await createBridgeServer({home,port:0,store,adapterFactory:()=>({
      status:()=>({state:'connected'}),disconnect:async()=>{},send:()=>assert.fail('unexpected official QQ message')})});
  }finally{
    if(previous===undefined)delete process.env.QQ_GROUP_CHANNEL_SOCKET;
    else process.env.QQ_GROUP_CHANNEL_SOCKET=previous;
  }
  try{
    const port=await app.listen();
    const request=async(route,data)=>new Promise((resolve,reject)=>{
      const req=http.request({host:'127.0.0.1',port,path:'/api/'+route,method:data?'POST':'GET',
        headers:{Authorization:'Bearer '+store.token,'Content-Type':'application/json'}},res=>{
        let body='';res.setEncoding('utf8');res.on('data',chunk=>{body+=chunk;});
        res.on('end',()=>{try{resolve(JSON.parse(body));}catch(e){reject(e);}});
      });
      req.on('error',reject);req.end(data?JSON.stringify(data):undefined);
    });
    await subscribed;
    let view;
    for(let i=0;i<50;i++){
      view=await request('status');
      if(view.groupConnections.discoveredGroups.length)break;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    const [group]=view.groupConnections.discoveredGroups;
    assert.equal(group.number,'10002');assert.equal(group.enabled,false);
    assert.equal(view.core.allowedGroups.length,1);
    const official=view.core.allowedGroups[0];
    assert.notEqual(official.groupKey,group.groupKey);
    const keys=[group.groupKey,official.groupKey];
    assert.equal((await request('group/order',{keys,revision:view.groupConnections.orderRevision})).ok,true);
    view=await request('status');
    assert.deepEqual(view.groupConnections.groups.map(g=>g.groupKey),keys);
    assert.equal(view.core.allowedGroups.length,1);
    assert.equal(view.groupConnections.discoveredGroups[0].enabled,false);
    assert.equal(view.groupConnections.groups.find(r=>r.groupKey===group.groupKey).official,'unlinked');
    assert.deepEqual((await request('group/'+group.groupKey+'/delivery-log')).entries,[]);
    const saved=await request('group/features',{groupKey:group.groupKey,enabled:true,
      features:{...group.features,morningWeather:true},morningSchedule:{location:'',time:'08:15'}});
    assert.equal(saved.ok,true);
    view=await request('status');
    assert.equal(view.groupConnections.discoveredGroups.length,0);
    assert.deepEqual(view.groupConnections.groups.map(g=>g.groupKey),keys);
    assert.deepEqual(view.core.allowedGroups.find(g=>g.groupKey===official.groupKey),official);
    assert.equal(view.core.allowedGroups.find(g=>g.groupKey===group.groupKey).morningSchedule.time,'08:15');
    assert.equal(view.groupConnections.groups.find(r=>r.groupKey===group.groupKey).active,'milky');
    assert.ok(wire.every(f=>f.type==='subscriptions'&&f.verification===null));
  }finally{await app.close();}
});
