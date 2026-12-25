import test from 'node:test';
import assert from 'node:assert/strict';
import {createCanvas} from '@napi-rs/canvas';
import {illustrationFor,warningLandscape} from '../src/weather-alert-art.mjs';
import {renderWeatherAlert,weatherAlertHeading} from '../src/weather-alert-image.mjs';

const sample=(hazard,description='请注意防范。',color='蓝色')=>({
  hazard,description,color,issuer:'测试气象台',change:'新增',
  publishedAt:'2026-12-24T18:09:57+08:00',checkedAt:'2026-12-24T19:26:08+08:00',
  matches:[{area:{name:'示例地区',level:'city'},relation:'本地'}],
});
function art(alert,status='active',clock=null){
  const c=createCanvas(440,133).getContext('2d');
  const ink=warningLandscape(c,0,392,133,alert,status,222,clock);
  return {ink,pixels:Buffer.from(c.getImageData(280,5,116,123).data)};
}

test('each of the 14 guide categories has its own deterministic illustration',()=>{
  const views=[];
  for(const hazard of ['台风','暴雨','暴雪','寒潮','大风','沙尘暴','高温','干旱','雷电','冰雹','霜冻','大雾','霾','道路结冰']){
    const alert=sample(hazard);
    assert.notEqual(illustrationFor(alert).kind,'station');
    const {pixels}=art(alert);
    assert(pixels.equals(art(alert).pixels));
    assert(!views.some(v=>v.equals(pixels)),hazard);
    views.push(pixels);
  }
  assert.equal(illustrationFor(sample('其他气象风险')).kind,'station');
  assert.equal(illustrationFor(sample('森林火险')).kind,'forest');
  assert.equal(illustrationFor(sample('地质灾害气象风险')).kind,'slope');
});

test('bulletin setting selects the foreground without borrowing hazards from safety guidance',()=>{
  const local=sample('陆地大风','平原阵风 8 级。防御指南：船舶回港，注意海面风浪。');
  const sea=sample('大风','沿海海面有阵风。');
  assert.equal(illustrationFor(local).kind,'wind');
  assert.equal(illustrationFor({...local,hazard:'大风'}).kind,'wind');
  assert.equal(illustrationFor(sea).kind,'coast');
  assert(!art(local).pixels.equals(art(sea).pixels));
  const a=sample('暴雨','低洼地区可能有城市积涝。','橙色');
  const b=sample('暴雨','山区有山洪和泥石流风险。','橙色');
  assert.equal(illustrationFor(a).kind,'rain');
  assert(illustrationFor(a).flood);
  assert.equal(illustrationFor(b).kind,'torrent');
  assert(!art(a).pixels.equals(art(b).pixels));
  assert(!illustrationFor({...a,provinceContext:[{headline:'其他地区有雷电'}]}).thunder);
  assert(illustrationFor({...a,bulletins:[a,sample('暴雨','伴有雷暴。')]}).thunder);
  assert(illustrationFor(sample('低温凝冻','导线有覆冰')).wires);
  assert(!illustrationFor(sample('低温凝冻','山区道路结冰')).wires);
  assert.equal(illustrationFor(sample('道路冰雪')).kind,'road');
  assert.equal(illustrationFor(sample('雷雨大风','受台风影响')).kind,'squall');
});

test('scheduled and completed cancellations never reuse an active level or a storm illustration',()=>{
  const red=sample('重污染天气','终止响应。','红色');
  const pending=art(red,'pending'),cleared=art(red,'cleared');
  assert(!pending.pixels.equals(cleared.pixels));
  for(const color of ['黄色','蓝色','红色','橙色']){
    assert(art({...red,color},'pending').pixels.equals(pending.pixels));
    assert(art({...red,color},'cleared').pixels.equals(cleared.pixels));
  }
  assert(!art(red).pixels.equals(cleared.pixels));
  assert.equal(illustrationFor(red,'pending').kind,'pending');
  assert.equal(illustrationFor(red,'cleared').kind,'cleared');
});

