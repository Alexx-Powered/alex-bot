import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeWind,summarizeWeather} from '../src/wind-summary.mjs';

test('real LangChain wind tool separates calendar days, handles north wrap and true calm',async()=>{
  const rows=Array.from({length:48},(_,i)=>({windSpeedMs:i<24?2:0,windDirectionDeg:i%2?359:1,windGustMs:i<24?8:0}));
  const result=await summarizeWind(rows);
  assert.match(result[0],/北风.*2–2级.*阵风最大5级/);
  assert.match(result[1],/静风.*0–0级.*阵风最大0级/);
});
test('missing wind stays missing and partial day is identified',async()=>{
  assert.equal(await summarizeWind(Array.from({length:48},()=>({windSpeedMs:null}))),null);
  const result=await summarizeWind([{windSpeedMs:5.5,windDirectionDeg:null}]);
  assert.match(result[0],/风向缺数据.*缺23小时/);assert.equal(result[1],'风速缺数据');
});

test('real combined LangChain worker returns weather even when wind is absent, with the requested date',async()=>{
  const rows=Array.from({length:48},()=>({windSpeedMs:null}));
  const result=await summarizeWeather(rows,{date:'2026-11-04',weatherCode:65});
  assert.deepEqual(result.weatherSummary,{date:'2026-11-04',code:65,icon:'heavy-rain',label:'大雨'});
  assert.deepEqual(result.windBrief,['风速缺数据','风速缺数据']);
  assert.deepEqual(await summarizeWeather(rows,{date:'2026-11-04'}),{windBrief:null,weatherSummary:null});
});

test('real weather worker passes new illustration families without reverting to missing data',async()=>{
  for(const [weatherCode,icon] of [[1,'mostly-sunny'],[51,'drizzle'],[63,'moderate-rain'],[66,'freezing-rain'],
    [75,'heavy-snow'],[82,'heavy-showers'],[85,'snow-showers'],[97,'severe-thunderstorm']]){
    const value=await summarizeWeather([{windSpeedMs:null}],{date:'2026-12-24',weatherCode});
    assert.equal(value.weatherSummary?.icon,icon);
    assert.equal(value.weatherSummary.code,weatherCode);
  }
});

test('the real summary worker uses request time and a separate morning flag, never the next day',async()=>{
  const day='2026-12-25', place={latitude:39.9042,longitude:116.4074};
  const midnight=Date.parse(day+'T00:00:00+08:00');
  const rows=Array.from({length:48},(_,h)=>({
    time:(h<24?day:'2026-12-26')+'T'+String(h%24).padStart(2,'0')+':00:00+08:00',
    windSpeedMs:2,windDirectionDeg:90,windGustMs:6,cloudCoverPct:h<2||h>=24?100:0,
    weatherCode:h<2?3:h>=24?95:0,
  }));
  const query=(h,scheduledMorning=false)=>summarizeWeather(rows,{date:day,place,scheduledMorning,
    weatherCode:3,now:midnight+h*3600000+50*60000}).then(result=>result.weatherSummary);
  assert.deepEqual(await query(7,true),{date:day,fromHour:7,label:'晴',icon:'sunny',code:0});
  rows[6].weatherCode=71;
  assert.equal((await query(7)).note,'清晨有雪');
  rows[15].weatherCode=97;
  const current=await query(17);
  assert.equal(current.fromHour,16);assert.equal(current.label,'晴');
  rows[16].weatherCode=95;
  assert.equal((await query(17)).code,95);
  rows[20].weatherCode=71;
  const morning=await query(7,true);
  assert.equal(morning.code,97);assert.equal(morning.note,'夜间有雪');
});
