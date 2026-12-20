// Account links are provisioned out of band. Neither a friend event nor an
// admin notification request may claim ownership or pick a QQ recipient.
import {createHash} from 'node:crypto';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {atomicJson} from './storage.mjs';

const digest=s=>createHash('sha256').update(s).digest('hex');
const uin=n=>typeof n==='string'&&/^[1-9]\d{0,18}$/.test(n)&&BigInt(n)<2n**63n;
const isPrefs=o=>o&&Object.keys(o).length===2&&typeof o.official==='boolean'&&typeof o.milky==='boolean';

export class OwnerChannels {
  #link=null;
  #prefs={official:true,milky:false};
  #file;
  async init(home){
    const folder=path.join(home,'.private');
    let cfg;
    try{
      cfg=JSON.parse(await readFile(path.join(folder,'ordinary-owner.json'),'utf8'));
      if(cfg?.version!==1||!uin(cfg.account)||!uin(cfg.peer)||cfg.account===cfg.peer||
          typeof cfg.ownerKey!=='string'||!/^[a-f0-9]{64}$/.test(cfg.ownerKey))throw Error();
    }catch(e){
      if(e.code!=='ENOENT')console.warn('ORDINARY_OWNER_LINK_INVALID');
      return;
    }
    const {account,peer,ownerKey}=cfg;
    const alias='milky-owner:'+digest([ownerKey,account,peer].join(':'));
    const key=digest('chat-scope-c2c:'+alias);
    this.#link=Object.freeze({account,peer,ownerKey,alias,key});
    this.#file=path.join(folder,'owner-notifications.json');
    try{
      const data=JSON.parse(await readFile(this.#file,'utf8'));
      if(data.key===key&&isPrefs(data.prefs))this.#prefs=data.prefs;
      else throw Error();
    }catch(e){
      if(e.code!=='ENOENT'){
        this.#prefs={official:false,milky:false};
        console.warn('OWNER_NOTIFICATIONS_INVALID');
      }
    }
  }
  forOwner(id){
    return id&&this.#link&&this.#link.ownerKey===digest('chat-scope-c2c:'+id)?this.#link:null;
  }
  preferences(){return {...this.#prefs};}
  async change(data){
    if(!this.#link||!isPrefs(data))return {ok:false,code:'INVALID_INPUT'};
    const prefs={official:data.official,milky:data.milky};
    try{await atomicJson(this.#file,{key:this.#link.key,prefs});}
    catch{return {ok:false,code:'STORAGE_ERROR'};}
    this.#prefs=prefs;
    return {ok:true,code:'OK'};
  }
}
