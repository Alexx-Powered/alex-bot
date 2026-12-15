import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {APP_ROOT, pythonExecutable} from '../src/runtime-paths.mjs';
import {WeatherAlertsService} from '../src/weather-alerts.mjs';
import {WeatherAlertDeliveryIndex} from '../src/weather-alert-delivery-index.mjs';

// Synthetic, abbreviated bulletins. Exercise real normalization and LangChain,
// with the entire source feed supplied locally and no outbound QQ connection.
const city='320100', district='320118', target='1'.repeat(64);
const rows=[
  ['320118','0800','暴雪','蓝色','预计今天夜里到明天上午，我区多条街道将出现12小时雪量4毫米以上的降雪。'],
  ['320118','0828','道路结冰','黄色','预计今天白天到明天上午，我区将出现道路结冰。'],
  ['320000','0900','暴雪','蓝色','今天到明天白天，南京中南部、常州将出现雪量5毫米的大雪，其中局部雪量10毫米。'],
  ['320118','0923','暴雪','黄色','预计今天白天到夜里我区多地将出现12小时雪量6毫米以上的降雪。'],
  ['320100','0941','暴雪','蓝色','预计今天到明天白天我市中南部将出现12小时5毫米以上的大雪。'],
  ['320117','0952','暴雪','黄色','预计今天到明天白天我区部分地区将出现12小时6毫米以上的降雪。'],
  ['320111','1039','暴雪','蓝色','预计今天到明天白天，我区各街道将出现12小时5毫米以上的大雪。'],
];
const script=String.raw`
import sys,json
from datetime import datetime
from unittest.mock import patch
import weather_alerts as w
class Clock(datetime):
    @classmethod
    def now(cls,tz=None):
        return datetime(2026,12,15,11,tzinfo=w.TZ)
rows, codes = json.load(sys.stdin)
all_rows, result, previous = [], [], []
with patch.object(w,'datetime',Clock), patch('regional_air_alerts.sources',return_value=[]):
    for code,stamp,hazard,color,body in rows:
        head = '气象台发布' + hazard + color + '预警'
        all_rows.append(dict(id=code+'41600000_20261215'+stamp+'00',headline=head,title=head,
                             type=('p0006' if hazard=='暴雪' else 'p0011') + ('004' if color=='蓝色' else '003'),
                             description=head+'：'+body,effective='2026/12/15 08:00'))
        with patch.object(w,'fetch_feed',return_value={'code':0,'data':all_rows}):
            page = w.weather_alerts.invoke({'action':'poll','codes':codes,'previous':previous})
        assert page['ok']
        previous = [{k:a[k] for k in ('series','fingerprint','severity','color','publishedAt')} for a in page['alerts']]
        result.append(page)
print(json.dumps(result,ensure_ascii=True))
`;
function snapshots(codes) {
  return JSON.parse(execFileSync(pythonExecutable(),['-B','-c',script],{
    input:JSON.stringify([rows,codes]),cwd:path.join(APP_ROOT,'python'),encoding:'utf8',
    timeout:30000,env:{...process.env,PYTHONUTF8:'1',LANGSMITH_TRACING:'false',LANGCHAIN_TRACING_V2:'false'},
  }));
}
const feed=snapshots([city]);
const current=i=>feed[i].alerts.find(a=>a.code===rows[i][0]&&a.hazard===rows[i][2]);

async function fixture(t, pages=feed, codes=[city]) {
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'qq-city-warnings-'));
  const file=path.join(home,'.private','weather-alerts.json');
  const delivered=[];
  let i=0,service;
  const core={weatherAlertTargets:()=>[{key:target,allowed:true}],status:()=>({paused:false}),
    async notifyWeatherAlert({image,authorize}) {
      assert.equal(authorize(),true);
      delivered.push(image);
      return {ok:true,code:'SENT'};
    }};
  const worker={run:async p=>p.action==='poll'?pages[i]:{ok:true,area:{code:p.query.split(' ').at(-1),name:'demo'}}};
  const restart=()=>{service?.close();service=new WeatherAlertsService({home,worker,core,
    adapter:{status:()=>({state:'connected'})},render:async event=>event});};
  t.after(async()=>{service.close();await fs.rm(home,{force:true,recursive:true});});
  restart();
  for(const code of codes)await service.configure({targetKey:target,operation:'add',code});
  return {delivered,file,restart,read:async()=>JSON.parse(await fs.readFile(file,'utf8')),
    async poll(n){i=n;const result=await service.poll();assert.equal(result.ok,true,result.code);return result.sent;}};
}