test('only scheduled lifts draw hands, matching the Beijing hour and minute in the label',async()=>{
  const alert={...sample('重污染天气'),cancelled:true,effective:'2026-12-25T00:00:00Z'};
  const at=(hour,minute)=>art(alert,'pending',{hour,minute}).pixels;
  assert(!at(8,0).equals(at(4,0)));
  assert(!at(8,0).equals(at(8,25)));
  assert(at(8,0).equals(at(20,0)));
  assert(!at(8,0).equals(art(alert,'pending').pixels));
  assert.match(weatherAlertHeading(alert).label,/08:00/);
  const {buffer}=await renderWeatherAlert(alert);
  const same=await renderWeatherAlert({...alert,effective:'2026/12/25 08:00:00'});
  assert(same.buffer.equals(buffer));
  const waiting=await renderWeatherAlert({...alert,liftTimePending:true});
  const unknown=await renderWeatherAlert({...alert,liftTimePending:true,effective:undefined});
  assert(waiting.buffer.equals(unknown.buffer));
});

test('long names and groups preserve the payload, original region and readable time',async()=>{
  const long=sample('东营区和东营经济技术开发区道路结冰','部分道路可能出现结冰。','黄色');
  const many={...sample('暴雨'),bulletins:[sample('暴雨'),sample('暴雨','易发生城市积涝')]};
  const pending={...sample('重污染天气'),issuer:'天津市重污染天气应对指挥部',cancelled:true,effective:'2026-12-25T08:00:00+08:00'};
  for(const alert of [long,many,pending]){
    const before=JSON.stringify(alert);
    const title=weatherAlertHeading(alert).title;
    const {buffer}=await renderWeatherAlert(alert);
    assert.equal(JSON.stringify(alert),before);
    assert.equal(weatherAlertHeading(alert).title,title);
    assert(buffer.length<5*1024*1024);
    assert.equal(buffer.readUInt32BE(16),alert.bulletins?1320:1867);
  }
});

test('scene tint follows the warning level, including highlights on the far right',()=>{
  for(const hazard of ['暴雨','海上大风','暴雪','儿童流感气象风险','脑卒中气象风险','高温']){
    const scenes=[];
    for(const color of ['蓝色','黄色','橙色','红色']){
      const {pixels,ink}=art(sample(hazard,'请注意防范。',color));
      assert.equal(ink,color==='黄色'?'#392a11':'#ffffff');
      let inFamily=0,total=0,min=255,max=0;
      for(let i=0;i<pixels.length;i+=4){
        const [r,g,b]=pixels.subarray(i,i+3);
        if(color==='蓝色'?b>r+10:r>b+10)inFamily++;
        if(color==='黄色')assert(r>140,'avoid dark yellow illustrations');
        min=Math.min(min,g);
        max=Math.max(max,g);
        total++;
      }
      assert(inFamily>.93*total,hazard+color);
      assert(max-min>38,'keep foreground and background distinct');
      assert(!scenes.some(s=>s.equals(pixels)));
      scenes.push(pixels);
    }
  }
});

test('additional health and transport scenes stay scoped to their own warnings',()=>{
  const stroke=sample('脑卒中气象风险','强冷空气影响我市。','黄色');
  const flu=sample('儿童流感气象风险','气温下降。','黄色');
  assert.equal(illustrationFor(stroke).kind,'stroke');
  assert.equal(illustrationFor(flu).kind,'flu');
  assert(!art(stroke).pixels.equals(art(flu).pixels));
  assert.equal(illustrationFor(sample('寒潮','寒潮天气注意防范脑卒中。')).kind,'cold');
  assert.equal(illustrationFor(stroke,'pending').kind,'pending');
  assert.equal(illustrationFor(flu,'cleared').kind,'cleared');
  const highway=sample('高速公路灾害性天气预警','高速公路暴雪I级预警。','红色');
  assert.equal(illustrationFor(highway).kind,'highway');
  assert.equal(weatherAlertHeading(highway).title,'高速公路灾害性天气红色预警');
  assert.notEqual(illustrationFor({...highway,description:'大风预警。'}).kind,'highway');
  assert(!art(sample('海上雷雨大风')).pixels.equals(art(sample('雷雨大风')).pixels));
});
