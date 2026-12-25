import {healthScene} from './warning-health.mjs';
import {landscape} from './warning-landscape.mjs';
import {stormScene} from './warning-storms.mjs';
import {winterScene} from './warning-winter.mjs';
import {visibilityScene} from './warning-visibility.mjs';

// Art direction only. Neither this selection nor any drawing code determines
// warning level, status, geographic coverage, advice, or delivery.
const palettes={
  蓝色:['#143e66','#215e84','#ffffff'],
  黄色:['#ffe5a9','#ffd079','#392a11'],
  橙色:['#963612','#bc511c','#ffffff'],
  红色:['#872439','#ad343e','#ffffff'],
  白色:['#506071','#687f91','#ffffff'],
  未分色:['#14343c','#1c5558','#ffffff'],
  pending:['#34465e','#485f78','#ffffff'],
  cleared:['#124e4b','#1c7164','#ffffff'],
};

function pictureKind(hazard,body,marine){
  if(/脑卒中|脑中风/.test(hazard))return 'stroke';
  if(/儿童流感/.test(hazard))return 'flu';
  if(/高速公路/.test(hazard)&&/暴雪|大雪|道路结冰|路面结冰/.test(hazard+body))return 'highway';
  if(/森林|草原火险|林火/.test(hazard))return 'forest';
  if(/地质灾害|泥石流|滑坡|崩塌/.test(hazard))return 'slope';
  if(/道路.*(?:结冰|冰雪|积雪|湿滑)|路面结冰/.test(hazard))return 'road';
  if(/冻雨|覆冰|凝冻|电线积冰|冰冻/.test(hazard))return 'ice';
  if(/沙尘|扬沙|浮尘/.test(hazard))return 'dust';
  if(/重污染|霾|空气污染/.test(hazard))return 'haze';
  if(/台风|热带气旋|热带风暴/.test(hazard))return 'typhoon';
  if(/海浪|风暴潮|巨浪/.test(hazard))return 'waves';
  if(/冰雹/.test(hazard))return 'hail';
  if(/雷雨大风|雷暴大风/.test(hazard))return 'squall';
  if(/强对流|风雹/.test(hazard)){
    if(/雷电|雷暴|雷雨/.test(body))return 'squall';
    if(/雹/.test(hazard+body))return 'hail';
    if(/大风|阵风/.test(body))return marine?'coast':'wind';
    return /降水|暴雨/.test(body)?'rain':'station';
  }
  if(/雷电|雷雨|雷暴/.test(hazard))return 'thunder';
  if(/山洪|洪水|中小河流/.test(hazard))return 'torrent';
  if(/暴雨|强降水|内涝|积涝|渍涝|大雨/.test(hazard)){
    if(!/涝/.test(hazard) && /山洪|山区|泥石流|山地|山沟/.test(body) && !/城市(?:内涝|积涝)/.test(body))return 'torrent';
    return 'rain';
  }
  if(/霜冻|早霜|晚霜/.test(hazard))return 'frost';
  if(/雪/.test(hazard))return 'snow';
  if(/寒潮|寒冷|低温|严寒|降温/.test(hazard))return 'cold';
  if(/大风|强风|阵风|季风|雷飑/.test(hazard))return marine?'coast':'wind';
  if(/大雾|浓雾|海雾|团雾|低能见度/.test(hazard))return 'fog';
  if(/高温|酷热|中暑|热浪/.test(hazard))return 'heat';
  if(/干旱|旱情/.test(hazard))return 'drought';
  return 'station';
}

