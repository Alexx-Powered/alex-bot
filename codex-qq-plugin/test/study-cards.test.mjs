import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {APP_ROOT,pythonExecutable} from '../src/runtime-paths.mjs';
import {PythonAgentWorker} from '../src/python-agent.mjs';
import {campusFailure} from '../src/campus-service.mjs';
import {Telemetry,measureSpan,recordCampusResult,setTraceMessage} from '../src/telemetry.mjs';

test('study cards cross the real worker boundary and distinguish a delivered failure from success',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'study-cards-'));
  const script=path.join(home,'offline.py');
  // Pin the lookup clock and forbid model/network use, including the optional card explanation.
  await writeFile(script,[
    'import sys','sys.path.insert(0,'+JSON.stringify(path.join(APP_ROOT,'python'))+')',
    'import agent_worker, worker_campus, campus_worker, os',
    'from datetime import datetime',
    'class Fixed(datetime):',
    '    @classmethod',
    '    def now(cls,tz=None):return cls(2026,12,12,12,44,tzinfo=tz)',
    'worker_campus.datetime=Fixed',
    'def forbidden(*args,**kwargs):os._exit(42)',
    'from test_agent_worker import ScriptedModel,call',
    "model=ScriptedModel(responses=[call('buaa_classroom_recommend',{'building':'新主楼','regions':['F']}),call('clarify_or_ignore',{'reason':'ignore'})])",
    'agent_worker.default_model_factory=lambda _:model',
    'original=agent_worker.Runner._run',
    "agent_worker.Runner._run=lambda self,p: {'explanation':''} if p.get('type')=='campus_advice' else original(self,p)",
    'campus_worker.browser_collect=forbidden',
    'agent_worker.main()'
  ].join('\n'));
  const worker=new PythonAgentWorker({home,workerPath:script,pythonPath:pythonExecutable()});
  t.after(()=>{worker.close();return rm(home,{recursive:true,force:true,maxRetries:12,retryDelay:100});});
  const runs=[];
  const tracing=new Telemetry({home,configStore:{read:async()=>({enabled:true,apiKey:'fixture-key',project:'offline',endpoint:'https://api.smith.langchain.com'})},
    fetchImpl:async(_url,{body})=>{runs.push(JSON.parse(body));return {ok:true};}});
  const today='2026-12-12',now=today+'T12:44:28+08:00';
  const rooms=['F203','F101','A101','主北201'].map(room=>({room,building:room.startsWith('主')?'主楼':'新主楼',
    free_periods:Array.from({length:14},(_,i)=>i+1),busy_periods:[]}));
  const snapshot={...campusFailure('OK',today),ok:true,fetched_at:today+'T07:25:00+08:00',buildings:['主楼','新主楼'],rooms};
  const dir=path.join(home,'.private','campus-output');
  await mkdir(dir,{recursive:true});
  await writeFile(path.join(dir,'memory.json'),JSON.stringify({version:1,snapshots:[snapshot]}));
  const context={scope:'group',access:'white',currentSpeaker:'member-a',groupContext:[]};
  const request=async(text,enabled=false,overrides={})=>tracing.run({scope:'group'},async()=>{
    setTraceMessage(text);
    const result=await measureSpan('agent',()=>worker.run({type:enabled?'request':'fixed_request',replyFormat:'attachment-v1',
      config:enabled?{enabled:true,apiKey:'offline-only',model:'deepseek-flash',baseURL:'https://api.deepseek.com'}:undefined,
      sessionKey:'test-session',now,text,context,...overrides},()=>assert.fail('legacy RPC'),r=>r,
      (feature,name)=>{assert.equal(feature,'campus');assert.equal(name,'buaa_classroom_recommend');return {code:'OK'};},
      {allowed:()=>true}));
    if(result.reply)await measureSpan('qq_send',async()=>({ok:true}));
    return result;
  });
  for(const [text,region,route,n] of [
    ['我要去新主楼F自习','新主楼F座','explicit',2],['新主楼F自习','新主楼F座','explicit',2],
    ['那晚上呢','新主楼F座','followup',2],['换一间','新主楼F座','followup',1],
    ['换成主北','主北','followup',1],['A座呢','新主楼A座','followup',1]
  ]){
    const r=await request(text,text.includes('自习'));
    assert.equal(r.reply?.image?.mimeType,'image/png',JSON.stringify(r.campusTrace));
    assert.equal(r.reply.image.buffer.readUInt32BE(16),1080);
    assert.deepEqual(r.campusTrace.regions,[region]);assert.equal(r.campusTrace.route,route);
    assert.equal(r.campusTrace.candidates,n);
    if(route==='followup')assert.equal(r.campusTrace.session,'evening');
  }
  assert.equal((await request('晚上呢',false,{context:{...context,currentSpeaker:'member-b'}})).kind,'ignore');
  const failed=await request('新主楼G自习');
  assert.equal(failed.campusTrace.code,'CAMPUS_NO_CANDIDATES');
  assert.match(failed.reply.text,/没有可推荐/);
  assert.equal((await request('晚上呢')).kind,'ignore');
  const modelCard=await request('能帮我挑几间F座的教室吗',true);
  assert.equal(modelCard.campusTrace.route,'model');
  assert.deepEqual(modelCard.campusTrace.regions,['新主楼F座']);
  assert.equal(modelCard.reply.image.mimeType,'image/png');
  assert.equal((await request('我在新主楼F自习',true)).kind,'ignore');
  await tracing.run({scope:'group'},async()=>{
    recordCampusResult('buaa_classroom_recommend',{code:'CAMPUS_secret-value',regions:['secret-value','主M'],
      route:'secret-value',date:'secret-value',session:'secret-value',view:'secret-value',candidates:99,raw:'secret-value'});
  });
  for(let i=0;i<300;i++){
    const state=await tracing.status();if(!state.langsmith.pending&&state.local.lastCode==='SAVED')break;
    await delay(10);
  }
  const cards=runs.filter(r=>r.name==='qq.campus.query');
  assert.equal(cards.length,8);
  assert.ok(runs.some(r=>!r.parent_run_id&&r.inputs.message==='我在新主楼F自习'&&r.inputs.decision==='ignore'));
  assert.deepEqual(cards[0].inputs,{message:'我要去新主楼F自习',tool:'buaa_classroom_recommend',regions:['新主楼F座'],
    date:today,session:'now',view:'compact',route:'explicit'});
  assert.deepEqual(cards[0].outputs,{ok:true,code:'OK',candidates:2,topGrade:'S',topUntil:'22:15'});
  assert.equal(cards[0].error,undefined);
  assert.equal(cards[3].inputs.route,'followup');
  const last=cards.at(-2);
  assert.match(last.error,/CAMPUS_NO_CANDIDATES/);
  assert.deepEqual(last.outputs,{ok:false,code:'CAMPUS_NO_CANDIDATES',candidates:0});
  assert.ok(runs.some(r=>r.trace_id===last.id&&r.name==='qq_send'&&!r.error));
  assert.doesNotMatch(JSON.stringify(runs),/secret-value|test-session|member-a|offline-only|F203|F101/);
  assert.doesNotMatch(await readFile(path.join(home,'.private','telemetry','recent.json'),'utf8'),/新主楼|F203|buaa_classroom|自习/);
});
