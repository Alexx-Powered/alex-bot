import test from 'node:test';
import assert from 'node:assert/strict';
import {createCanvas} from '@napi-rs/canvas';
import {renderWeatherReportImage} from '../src/weather-report-image.mjs';
import {summarizeOutdoor,validOutdoorIndex} from '../src/outdoor-summary.mjs';
import {WeatherCommands} from '../src/weather-commands.mjs';
import {MorningReportService} from '../src/morning-report.mjs';
import {ScheduledMorningWeather} from '../src/morning-weather.mjs';
import {WeatherAlertWorker} from '../src/weather-alert-worker.mjs';

function sample(date='2026-11-03') {
  const city='beijing',start=Date.parse(date+'T00:00:00+08:00');
  const weather={city:{id:city},date,timezone:'Asia/Shanghai',hourly:Array.from({length:48},(_,i)=>({
    time:new Date(start+i*3600000).toISOString(),cloudCoverPct:0,windSpeedMs:1,windGustMs:2,rainMm:0,weatherCode:0,
  }))};
  const air={city:{id:city},timezone:'Asia/Shanghai',hourly:weather.hourly.map(row=>({time:row.time,pm25:10}))};
  return {date,city,weather,air};
}

test('tomorrow advice highlights 全天 even on unsuitable days and keeps reasons before the score',async t=>{
  const context=Object.getPrototypeOf(createCanvas(1,1).getContext('2d'));
  const draw=context.fillText, labels=new Map();
  t.mock.method(context,'fillText',function(value,x,y,maxWidth){
    const width=Math.min(this.measureText(value).width,maxWidth??Infinity);
    const left=this.textAlign==='right'?x-width:this.textAlign==='center'?x-width/2:x;
    if(!labels.has(value))labels.set(value,{left,right:left+width,y});
    return draw.apply(this,arguments);
  });
  const input=sample(),now=Date.parse(input.date+'T00:00:00+08:00')-3600_000;
  for(const pm25 of [10,80,100,165,240]){
    const tied=pm25===80;
    for(const row of input.weather.hourly)row.cloudCoverPct=tied?100:0;
    for(const row of input.air.hourly)row.pm25=pm25;
    const index=await summarizeOutdoor({...input,warning:{hazards:[]}});
    labels.clear();
    await renderWeatherReportImage({morning:tied,inputs:{date:input.date,cities:[input.city],weather:[input.weather],air:input.air,now,outdoorIndex:index}});
    const reason=(index.dailyDanger?.reasons??index.recommendation.causes)?.join('、');
    let words=['明天','全天','宜户外活动'];
    if(pm25===80||pm25===100){
      assert.equal(reason,tied?'PM2.5 偏高、云量较多':'PM2.5 偏高');
      words=['明天','全天','户外条件尚可',reason];
    }else if(reason)words=['明天','全天','不宜户外活动',reason];
    const boxes=[...words,index.displayScore+' 分'].map(word=>{
      assert.ok(labels.has(word),word);
      return labels.get(word);
    });
    for(let i=1;i<boxes.length;i++){
      assert.equal(boxes[i].y,boxes[0].y);
      assert.ok(boxes[i-1].right<boxes[i].left);
    }
  }
});

test('real LangChain bridge scores first day and rejects mismatched or incomplete air',async()=>{
  const input=sample(),result=await summarizeOutdoor(input);
  assert.equal(result.status,'complete');assert.equal(result.gold,true);assert.equal(result.character,'夯');
  assert.equal(validOutdoorIndex(result,input.date,input.city),true);
  for(const row of input.air.hourly.slice(24))row.pm25=500;
  assert.equal((await summarizeOutdoor(input)).score,result.score);
  input.air.hourly=input.air.hourly.slice(0,8);
  assert.equal((await summarizeOutdoor(input)).status,'unknown');
  input.air.city.id='guangzhou';assert.equal((await summarizeOutdoor(input)).status,'unknown');
  assert.equal(validOutdoorIndex({...result,date:'2026-11-04'},input.date,input.city),false);
});