export function illustrationFor(alert,status='active'){
  const hazard=String(alert.hazard||'');
  // Do not mistake general safety tips or a provincial context card for a local forecast.
  const body=(alert.bulletins?.length?alert.bulletins:[alert]).slice(0,32).map(a=>
    String(a.description||'').split(/防御指南|防御指引|防御措施|防范建议|具体措施|一、/u,1)[0].slice(0,800)).join('。');
  const marine=!/陆地|内陆/.test(hazard) && (/海上|海区|沿海|海洋|海面|海浪|风暴潮|海峡/.test(hazard) ||
    /沿海海面|海域|近海|海区|渔场|海峡|港区|海面|沿海阵风/.test(body));
  if(status==='cleared'||status==='pending')return {kind:status,urban:/污染|霾/.test(hazard)};
  const kind=pictureKind(hazard,body,marine);
  return {
    kind,marine,typhoon:kind==='typhoon',squall:kind==='squall',
    flood:/积[水涝]|[渍内]涝|低洼/.test(hazard+body),
    rain:/降[雨水]|暴雨|大雨|阵雨/.test(body),
    snow:/降雪|积雪|大雪|风雪|中雪|暴雪|小雪/.test(body+hazard),
    wires:kind==='ice' && /导线|电线|线路|电缆|电网/.test(hazard+body),
    thunder:/雷电|雷暴|雷雨/.test(body), hail:/冰雹/.test(body),
    dense:/橙色|红色/.test(alert.color)||/大暴雨|强降水|强降雪|特强浓雾/.test(body),
  };
}

// Draw directly in a small set of tones derived from the signal colour.
const washes={
  蓝色:['#092e53','#568db5','#c7ebff'],
  黄色:['#996025','#d99b47','#fffce8'],
  橙色:['#69291a','#e78244','#ffe2b3'],
  红色:['#581738','#de5c56','#ffcfb1'],
  白色:['#2d435d','#90a6b9','#eff8ff'],
  未分色:['#10333f','#438d8a','#d1f4e6'],
  pending:['#1d344e','#7799b5','#f3f8ff'],
  cleared:['#053c42','#40ab95','#dcfff0'],
};

function channels(hex){
  const rgb=parseInt(hex.slice(1,7),16);
  return [rgb>>16,(rgb>>8)&255,rgb&255];
}

export function warningLandscape(c,top,width,height,alert,status,copyWidth,clock=null){
  const scene=illustrationFor(alert,status);
  if(status==='pending')scene.clock=clock;
  const key=status==='active'?alert.color:status;
  const [base,edge,ink]=Object.hasOwn(palettes,key)?palettes[key]:palettes.未分色;
  c.save();
  try{
    c.translate(24,top);c.lineJoin='round';c.lineCap='round';
    c.beginPath();c.roundRect(0,0,width,height,21);c.clip();
    const left=c.createLinearGradient(0,0,width*.75,height*.56);
    left.addColorStop(0,base);left.addColorStop(1,edge);
    c.fillStyle=left;c.fillRect(0,0,width,height);
    c.save();
    const w=width*.66;
    c.translate(width-w,0);c.scale(w/256,height/144);
    const p=landscape(c,Object.hasOwn(washes,key)?washes[key]:washes.未分色);
    switch(scene.kind){
      case 'stroke':case 'flu':healthScene(p,scene);break;
      case 'wind':case 'coast':case 'waves':case 'typhoon':
      case 'rain':case 'torrent':case 'squall':case 'thunder':case 'hail':
        stormScene(p,scene);break;
      case 'snow':case 'highway':case 'road':case 'ice':case 'cold':case 'frost':
        winterScene(p,scene);break;
      default:visibilityScene(p,scene);
    }
    c.restore();
    // Let fine artwork emerge gradually, with no vertical seam beside the text.
    const fade=c.createLinearGradient(0,height*.6,width,height*.25);
    const rgb=channels(edge);
    const quiet='#'+channels(base).map((v,i)=>Math.round(v*.42+rgb[i]*.58).toString(16).padStart(2,'0')).join('');
    const end=Math.max(.45,Math.min(.66,(copyWidth+16)/width));
    const middle=.62+(end-.55)*.25;
    fade.addColorStop(0,base);
    fade.addColorStop(.32,quiet);
    fade.addColorStop(.45,quiet+'f0');
    fade.addColorStop(middle-.03,quiet+'bd');
    fade.addColorStop(middle+.086,edge+'57');
    fade.addColorStop(middle+.21,edge+'1a');
    fade.addColorStop(1,edge+'0b');
    c.fillStyle=fade;c.fillRect(0,0,width,height);
    return ink;
  }finally{c.restore();}
}
