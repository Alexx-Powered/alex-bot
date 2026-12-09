import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {PythonAgentWorker} from '../src/python-agent.mjs';
import {ConversionToolbox} from '../src/conversion-tools.mjs';

const home = process.env.QQ_BRIDGE_HOME;
const token = (await readFile(path.join(home,'.private','integration-token'),'utf8')).trim();
const response = await fetch('http://127.0.0.1:19327/api/status', {
  headers:{Authorization:'Bearer ' + token}, signal:AbortSignal.timeout(8000)
});
if (!response.ok) throw Error('STATUS_UNAVAILABLE');
const {ok,configured,core,transport} = await response.json();
if (!ok || typeof core.paired !== 'boolean') throw Error('INVALID_STATUS');
const status = {ready:true, configured, paired:core.paired, paused:core.paused, transport:transport.state};
if (process.argv.includes('--verify')) {
  const worker = new PythonAgentWorker({home});
  try {
    const result = await new ConversionToolbox(worker).handle('1马里换公里');
    if (result?.text !== '1 马里 = 3.08 km') throw Error('PYTHON_CONVERSION_FAILED');
    status.conversion = result.text;
  } finally {
    worker.close();
  }
  const {createCanvas,GlobalFonts} = await import('@napi-rs/canvas');
  const {CHINESE_FONT} = await import('../src/render-fonts.mjs');
  if (!GlobalFonts.has('Alex CJK')) throw Error('CJK_FONT_MISSING');
  const canvas = createCanvas(180,48);
  const context = canvas.getContext('2d');
  context.font = '24px ' + CHINESE_FONT;
  context.fillText('部署自检', 4, 32);
  if (!context.getImageData(0,0,180,48).data.some((v,i)=>i%4===3 && v>0)) throw Error('RENDER_FAILED');
  status.pngBytes = canvas.toBuffer('image/png').length;
}
console.log(JSON.stringify(status));