test('weekend card identifies both sources, uses the Chinese footer font and keeps a known afternoon score', async t => {
  const input = sample('2026-12-05');
  input.weather.source = {model:'ecmwf_ifs',provider:'Open-Meteo'};
  input.air.source = {model:'gefs_aerosols'};
  Object.assign(input.weather.hourly[8], {weatherCode:73, snowfallCm:0.28});
  const evaluate = () => summarizeOutdoor({...input,warning:{hazards:[]}});
  const snowy = await evaluate();
  assert.equal(snowy.periods[0].score, snowy.periods[1].score);
  input.weather.hourly[8].snowfallCm = 4.2;
  assert.equal((await evaluate()).periods[0].score, 0);
  input.weather.hourly[8].snowfallCm = null;
  input.weather.hourly[8].weatherCode = 95;
  const partial = await evaluate();
  assert.equal(partial.periods[0].status, 'unknown');
  assert.equal(partial.periods[1].status, 'complete');
  const context = Object.getPrototypeOf(createCanvas(1,1).getContext('2d')), draw = context.fillText;
  const fonts = new Map();
  t.mock.method(context, 'fillText', function(label) {
    fonts.set(label, this.font);
    return draw.apply(this, arguments);
  });
  await renderWeatherReportImage({inputs:{date:input.date,cities:[input.city],weather:[input.weather],air:input.air,
    outdoorIndex:partial,now:Date.parse('2026-12-02T14:34:00+08:00')}});
  assert.ok(fonts.has('天气来源 · ECMWF IFS / Open-Meteo'));
  assert.ok(fonts.has('PM2.5 来源 · NOAA GEFS-Aerosols'));
  assert.match(fonts.get('模型预报 · 北京时间 UTC+8'), /9px .*?(Weather Noto|Alex CJK)/);
  assert.ok([...fonts.keys()].some(label => String(label).includes('仅下午已评级 · ' + partial.periods[1].displayScore + ' 分')));
});

test('a windy forecast with no air source reaches the card with a grade and no invented PM2.5 peak',async()=>{
  const input=sample();
  for(const row of input.weather.hourly)row.windSpeedMs=3.4;
  const result=await summarizeOutdoor({...input,air:null,warning:{hazards:[]}});
  assert.equal(result.grade,'excellent');
  assert.equal(result.score,97.5);
  assert.ok(result.periods.every(p=>p.conditions.pm25Peak===null));
  assert.ok(validOutdoorIndex(result,input.date,input.city));
});

test('daily outdoor advice renders the snow evidence and preserves the hours and dates of rain measurements', async t => {
  const input = sample('2026-12-05'), now = Date.parse('2026-12-02T14:34:00+08:00');
  for (const hr of input.weather.hourly) Object.assign(hr, {rainMm:3, weatherCode:63, precipitationProbabilityPct:100});
  const ctx = Object.getPrototypeOf(createCanvas(1,1).getContext('2d')), draw = ctx.fillText;
  const labels = new Map();
  t.mock.method(ctx,'fillText',function(value,x,y) {
    if (y===383) labels.set(value,x);
    return draw.apply(this,arguments);
  });
  const rate = () => summarizeOutdoor({...input,warning:{hazards:[]}});
  input.weather.weatherSummary = {date:'2026-12-06',code:73};
  assert.equal((await rate()).score,0);
  input.weather.weatherSummary.date = input.date;
  input.weather.hourly[8].rainMm = null;
  for (const [amount,notice] of [[null,'有概率降雪'],[0.28,'有降雪']]) {
    input.weather.hourly[23].snowfallCm = amount;
    const index = await rate();
    assert.equal(index.snowNotice,notice);
    assert.equal(index.periods[0].conditions.rainTotal,null);
    assert.equal(index.periods[1].conditions.rainTotal,18);
    assert.ok(index.periods.every(p=>p.deductions.rain===0));
    labels.clear();
    await renderWeatherReportImage({inputs:{date:input.date,cities:[input.city],weather:[input.weather],air:input.air,now,outdoorIndex:index}});
    assert.ok(labels.get('宜户外活动') < labels.get(notice));
    assert.ok(labels.get(notice) < labels.get(index.displayScore + ' 分'));
  }
});

