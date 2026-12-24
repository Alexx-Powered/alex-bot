import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {APP_ROOT, pythonExecutable} from '../src/runtime-paths.mjs';
import {renderWeatherAlert, weatherAlertHeading, weatherAlertRegion} from '../src/weather-alert-image.mjs';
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
    for code,stamp,hazard,color,body,*verb in rows:
        if not code:
            all_rows=[];previous=[]
            result.append({'ok':True,'schema':'weather.alerts.v1','alerts':[],'checkedAt':Clock.now().isoformat()})
            continue
        head = (verb[1] if len(verb)>1 else '') + '气象台' + (verb[0] if verb else '发布') + hazard + color + '预警'
        all_rows.append(dict(id=code+'41600000_20261215'+stamp+'00',headline=head,title=head,
                             type={'暴雪':'p0006','暴雨':'p0002','大风':'p0007','雷电':'p0009','寒潮':'p0004'}.get(hazard,'p0011') + ('004' if color=='蓝色' else '003'),
                             description=head+'：'+body,effective='2026/12/15 08:00'))
        with patch.object(w,'fetch_feed',return_value={'code':0,'data':all_rows}):
            page = w.weather_alerts.invoke({'action':'poll','codes':codes,'previous':previous})
        assert page['ok']
        previous = [{k:a[k] for k in ('series','fingerprint','severity','color','publishedAt')} for a in page['alerts']]
        result.append(page)
