// Roster traffic proves connectivity only. Delivery evidence comes from local
// gateway receipts, including scheduled jobs which have no incoming chat trace.
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {atomicJson} from './storage.mjs';

const causes={
  signature:'签名服务暂不可用',
  rejected:'网关拒绝发送',
  uncertain:'未取得发送回执，投递结果待确认',
  unavailable:'普通 QQ 群通道不可用',
};
const stamp=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',
  day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const validTime=(at,now)=>Number.isSafeInteger(at)&&at>0&&at<=now+5000;
const waiting=new Set(['NOT_CONNECTED','PAUSED','RATE_LIMIT_MINUTE','RATE_LIMIT_DAY','RATE_LIMIT_TARGET']);
const blank=()=>({version:1,scope:null,receivedAt:null,lastSuccessAt:null,lastFailureAt:null,
  lastFailureCode:null,failures:0,notice:null});

export class OrdinaryDeliveryHealth {
  #state=blank();
  #queue=Promise.resolve();
  #closed=false;
  #running=false;
  #loaded=false;
  #storage=true;
  #timer;
  #verifiedSince=0;
  #epoch=0;
  constructor({home,core,official,now=Date.now,inspect}){
    this.file=path.join(home,'.private','ordinary-delivery-health.json');
    Object.assign(this,{core,official,now,inspect});
  }
  async init(){
    try{
      const data=JSON.parse(await fs.readFile(this.file,'utf8'));
      if(data.version!==1||!/^[a-f0-9]{64}$/.test(data.scope)||
        !Number.isSafeInteger(data.failures)||data.failures<0||
        (data.lastFailureCode!=null&&!Object.hasOwn(causes,data.lastFailureCode))||
        [data.lastSuccessAt,data.lastFailureAt,data.receivedAt].some(t=>t!=null&&!validTime(t,this.now()))||
        (data.notice&&(!/^[a-f0-9-]{36}$/.test(data.notice.id)||!Object.hasOwn(causes,data.notice.code)||
          !validTime(data.notice.at,this.now())||!['waiting','claimed','sent','failed','uncertain'].includes(data.notice.state))))
        throw Error('ORDINARY_HEALTH_INVALID');
      this.#state=data;
    }catch(e){
      if(e.code!=='ENOENT'){this.#storage=false;console.warn('ORDINARY_HEALTH_UNREADABLE');}
    }
  }
  #save(){
    const value=structuredClone(this.#state);
    this.#queue=this.#queue.then(async()=>{
      try{await atomicJson(this.file,value);this.#storage=true;return true;}
      catch{this.#storage=false;console.warn('ORDINARY_HEALTH_SAVE_FAILED');return false;}
    });
    return this.#queue;
  }
  attach(account,reconnect=false){
    const scope=createHash('sha256').update('qq-health:'+account).digest('hex');
    if(!reconnect&&this.#loaded&&this.#state.scope===scope)return;
    const epoch=++this.#epoch;
    this.#verifiedSince=this.now();
    const switched=this.#state.scope && this.#state.scope!==scope;
    if(this.#state.scope!==scope)this.#state={...blank(),scope};
    this.#loaded=true;
    const local=this.#state;
    if(switched)void this.#save();
    if(this.inspect)void this.inspect().then(snapshot=>{
      if(local===this.#state&&!this.#closed&&epoch===this.#epoch)this.seed(snapshot,!switched);
    }).catch(()=>{});
    this.#timer??=setInterval(()=>void this.flush(),15000).unref();
  }
  // Import only vetted evidence for the current gateway invocation. Old
  // failures should be visible on upgrade, without replaying historical DMs.
  seed({started,successAt,failureAt,failureCode,receivedAt}={},allowReceive=true){
    if(!this.#loaded||!validTime(started,this.now()))return;
    const s=this.#state;
    this.#verifiedSince=started;
    const valid=t=>validTime(t,this.now())&&t>=started;
    if(allowReceive&&valid(receivedAt)&&receivedAt>s.receivedAt)s.receivedAt=receivedAt;
    if(valid(failureAt)&&failureAt>s.lastFailureAt&&Object.hasOwn(causes,failureCode)){
      s.lastFailureAt=failureAt;s.lastFailureCode=failureCode;
      if(failureAt>s.lastSuccessAt){
        if(!s.failures)s.notice=null;
        s.failures=Math.max(1,s.failures);
      }
    }
    if(valid(successAt)&&successAt>s.lastSuccessAt){
      s.lastSuccessAt=successAt;
      if(successAt>s.lastFailureAt)s.failures=0;
    }
    void this.#save();
  }
  received(at){
    if(!this.#loaded||this.#closed||!validTime(at,this.now())||at<=this.#state.receivedAt)return;
    this.#state.receivedAt=at;
    // Bound writes during group bursts. A clean shutdown persists the tail.
    if(!this.lastReceiveSave||at-this.lastReceiveSave>=60000){
      this.lastReceiveSave=at;
      void this.#save();
    }
  }
  record(code,scope){
    if(!this.#loaded||this.#closed||scope!==this.#state.scope)return;
    const s=this.#state,at=this.now();
    if(code==='accepted'){
      s.lastSuccessAt=at;s.failures=0;
    }else{
      if(!Object.hasOwn(causes,code))return;
      const open=s.failures>0;
      s.lastFailureAt=at;s.lastFailureCode=code;s.failures++;
      if(!open||!s.notice){
        s.notice={id:randomUUID(),at,code,state:'waiting'};
      }
    }
    void this.#save();
    if(s.notice?.state==='waiting')void this.flush();
  }
  // A late receipt from a retired account cannot change the current account.
  capture(){const scope=this.#state.scope;return code=>this.record(code,scope);}
  async flush(){
    const s=this.#state,n=s.notice;
    if(!this.#loaded||this.#closed||this.#running||n?.state!=='waiting'||
       this.official.status().state!=='connected'||!this.core.sendingEnabled())return;
    this.#running=true;
    try{
      if(n.code==='rejected'&&this.inspect){
        const evidence=await this.inspect().catch(()=>null);
        if(evidence?.failureCode==='signature'&&Math.abs(evidence.failureAt-n.at)<3000){
          n.code='signature';
          if(s.lastFailureAt===n.at)s.lastFailureCode=n.code;
        }
      }
      if(s!==this.#state||s.notice!==n||this.#closed)return;
      n.state='claimed';
      if(!await this.#save()){n.state='waiting';return;}
      if(s!==this.#state||s.notice!==n||this.#closed)return;
      const recovered=s.failures===0?'随后已收到成功回执。':'';
      const text='普通 QQ 发送异常 · '+stamp.format(n.at)+'（北京时间）\n'+causes[n.code]+'。'+recovered+
        '请查看控制台「连接与账号 → 普通 QQ」。';
      // No group target. The core serializes this official owner DM and
      // applies the same pairing, pause, limit and idempotency protections.
      const receipt=await this.core.notifyOfficialOwner({text,idempotencyKey:'ordinary-send:'+n.id});
      n.state=receipt.ok?'sent':waiting.has(receipt.code)?'waiting':
        ['DUPLICATE','DELIVERY_UNCERTAIN'].includes(receipt.code)?'uncertain':'failed';
    }catch{n.state='uncertain';}
    finally{
      if(this.#state===s)await this.#save();
      this.#running=false;
    }
  }
  view(){
    const s=this.#state;
    return {
      receivedAt:s.receivedAt,lastSuccessAt:s.lastSuccessAt,lastFailureAt:s.lastFailureAt,
      lastFailureCode:s.lastFailureCode,failures:s.failures,storageOk:this.#storage,
      send:s.failures?s.lastFailureCode:this.#loaded&&s.lastSuccessAt&&s.lastSuccessAt>=this.#verifiedSince&&
        this.now()-s.lastSuccessAt<=86400000?'accepted':'unverified',
      notice:s.notice?.state??null,noticeAt:s.notice?.at??null,
    };
  }
  async close(){
    this.#closed=true;clearInterval(this.#timer);
    if(this.#loaded)await this.#save();
  }
}