test('report applies official reds independently of forecasts and deduplicates the pollution reason',async t=>{
  const input=sample();
  input.air.hourly.forEach(row=>row.pm25=230);
  t.mock.method(WeatherAlertWorker.prototype,'forReport',async(city,date)=>{
    assert.equal(city,input.city);assert.equal(date,input.date);return {hazards:['空气重污染','冰雹'],partial:false};
  });
  const commands=new WeatherCommands({now:()=>Date.parse(input.date+'T09:00:00+08:00'),
    weather:async()=>input.weather,air:async()=>input.air,radar:{}});
  const {inputs}=await commands.briefing({cities:['北京'],includeData:true,renderImage:false});
  assert.deepEqual(inputs.outdoorIndex.dailyDanger.reasons,['冰雹红色预警','重污染天气红色预警']);
  assert.equal(inputs.outdoorIndex.score,0);
  const morning=await new ScheduledMorningWeather(commands).briefing({cities:['北京'],renderImage:false,includeData:true,retrySources:false});
  assert.deepEqual(morning.inputs.outdoorIndex.dailyDanger,inputs.outdoorIndex.dailyDanger);
  const airOnly=await summarizeOutdoor({...input,weather:null,warning:{hazards:[]}});
  assert.ok(airOnly.dailyDanger.reasons[0].includes('220'));
  const redOnly=await summarizeOutdoor({...input,weather:null,air:null,warning:{hazards:['雷电'],partial:true}});
  assert.equal(redOnly.score,0);assert.equal(redOnly.warningPartial,true);
});

test('normal tomorrow query and morning report use the new tool without the old exercise worker',async()=>{
  const input=sample('2026-11-04'),calls=[];
  const commands=new WeatherCommands({now:()=>Date.parse('2026-11-03T08:00:00+08:00'),
    locations:{resolve:async()=>({id:'beijing',name:'北京'})},radar:{},
    weather:async args=>{calls.push(args);return input.weather;},air:async()=>input.air,
    weatherChart:inputs=>{assert.equal(inputs.outdoorIndex.date,'2026-11-04');assert.equal(inputs.outdoorIndex.gold,true);return {buffer:Buffer.from('png')};}});
  const brief=await commands.briefing({cities:['北京'],day:'tomorrow',includeData:true});
  assert.equal(calls[0].exerciseFields,true);assert.equal(calls[0].day,'tomorrow');
  const service=new MorningReportService({now:()=>Date.parse('2026-11-04T07:30:00+08:00'),
    commands:{briefing:async()=>brief},worker:{run:async()=>{throw Error('old exercise worker must not run');}},
    chart:async({inputs,analysis})=>{assert.equal(analysis.outdoorIndex,inputs.outdoorIndex);return {buffer:Buffer.from('png')};}});
  const result=await service.create();assert.equal(result.analysis.outdoorIndex.gold,true);
});

test('daytime haze follows matching hourly weather and air, independently of the outdoor score',async()=>{
  const input=sample();
  const run=()=>summarizeOutdoor({...input,warning:{hazards:[]}});
  input.weather.weatherSummary={date:input.date,code:0,icon:'sunny',label:'晴'};
  for(const row of input.weather.hourly)Object.assign(row,{precipitationMm:0,humidityPct:59});
  for(const row of input.air.hourly)Object.assign(row,{pm25:80,pm10:105,aod:.38,dust:2});
  const clear=await run();
  assert.equal(clear.status,'complete');
  for(const row of input.weather.hourly)row.visibilityM=4100;
  const hazy=await run();
  assert.equal(hazy.hazeLevel,2);
  delete hazy.hazeLevel;
  assert.deepEqual(hazy,clear);
  assert.equal(validOutdoorIndex({...hazy,hazeLevel:8},input.date,input.city),false);
  input.air.city.id='different';
  assert.equal((await run()).hazeLevel,undefined);
});

test('the actual worker distinguishes crystal, high transparency and insufficient coverage',async()=>{
  const input=sample();
  const run=()=>summarizeOutdoor({...input,warning:{hazards:[]}});
  input.weather.weatherSummary={date:input.date,code:0,icon:'sunny',label:'晴'};
  for(const row of input.weather.hourly)Object.assign(row,{visibilityM:18000,humidityPct:43,precipitationMm:0});
  const clean=await run();
  assert.equal(clean.crystalSky,true);
  assert.equal(clean.hazeLevel,0);
  assert.equal(validOutdoorIndex({...clean,hazeLevel:2},input.date,input.city),false);
  input.weather.hourly[9].cloudCoverPct=65;
  const clouds=await run();
  assert.equal(clouds.crystalSky,undefined);
  assert.equal(clouds.hazeLevel,0);
  for(const row of input.weather.hourly)row.visibilityM=null;
  assert.equal((await run()).hazeLevel,undefined);
});
