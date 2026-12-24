import test from 'node:test';
import assert from 'node:assert/strict';
import {createCanvas} from '@napi-rs/canvas';
import {drawCondition,conditionKeys} from '../src/weather-symbols.mjs';
import {weatherScene} from '../src/weather-scene.mjs';
import {prepareHelpContent} from '../src/help-image.mjs';

test('condition symbols are distinct, bounded, transparent and independent of scale',()=>{
  const rendered=new Set();
  for(const key of conditionKeys){
    const canvas=createCanvas(240,240), c=canvas.getContext('2d');
    drawCondition(c,key,20,20,200);
    const data=c.getImageData(0,0,240,240).data;
    let painted=0;
    for(let i=3;i<data.length;i+=4)if(data[i]){
      const px=(i-3)/4;
      assert.ok(px%240>=20 && px%240<220 && px>=20*240 && px<220*240,key);
      painted++;
    }
    assert.ok(painted>3000,key);
    rendered.add(canvas.toBuffer('image/png').toString('base64'));
    assert.equal(c.getTransform().a,1);
  }
  assert.equal(rendered.size,8);
});
test('landscapes vary by condition, tile consistently and stay within the main card',()=>{
  const results=new Set();
  for(const kind of [...conditionKeys,'morning','unknown']){
    const canvas=createCanvas(702,308),c=canvas.getContext('2d');
    const paint=()=>weatherScene(c,16,18,668,270,kind);
    paint();
    const expected=canvas.toBuffer('image/png');
    results.add(expected.toString('base64'));
    assert.equal(c.getImageData(16,18,1,1).data[3],0);
    assert.equal(c.getImageData(684,140,1,1).data[3],0);
    for(const [x,y] of [[50,50],[410,160],[603,41],[622,250]]){
      assert.equal(c.getImageData(x,y,1,1).data[3],255,kind);
    }
    c.clearRect(0,0,702,308);paint();
    assert.deepEqual(canvas.toBuffer('image/png'),expected);
    assert.equal(c.getTransform().a,1);
  }
  assert.equal(results.size,conditionKeys.length+2);
});

test('the help restyle keeps actual command text, scope and subscribed times',()=>{
  const input={words:['大肥鱼'],features:{chat:false,weather:true,morningWeather:true},
    morningSchedule:{time:'08:10',place:{name:'天津'}},subscriptions:{stars:{name:'延庆',time:'08:10'}},
    helpNote:'本群仅用工具。'};
  const content=prepareHelpContent(input);
  assert.ok(content.weather.some(row=>row.command==='大肥鱼 发 天气 城市'));
  assert.deepEqual(content.scheduled.map(r=>r.tag),['每天 08:10','每天 08:10']);
  assert.equal(content.helpNote,input.helpNote);
  assert.equal(prepareHelpContent({...input,features:{}}).weather.length,0);
});