print(json.dumps(result,ensure_ascii=True))
`;
function snapshots(codes,inputRows=rows) {
  return JSON.parse(execFileSync(pythonExecutable(),['-B','-c',script],{
    input:JSON.stringify([inputRows,codes]),cwd:path.join(APP_ROOT,'python'),encoding:'utf8',
    timeout:30000,env:{...process.env,PYTHONUTF8:'1',LANGSMITH_TRACING:'false',LANGCHAIN_TRACING_V2:'false'},
  }));
}
const feed=snapshots([city]);
const current=i=>feed[i].alerts.find(a=>a.code===rows[i][0]&&a.hazard===rows[i][2]);

async function fixture(t, pages=feed, codes=[city], results=[]) {
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'qq-city-warnings-'));
  const file=path.join(home,'.private','weather-alerts.json');
  const delivered=[];
  let i=0,service;
  const core={weatherAlertTargets:()=>[{key:target,allowed:true}],status:()=>({paused:false}),
    async notifyWeatherAlert({image,authorize}) {
      assert.equal(authorize(),true);
      if(results.length)return results.shift();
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

const rain=(code,time,body,color='蓝色')=>[code,time,'暴雨',color,'预计今天上午到傍晚，'+body];
const summer=[
  rain(city,'0759','江宁等地6小时雨量50毫米。'),
  rain('320111','0803','我区江浦等地6小时雨量50毫米。'),
  rain('320115','0822','我区谷里等地6小时雨量50毫米。'),
  rain('320115','0827','我区谷里等地6小时雨量70毫米。','黄色'),
  rain('320111','0831','原预警解除。').concat('解除'),
  rain('320115','0835','我区谷里等地6小时雨量80毫米。','黄色'),
  rain('320118','0837','我区将出现新一轮暴雨，6小时雨量50毫米。'),
];
const july=snapshots([city],summer);
test('summer: immediate first, silent peers, escalation with current districts, lift and new wave',async t=>{
  const a=await fixture(t,july);
  const counts=[];
  for(let i=0;i<july.length;i++){a.restart();counts.push(await a.poll(i));}
  assert.deepEqual(counts,[1,0,0,1,1,1,1]);
  assert.equal(a.delivered[1].change,'升级');
  assert.deepEqual(a.delivered[1].bulletins.map(b=>b.code),['320115','320111',city]);
  assert.equal(a.delivered[2].change,'解除');
  assert.deepEqual(a.delivered[3].bulletins.map(b=>b.code),['320115',city]);
  assert.equal(a.delivered[4].bulletins,undefined);
  assert.equal((await a.read()).history.filter(h=>h.state==='covered').length,2);
});
test('three fresh stations form one real PNG, persist all claims and do not resend after restart',async t=>{
  const a=await fixture(t,[july[2]]);
  assert.equal(await a.poll(0),1);
  const event=a.delivered[0];
  assert.deepEqual(event.bulletins.map(b=>b.code),['320115','320111',city]);
  const image=await renderWeatherAlert(event);
  assert.equal(image.buffer.toString('ascii',1,4),'PNG');
  assert.ok(image.buffer.length<5*1024*1024);
  assert.equal((await a.read()).history.filter(r=>r.state==='sent').length,3);
  a.restart();
  assert.equal(await a.poll(0),0);
});
test('retryable batch releases all claims, uncertain batch protects all members',async t=>{
  const a=await fixture(t,[july[2]],[city],[{ok:false,code:'RATE_LIMIT_TARGET'}]);
  assert.equal(await a.poll(0),0);
  assert.equal((await a.read()).history.length,0);
  assert.equal(Object.keys((await a.read()).pending).length,3);
  a.restart();assert.equal(await a.poll(0),1);
  const b=await fixture(t,[july[2]],[city],[{ok:false,code:'QQ_SEND_TIMEOUT',deliveryState:'uncertain'}]);
  assert.equal(await b.poll(0),0);
  assert.equal((await b.read()).history.filter(h=>h.state==='uncertain').length,3);
  b.restart();assert.equal(await b.poll(0),0);
});
test('same wording: signing words, a source gap, expiry and extension bypass both matchers',async t=>{
  const lightning=(time,verb='发布')=>['320115',time,'雷电','黄色','预计未来6小时内我区将出现雷电。',verb];
  const wind=time=>['320115',time,'大风','蓝色','预计未来12小时我区阵风8级。'];
  const sequence=[lightning('0700'),lightning('0704','继续发布'),lightning('0708','再次发布'),
    ['',0,0,0,0],lightning('0711'),lightning('0727'),lightning('1030'),wind('0600'),wind('1010')];
  const a=await fixture(t,snapshots([city],sequence));
  const counts=[];
  for(let i=0;i<sequence.length;i++){a.restart();counts.push(await a.poll(i));}
  assert.deepEqual(counts,[1,0,1,0,1,1,1,1,1]);
});
test('wind increase, extra risk, explicit expansion, current city and direct district remain visible',async t=>{
  const storm=(code,stamp,extra)=>[code,stamp,'强对流','黄色','预计未来6小时内有雷电，'+extra];
  const peers=[storm('320111','0800','阵风8级。'),storm('320115','0802','阵风8级。'),
    storm('320118','0804','阵风10级。'),storm('320117','0806','阵风10级并伴冰雹。'),
    storm(city,'0808','影响范围扩大，阵风10级。')];
  const a=await fixture(t,snapshots([city],peers));
  for(const [i,n] of [1,1,1,1,1].entries())assert.equal(await a.poll(i),n);
  assert.equal(weatherAlertHeading(a.delivered[1]).label,'补充');
  assert.equal(a.delivered.at(-1).bulletins.length,5);
  const codes=[city,'320115'], b=await fixture(t,snapshots(codes,peers),codes);
  assert.equal(await b.poll(0),1);
  assert.equal(await b.poll(1),1);
  assert.deepEqual(b.delivered[1].matches.map(m=>m.area.code),['320115']);
});


test('the first window is fixed even for a multi-issuer initial image, across restart',async t=>{
  const sequence=[...summer.slice(0,3),rain('320117','0859','我区永阳等地6小时雨量50毫米。')];
  const frames=snapshots([city],sequence);
  const a=await fixture(t,[frames[2],frames[3]]);
  assert.equal(await a.poll(0),1);
  a.restart();
  assert.equal(await a.poll(1),1);
  assert.equal(a.delivered[1].code,'320117');
  assert.equal(a.delivered[1].bulletins,undefined);
});

test('a widening forecast or renewed rain opens a send, old receivers cannot mask a new wave',async t=>{
  const sequence=[
    rain('320111','0759','江浦等地6小时雨量50毫米。'),
    rain(city,'0802','全市6小时雨量50毫米。'),
    rain('320115','0807','我区6小时雨量40毫米。').concat('再次发布'),
    rain('320117','0811','我区6小时雨量45毫米。'),
  ];
  const a=await fixture(t,snapshots([city],sequence));
  for(let i=0;i<sequence.length;i++)assert.equal(await a.poll(i),1);
  assert.equal(a.delivered[2].bulletins,undefined);
  assert.deepEqual(a.delivered[3].bulletins.map(b=>b.code),['320117','320115']);
});

// Abbreviated local examples with the calendar and temperature syntax seen
// in the December 24 Nanjing feed. No network or production destinations.
const cold=(code,stamp,place,scope,high=9,days='15日至17日')=>[code,stamp,'寒潮','蓝色',
  `预计${days}${scope}48小时最低气温将下降8℃到${high}℃，陆上5到7级、水面7到8级大风。`,'发布',place];
const districts=[
  cold('320106','0800','鼓楼区','我区各街道'),
  cold('320115','0808','南京市江宁区','我区东山、谷里等街道'),
  cold('320116','0812','六合区','我区竹镇、龙袍'),
  cold('320111','0816','浦口区','我区江浦街道'),
];
const municipal=cold(city,'0818','南京市','全市各区大部分街道');
const winter=snapshots([city],[...districts,municipal,
  cold('320117','0825','溧水区','我区各街道',12),
  cold('320118','0830','高淳区','我区各街道',9,'18日至19日')]);

test('one district lead and a single city supplement survive restarts, with stronger or later outlooks preserved',async t=>{
  const f=await fixture(t,winter);
  for(const [i,n] of [1,1,0,0,0,1,1].entries()){
    f.restart();
    assert.equal(await f.poll(i),n,'poll '+i);
  }
  assert.deepEqual(f.delivered.slice(0,2).map(weatherAlertRegion),['南京鼓楼区','南京市']);
  assert.equal(weatherAlertHeading(f.delivered[1]).label,'补充');
  assert.equal(f.delivered[1].issuer,'南京市江宁区气象台');
  assert.deepEqual(f.delivered[1].bulletins.map(b=>b.code),['320115','320106']);
  assert.deepEqual(f.delivered.slice(2).map(a=>a.code),['320117','320118']);
  const {history,pending}=await f.read();
  assert.equal(history[0].observation.ends[city],history[1].observation.ends[city]);
  assert.deepEqual(pending,{});
});

test('city first covers staggered districts, including upgrade of a legacy receipt without parsed dates',async t=>{
  const pages=snapshots([city],[[city,'0750',...municipal.slice(2)],...districts]);
  const f=await fixture(t,pages);
  assert.equal(await f.poll(0),1);
  assert.equal(weatherAlertRegion(f.delivered[0]),'南京市');
  const disk=await f.read(), first=disk.history[0].observation;
  delete first.city;
  delete first.event.wave.end;
  await fs.writeFile(f.file,JSON.stringify(disk));
  for(let i=1;i<pages.length;i++){f.restart();assert.equal(await f.poll(i),0);}
  assert.equal((await f.read()).history.filter(r=>r.state==='covered').length,4);
});

test('official city supplement keeps the first deadline, a calendar extension opens another wave',async t=>{
  const pages=snapshots([city],[districts[0],municipal,
    cold('320117','0825','溧水区','我区各街道',9,'15日至18日')]);
  const f=await fixture(t,pages);
  for(let i=0;i<pages.length;i++)assert.equal(await f.poll(i),1);
  assert.equal(weatherAlertHeading(f.delivered[1]).label,'补充');
  assert.equal(weatherAlertRegion(f.delivered[1]),'南京市');
  const {history}=await f.read();
  assert.equal(history[0].observation.ends[city],history[1].observation.ends[city]);
  assert.equal(f.delivered[2].code,'320117');
});

test('district lead may leave the snapshot and a retryable city follow-up is still sent only once',async t=>{
  const pages=winter.slice(0,4).map(page=>({...page,alerts:[page.alerts.at(-1)]}));
  const results=[],f=await fixture(t,pages,[city],results);
  assert.equal(await f.poll(0),1);
  results.push({ok:false,code:'RATE_LIMIT_TARGET'});
  assert.equal(await f.poll(1),0);
  f.restart();
  assert.equal(await f.poll(1),1);
  assert.equal(weatherAlertRegion(f.delivered[1]),'南京市');
  assert.equal(f.delivered[1].bulletins,undefined);
  for(const i of [2,3]){f.restart();assert.equal(await f.poll(i),0);}
});

test('incomplete snow bulletins stay in the local batch without prolonging the first deadline',async t=>{
  const pages=snapshots([city],[
    ['320115','0759','暴雪','蓝色','今天夜里到明天上午我区有大雪。'],
    ['320116','0810','暴雪','蓝色','今天夜里到明天上午我区有大到暴雪。'],
    ['320117','0820','暴雪','蓝色','今天夜里到明天上午我区部分街道有暴雪。'],
    ['320118','1059','暴雪','蓝色','今天夜里到明天上午我区有暴雪。'],
  ]);
  const f=await fixture(t,pages);
  for(const [i,n] of [1,1,0,1].entries()){f.restart();assert.equal(await f.poll(i),n);}
});
