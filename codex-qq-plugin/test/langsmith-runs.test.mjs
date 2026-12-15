import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {langsmithRuns, parentId} from '../ops/langsmith-runs.mjs';

const projectId = randomUUID(), root = randomUUID(), parent = randomUUID(), id = randomUUID();
const config = {enabled:true, project:'监控 A', apiKey:'test-only', workspaceId:randomUUID(),
  endpoint:'https://api.smith.langchain.com'};
const session = {id:projectId, name:config.project};
const page = (...items) => ({items, next_cursor:null});
const start = '2026-10-01T01:02:03.001Z', end = '2026-12-09T00:00:00Z';

function fixture(replies, settings = config) {
  const requests = [], waits = [];
  const reader = langsmithRuns(settings, {
    wait:async ms => { waits.push(ms); },
    fetchImpl:async (path, options) => {
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers['x-api-key'], settings.apiKey);
      assert.equal(options.headers['x-tenant-id'], settings.workspaceId || undefined);
      assert.ok(options.signal instanceof AbortSignal);
      const url = new URL(path);
      assert.equal(url.origin, settings.endpoint);
      requests.push({method:options.method, path:url.pathname, params:url.searchParams,
        body:options.body && JSON.parse(options.body)});
      const result = replies.shift();
      assert.ok(result, 'unexpected request');
      return result instanceof Response ? result : Response.json(result);
    },
  });
  return {reader, requests, waits};
}

test('resolves the exact project once and follows v2 cursors without changing the query', async () => {
  const opaque = 'next+/=?%';
  const {reader,requests} = fixture([
    {items:[{name:'another',id:randomUUID()}],next_cursor:opaque}, page(session),
    {items:[{id:root}],next_cursor:opaque}, page({id}), page({id:root}),
  ]);
  const args = {minStartTime:start, maxStartTime:end, traceId:root, isRoot:false,
    filter:'eq(name,"tool")', traceFilter:'eq(name,"qq.response")', pageSize:2, selects:['NAME','TRACE_ID']};
  const rows = await Array.fromAsync(reader.query(args));
  assert.deepEqual(rows, [{id:root},{id}]);
  await Array.fromAsync(reader.query({minStartTime:start, isRoot:true}));
  assert.deepEqual(requests.map(r=>[r.method,r.path]), [
    ['GET','/api/v2/sessions'], ['GET','/api/v2/sessions'], ['POST','/api/v2/runs/query'],
    ['POST','/api/v2/runs/query'], ['POST','/api/v2/runs/query'],
  ]);
  assert.equal(requests[0].params.get('name'), config.project);
  assert.equal(requests[1].params.get('cursor'), opaque);
  assert.deepEqual(requests[2].body,{project_ids:[projectId],min_start_time:start,max_start_time:end,
    trace_id:root,is_root:false,filter:args.filter,trace_filter:args.traceFilter,page_size:2,selects:['ID','NAME','TRACE_ID']});
  assert.deepEqual(requests[3].body,{...requests[2].body,cursor:opaque});
  assert.deepEqual(requests[4].body.selects,['ID']);
});

test('v2 retrieval scopes the run, repeats field selectors and recovers the immediate parent', async () => {
  const row = {id,project_id:projectId,trace_id:root,parent_run_ids:[root,parent],metadata:{duration_ms:10.15}};
  const {reader, requests} = fixture([page(session), row],
    {...config,endpoint:'https://eu.api.smith.langchain.com',workspaceId:''});
  const result = await reader.retrieve(id,{startTime:start,selects:['METADATA','PARENT_RUN_IDS','TRACE_ID','ID']});
  const r = requests[1];
  assert.equal(r.path,'/api/v2/runs/'+id);
  assert.equal(r.method,'GET');
  assert.equal(r.params.get('project_id'),projectId);
  assert.equal(r.params.get('start_time'),start);
  assert.deepEqual(r.params.getAll('selects'),['ID','METADATA','PARENT_RUN_IDS','TRACE_ID']);
  assert.equal(parentId(result),parent);
  assert.equal(result.metadata.duration_ms,10.15);
  assert.equal(parentId({parent_run_ids:[]}),null);
  assert.equal(parentId({}),null);
  const prefix = '/o/'+config.workspaceId+'/projects/p/'+projectId;
  for (const app_path of [prefix+'/trace/'+root+'/run/'+id,prefix+'/r/'+id]) {
    assert.equal(reader.link({...row,app_path}),'https://eu.smith.langchain.com'+app_path+'?trace_id='+root);
    assert.throws(()=>reader.link({...row,app_path:'https://example.com'+app_path}),/LINK_INVALID/);
  }
});

test('fail closed on an unapproved region, malformed request or wrong project and run', async () => {
  for (const bad of [{enabled:false},{endpoint:config.endpoint+'.example.com'},{apiKey:''},{workspaceId:'broken'}])
    assert.throws(()=>langsmithRuns({...config,...bad}),/CONFIG_INVALID/);
  const {reader,requests} = fixture([page(session),{id:root},{id,project_id:randomUUID()}]);
  await assert.rejects(reader.retrieve('../id'),/RUN_INVALID/);
  await assert.rejects(Array.fromAsync(reader.query({})),/QUERY_INVALID/);
  await assert.rejects(Array.fromAsync(reader.query({minStartTime:start,selects:['inputs']})),/FIELDS_INVALID/);
  await assert.rejects(Array.fromAsync(reader.query({minStartTime:end,maxStartTime:start})),/QUERY_INVALID/);
  assert.equal(requests.length,0);
  await assert.rejects(reader.retrieve(id),/RUN_MISMATCH/);
  await assert.rejects(reader.retrieve(id),/RUN_INVALID/);
  await assert.rejects(fixture([page()]).reader.projectId(),/PROJECT_NOT_FOUND/);
});

test('rejects legacy response envelopes and cursor loops rather than truncating results', async () => {
  const cursorPage = {items:[],next_cursor:'repeated'};
  for (const [responses,code] of [
    [[{runs:[],cursors:{}}],/PAGE_INVALID/],
    [[cursorPage,cursorPage],/CURSOR_INVALID/],
    [[{items:[],next_cursor:5}],/CURSOR_INVALID/],
  ]) {
    const {reader} = fixture([page(session),...responses]);
    await assert.rejects(Array.fromAsync(reader.query({minStartTime:start})), code);
  }
});

test('transient throttling and ingestion lag retry only the same v2 request', async () => {
  const {reader,requests,waits} = fixture([page(session),
    new Response(null,{status:429,headers:{'retry-after':'1.5'}}),
    new Response(null,{status:404}), {id}]);
  assert.equal((await reader.retrieve(id,{attempts:2,delayMs:250})).id,id);
  assert.deepEqual(waits,[1500,250]);
  assert.deepEqual(requests[1],requests[2]);
  assert.deepEqual(requests[2],requests[3]);
  assert.deepEqual(requests[1].params.getAll('selects'),['ID']);
});

test('no fallback on HTTP errors, no response body or credentials in diagnostics', async () => {
  for (const status of [401,403,404,410,429,503]) {
    const {reader,requests} = fixture([page(session),new Response('private data',{status,headers:{'retry-after':'500'}})]);
    await assert.rejects(reader.retrieve(id),{message:'LANGSMITH_HTTP_'+status});
    assert.equal(requests.length,2);
    assert.equal(requests[1].path,'/api/v2/runs/'+id);
  }
});
