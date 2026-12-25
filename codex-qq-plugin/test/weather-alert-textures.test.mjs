import test from 'node:test';
import assert from 'node:assert/strict';
import {createCanvas} from '@napi-rs/canvas';
import {warningLandscape} from '../src/weather-alert-art.mjs';
import {warningTexture} from '../src/warning-texture.mjs';

const subjects=['sea','waves','squall','bend','avenue','motorway','bare-wood'];
test('all warning texture assets render consistently on repeated passes',()=>{
  const seen=new Set();
  for(const name of [...subjects,...subjects]){
    const c=createCanvas(256,144).getContext('2d');
    warningTexture({c,light:'#fffce8',mid:'#d99b47',shade:'#996025'},name);
    const pixels=c.getImageData(0,0,256,144).data;
    assert(pixels[3]>0,name);
    seen.add(Buffer.from(pixels).toString('base64'));
  }
  assert.equal(seen.size,subjects.length);
});

function panel(hazard,description,height=158){
  const c=createCanvas(440,height).getContext('2d');
  warningLandscape(c,0,392,height,{hazard,description,color:'黄色'},'active',201);
  return Buffer.from(c.getImageData(260,5,140,height-10).data);
}
test('reusing a wave surface respects palette changes and preserves earlier cards',()=>{
  function wave(color){
    const c=createCanvas(440,144).getContext('2d');
    warningLandscape(c,0,392,144,{hazard:'海浪',color},'active',164);
    return ()=>Buffer.from(c.getImageData(260,5,140,134).data);
  }
  const readBlue=wave('蓝色'),blue=readBlue();
  assert(!wave('黄色')().equals(blue));
  assert(readBlue().equals(blue));
  assert(wave('蓝色')().equals(blue));
});
test('road ice and expressway snow use distinct scenes without parsing safety guidelines as weather',()=>{
  const icy=panel('道路结冰','路面结冰。');
  const snow=panel('道路结冰','将出现小雪。');
  const express=panel('高速公路灾害性天气','高速公路暴雪。');
  assert(!snow.equals(icy)&&!express.equals(icy)&&!express.equals(snow));
  assert(panel('道路结冰','路面结冰。防御指南：降雪后小心慢行。').equals(icy));
});
test('marine rain and hail change the sky while keeping waves intact',()=>{
  const dry=panel('海上雷电','海面伴有雷电。',144);
  for(const body of ['海面有雷电和阵雨。','海面有雷电和冰雹。']){
    const wet=panel('海上雷电',body,144);
    assert(!wet.equals(dry));
    assert(wet.subarray(104*140*4).equals(dry.subarray(104*140*4)));
  }
});