test('city: seven bulletins across restarts produce snow, icing and snow escalation only',async t=>{
  const f=await fixture(t);
  const counts=[];
  for(let i=0;i<feed.length;i++){f.restart();counts.push(await f.poll(i));}
  assert.deepEqual(counts,[1,1,0,1,0,0,0]);
  assert.deepEqual(f.delivered.map(a=>[a.hazard,a.color,a.change]),[
    ['暴雪','蓝色','新增'],['道路结冰','黄色','新增'],['暴雪','黄色','升级']]);
  assert.equal(f.delivered[2].previousColor,'蓝色');
  assert.equal(f.delivered[1].provinceContext.length,0);
  const state=await f.read();
  assert.equal(state.history.filter(r=>r.state==='covered').length,4);
  assert.deepEqual(state.pending,{});
  assert.equal(await f.poll(6),0);
});

test('one snapshot starts at highest rank, without suppressing a specific district subscription',async t=>{
  const f=await fixture(t);
  assert.equal(await f.poll(6),2);
  assert.deepEqual(f.delivered.map(a=>a.color),['黄色','黄色']);
  const g=await fixture(t,snapshots([city,'320117']),[city,'320117']);
  for(let i=0;i<feed.length;i++)await g.poll(i);
  assert.equal(g.delivered.length,4);
  assert.deepEqual(g.delivered.at(-1).matches.map(m=>m.area.code),['320117']);
});

test('existing receipts seed comparable scopes; rejected receipts never silence a different station',async t=>{
  for(const [state,expected] of [['sent',0],['claimed',0],['uncertain',0],['rejected',1]]){
    const f=await fixture(t);
    await f.poll(0);
    const disk=await f.read();
    disk.history[0].state=state;
    delete disk.history[0].observation.city;
    await fs.writeFile(f.file,JSON.stringify(disk));
    f.restart();
    await f.poll(1);
    assert.equal(await f.poll(2),expected,state);
  }
});

test('city coverage respects time, intensity, target and cancellation boundaries',()=>{
  const index=new WeatherAlertDeliveryIndex([]);
  const a=current(0),b=current(2);
  index.add(index.plan(target,a).observation);
  function plan({event={},outlook={},extra={},key=target}={}){
    const copy=structuredClone(b);
    Object.assign(copy.deliveryEvent,event);
    Object.assign(copy.matches[0].cityOutlook,outlook);
    return index.plan(key,{...copy,...extra}).matches.length;
  }
  assert.equal(plan(),0);
  assert.equal(plan({key:'2'.repeat(64)}),1);
  assert.equal(plan({outlook:{strength:9}}),1);
  assert.equal(plan({outlook:{hours:6}}),1);
  assert.equal(plan({outlook:{start:a.matches[0].cityOutlook.end}}),1);
  assert.equal(plan({event:{stamp:a.deliveryEvent.stamp+21600}}),1);
  assert.equal(plan({extra:{change:'降级'}}),1);
  const lifted=structuredClone(b);
  delete lifted.matches[0].cityOutlook;
  lifted.deliveryEvent.stage='解除蓝色';
  lifted.change='解除';
  const result=index.plan(target,lifted);
  assert.equal(result.matches.length,1);
  index.add(result.observation);
  assert.equal(plan({event:{stamp:b.deliveryEvent.stamp+60}}),1);
});

test('a red bulletin in the same snapshot takes priority over merged blue and yellow bulletins',async t=>{
  const page=structuredClone(feed.at(-1));
  const urgent=page.alerts.find(a=>a.code==='320111');
  urgent.color=urgent.deliveryEvent.stage='红色';
  urgent.severity=4;
  delete urgent.matches[0].cityOutlook;
  const f=await fixture(t,[page]);
  await f.poll(0);
  assert.equal(f.delivered[0].color,'红色');
  assert.equal(f.delivered.filter(r=>r.color==='红色').length,1);
});
