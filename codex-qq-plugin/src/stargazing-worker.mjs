import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {pythonExecutable} from './runtime-paths.mjs';
import {pythonEnvironment} from './python-agent.mjs';
import {withHeavyWork} from './heavy-work.mjs';
import {localDay} from './glow-schedule.mjs';

const script=fileURLToPath(new URL('../python/stargazing_bulletin.py',import.meta.url));
const failure=code=>Object.assign(Error(code),{code});
const signature=Buffer.from('89504e470d0a1a0a','hex');

export class StargazingWorker {
  #closed=false;
  #child;
  #tail=Promise.resolve();
  #pending=0;
  constructor(home){ this.home=home; }

  generate(place,at,active=()=>true){
    if(this.#closed||this.#pending>=32)return Promise.reject(failure('HEAVY_WORK_BUSY'));
    this.#pending++;
    const task=this.#tail.then(()=>withHeavyWork(()=>{
      if(this.#closed||!active())throw failure('MORNING_CANCELLED');
      return this.#run(place,at);
    },'image')).finally(()=>this.#pending--);
    this.#tail=task.catch(()=>{});
    return task;
  }

  #run({name,latitude,longitude},at){
    return new Promise((resolve,reject)=>{
      const proc=execFile(pythonExecutable(),['-B',script],{
        cwd:this.home,windowsHide:true,timeout:100000,maxBuffer:7*1024*1024,
        env:{...pythonEnvironment(),OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'},
      },(err,out)=>{
        this.#child=null;
        if(err)return reject(failure(err.killed?'STAR_TIMEOUT':'STAR_UNAVAILABLE'));
        try{
          const data=JSON.parse(out);
          if(!data.ok)return reject(failure(data.code==='STAR_NO_NIGHT'?'STAR_NO_NIGHT':'STAR_UNAVAILABLE'));
          const buffer=Buffer.from(data.image,'base64');
          if(data.date!==localDay(at)||!Number.isInteger(data.score)||data.score<0||data.score>100||
            typeof data.grade!=='string'||data.grade.length>8||!(Date.parse(data.dawn)>Date.parse(data.dusk))||
            buffer.length>5*1024*1024||!buffer.subarray(0,8).equals(signature))throw Error();
          resolve({date:data.date,score:data.score,grade:data.grade,dusk:data.dusk,dawn:data.dawn,
            image:{buffer,mimeType:'image/png'}});
        }catch{reject(failure('STAR_UNAVAILABLE'));}
      });
      this.#child=proc;
      proc.stdin.on('error',()=>{});
      proc.stdin.end(JSON.stringify({name,latitude,longitude,at}));
    });
  }

  close(){this.#closed=true;this.#child?.kill();}
}
