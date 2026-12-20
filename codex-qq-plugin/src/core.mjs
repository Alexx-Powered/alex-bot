import {matchesMentionRoute} from './reminder-mention.mjs';
import {feedbackBody, FEEDBACK_ACK} from './group-feedback.mjs';
import {restoreScheduledTasks,visibleScheduledTasks,changeScheduledTasks,reserveOccurrence} from './scheduled-tasks.mjs';
import {validMorningSchedule,morningScheduleKey} from './morning-settings.mjs';
import {groupReceiptFields, groupFailureHistory, morningDeliveryKey, isGroupDeliveryError} from './group-delivery-log.mjs';
import {validVideo} from './video-media.mjs';
import {copyIncomingMedia} from './incoming-media.mjs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { deferredMedia, withHeavyWorkGuard } from './heavy-work.mjs';
import { sanitizeContextText } from './chat-safety.mjs';
import {recordTiming,setTraceMessage,recordRequestFailure} from './telemetry.mjs';
import {failureDetail} from './trace-diagnostics.mjs';
import {timeoutNotice} from './timeout-notice.mjs';
import {GROUP_FEATURES,defaultGroupFeatures,basicGroupFeatures,validGroupFeatures,normalizeGroupFeatures,MORNING_PART_FEATURES,MORNING_FEATURE_KEYS,MORNING_MAX_RETRIES,isMorningFeature,
  DEFAULT_CHAT_OFF_HELP_NOTE,HELP_NOTE_LIMITS,normalizeGroupHelpNote} from './group-features.mjs';
import {DEFAULT_WAKE_WORDS,WAKE_WORD_LIMITS,validWakeWords,validDisabledWakeWords,normalizeWakeWord,validWakeWordText,wakeWordKey,parseGroupWake} from './wake-words.mjs';

export const CORE_LIMITS = Object.freeze({
  textLength: 1500,
  minuteAttempts: 3,
  dailyAttempts: 200,
  reservedNotifications: 10,
  pairingTtlMs: 5 * 60_000,
  historySize: 4096,
  allowedGroups: 10,
  grayGroups: 10,
});

const STORED_ATTEMPT_LIMIT = 4096;
const GROUP_CONTEXT_TTL_MS = 30 * 60_000;
const GROUP_CONTEXT_SIZE = 10;
const GROUP_CONTEXT_SEEN_LIMIT = 512;
const MAX_PENDING_INCOMING = 4;
const MAX_OFFICIAL_COMMANDS = 16;
const GROUP_JOIN_MAX_AGE_MS = 10 * 60_000;
const GROUP_JOIN_CLOCK_SKEW_MS = 30_000;
const ownerControlCommands = new Set(['/pause', '/status']);
const contextControl = text => text.startsWith('/') || /\/(?:pair|group-bind|pause|resume|status|notify|help|ping)\b/i.test(text) || ['帮助','菜单'].includes(text);
function sendingLimits(overrides) {
  const keys = ['dailyAttempts', 'minuteAttempts', 'reservedNotifications'];
  if (!overrides || typeof overrides !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(overrides)) ||
      Reflect.ownKeys(overrides).some(key => !keys.includes(key))) throw new TypeError('INVALID_CORE_LIMITS');
  const limits = Object.fromEntries(keys.map(key => [key, Object.hasOwn(overrides, key) ? overrides[key] : CORE_LIMITS[key]]));
  if (!Number.isInteger(limits.dailyAttempts) || limits.dailyAttempts < 10 || limits.dailyAttempts > 1000 ||
      !Number.isInteger(limits.minuteAttempts) || limits.minuteAttempts < 1 || limits.minuteAttempts > 30 ||
      !Number.isInteger(limits.reservedNotifications) || limits.reservedNotifications < 0 ||
      limits.reservedNotifications > Math.min(limits.dailyAttempts - 1, 100)) throw new TypeError('INVALID_CORE_LIMITS');
  return Object.freeze(limits);
}

const hash = (value) => createHash('sha256').update(value).digest('hex');
const validId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 256;
const validGroupId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const validGroupName = (value) => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 80 && !/[\u0000-\u001f\u007f]/u.test(value);
const validGroupKey = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validDeliveryDeadline = value => value===undefined || (Number.isSafeInteger(value)&&value>=0&&value<=8_640_000_000_000_000);
const groupKeyFor = (id) => hash(`group:${id}`);
const discoveredName = id => '新加入群 · ' + groupKeyFor(id).slice(0,8);
const validQQNumber = value => typeof value==='string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value)<=9223372036854775807n;
const ordinaryGroupId = (account,peer) => 'milky-'+hash(account+'/'+peer);
export const isOrdinaryGroupId = id => typeof id==='string' && /^milky-[a-f0-9]{64}$/.test(id);
function ordinaryEntry(account,peer,name){
  const id=ordinaryGroupId(account,peer);
  return {id,key:groupKeyFor(id),account,peer,name:validGroupName(name)?name:'QQ 群 '+peer};
}
function stageOrdinaryGroup(state,entry,list='allowedGroups'){
  const {id,key,account,peer,name}=entry,group=disabledGroup(id);
  state[list].push(group);
  state.groupLinks={...state.groupLinks,[key]:{account,peer,active:'milky',revision:1,unconfigured:true}};
  state.groupNames={...state.groupNames,[key]:{milky:name}};
  return group;
}
function disabledGroup(id) {
  return {id,name:discoveredName(id),enabled:false,features:Object.fromEntries(GROUP_FEATURES.map(({key})=>[key,false]))};
}
function validGroupLink(link) {
  return link && validQQNumber(link.account) && validQQNumber(link.peer) &&
    ['official','milky'].includes(link.active) && Number.isSafeInteger(link.revision) && link.revision>=0;
}
const describeGroup = ({ id, name, enabled=true, features, disabledWakeWords=[] }, access='white', helpNotes={}, schedules={}) => {
  const groupKey=groupKeyFor(id),helpNote=helpNotes[groupKey];
  return {name,groupKey,...(schedules[groupKey]?{morningSchedule:structuredClone(schedules[groupKey])}:{}),groupHint:`sha256:${groupKey.slice(0,12)}`,
    enabled,features:features??defaultGroupFeatures(access),disabledWakeWords:[...disabledWakeWords],
    ...(helpNote!==undefined?{helpNote}:{}),
  };
};
function restoreGroup(entry) {
  if (!entry || typeof entry!=='object' || Array.isArray(entry) ||
      Object.keys(entry).some(key=>!['id','name','enabled','features','disabledWakeWords'].includes(key)) ||
      !validGroupId(entry.id) || !validGroupName(entry.name) ||
      (entry.enabled!==undefined && typeof entry.enabled!=='boolean') ||
      (entry.features!==undefined && !validGroupFeatures(entry.features)) ||
      (entry.disabledWakeWords!==undefined&&!validDisabledWakeWords(entry.disabledWakeWords))) throw Error('STATE_INVALID');
  return {...entry,...(entry.features?{features:normalizeGroupFeatures(entry.features)}:{})};
}
const hkDay = (time) => new Date(time + 8 * 60 * 60_000).toISOString().slice(0, 10);
const result = (ok, code, extra = {}) => ({ ok, code, ...extra });
const hint = (value) => value ? `sha256:${hash(value).slice(0, 12)}` : null;
const knownDeliveryStates = new Set(['inFlight', 'sent', 'rejected', 'uncertain']);
const knownPauseReasons = new Set([
  'UNPAIRED', 'LOCAL_PAUSE', 'OWNER_PAUSE', 'DELIVERY_UNCERTAIN', 'STORAGE_ERROR',
  'RATE_LIMITED', 'PERMISSION_DENIED', 'CONTENT_REJECTED', 'PLATFORM_REJECTED', 'FATAL_ERROR',
]);
const knownDeliveryCodes = new Set([
  'SENDING', 'SENT', 'DELIVERY_UNCERTAIN', 'STORAGE_ERROR', 'RATE_LIMITED',
  'PERMISSION_DENIED', 'CONTENT_REJECTED', 'PLATFORM_REJECTED', 'FATAL_ERROR',
]);
const validMorningAttempt=entry=>entry&&typeof entry==='object'&&!Array.isArray(entry)&&
  Object.keys(entry).every(key=>['count','lastCode'].includes(key))&&
  Number.isInteger(entry.count)&&entry.count>=1&&entry.count<=1+MORNING_MAX_RETRIES&&
  (entry.lastCode===undefined||(typeof entry.lastCode==='string'&&failureDetail('morning',{code:entry.lastCode}).code===entry.lastCode));

function initialState() {
  return {
    version: 1,
    ownerId: null,
    paused: true,
    pauseReason: 'UNPAIRED',
    attempts: [],
    deliveries: [],
    incoming: [],
    lastDeliveryCode: null,
    allowedGroups: [],
    grayGroups: [],
    wakeWords: structuredClone(DEFAULT_WAKE_WORDS),
    wakeWordRevision: 0,
  };
}

function restoreState(raw) {
  if (raw == null) return initialState();
  if (raw.version !== 1 || (raw.ownerId !== null && !validId(raw.ownerId)) ||
      typeof raw.paused !== 'boolean' || !Array.isArray(raw.attempts) ||
      !Array.isArray(raw.deliveries) || !Array.isArray(raw.incoming) ||
      raw.attempts.length > STORED_ATTEMPT_LIMIT || raw.deliveries.length > CORE_LIMITS.historySize ||
      raw.incoming.length > CORE_LIMITS.historySize) throw new Error('STATE_INVALID');
  const isHash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const attempts = raw.attempts.map((entry) => {
    if (!Number.isSafeInteger(entry.at) || entry.at < 0 ||
        typeof entry.day !== 'string' || entry.day !== hkDay(entry.at)) throw new Error('STATE_INVALID');
    for (const key of ['target','caller']) if (entry[key] !== undefined && !isHash(entry[key])) throw Error('STATE_INVALID');
    return { at: entry.at, day: entry.day, ...(entry.target ? {target:entry.target} : {}), ...(entry.caller ? {caller:entry.caller} : {}) };
  });
  const deliveries = raw.deliveries.map((entry) => {
    if (!isHash(entry.key) || !knownDeliveryStates.has(entry.state) ||
        !Number.isSafeInteger(entry.at) || entry.at < 0 ||
        !knownDeliveryCodes.has(entry.code)) throw new Error('STATE_INVALID');
    if (entry.receiptHash !== undefined && !isHash(entry.receiptHash)) throw Error('STATE_INVALID');
    return { key: entry.key, state: entry.state, at: entry.at, code: entry.code, ...groupReceiptFields(entry), ...(entry.receiptHash ? {receiptHash:entry.receiptHash} : {}) };
  });
  const incoming = raw.incoming.map((key) => {
    if (!isHash(key)) throw new Error('STATE_INVALID');
    return key;
  });
  if (new Set(deliveries.map((entry) => entry.key)).size !== deliveries.length) throw new Error('STATE_INVALID');
  if (raw.pauseReason != null && !knownPauseReasons.has(raw.pauseReason)) throw new Error('STATE_INVALID');
  if (raw.lastDeliveryCode != null && !knownDeliveryCodes.has(raw.lastDeliveryCode)) throw new Error('STATE_INVALID');
  const groups = raw.allowedGroups === undefined ? [] : raw.allowedGroups;
  if (!Array.isArray(groups) || groups.length > CORE_LIMITS.allowedGroups || (groups.length && !raw.ownerId)) throw new Error('STATE_INVALID');
  const allowedGroups = groups.map(restoreGroup);
  if (new Set(allowedGroups.map(entry => entry.id)).size !== allowedGroups.length) throw new Error('STATE_INVALID');
  const gray = raw.grayGroups === undefined ? [] : raw.grayGroups;
  if (!Array.isArray(gray) || gray.length > CORE_LIMITS.grayGroups || (gray.length && !raw.ownerId)) throw new Error('STATE_INVALID');
  const grayGroups=gray.map(restoreGroup);
  const allGroups=[...allowedGroups,...grayGroups];
  if(new Set(allGroups.map(g=>g.id)).size!==allGroups.length)throw new Error('STATE_INVALID');
  // Keep the group records readable by older releases during rollback.
  const groupHelpNotes=raw.groupHelpNotes===undefined?{}:raw.groupHelpNotes;
  if(!groupHelpNotes||typeof groupHelpNotes!=='object'||Array.isArray(groupHelpNotes))throw new Error('STATE_INVALID');
  const helpNotes=Object.entries(groupHelpNotes),groupKeys=new Set(allGroups.map(g=>groupKeyFor(g.id)));
  const schedules=raw.groupMorningSchedules??{};
  if(typeof schedules!=='object'||Array.isArray(schedules)||Object.entries(schedules).some(([key,value])=>
    !groupKeys.has(key)||!validMorningSchedule(value)))throw Error('STATE_INVALID');
  const customAttempts=raw.customMorningAttempts;
  if(customAttempts!==undefined&&(!customAttempts||typeof customAttempts.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(customAttempts.date)||
    Object.entries(customAttempts).some(([key,value])=>key!=='date'&&(!isHash(key)||!validMorningAttempt(value)))))throw Error('STATE_INVALID');
  const groupLinks=raw.groupLinks===undefined?{}:raw.groupLinks;
  if(!groupLinks||typeof groupLinks!=='object'||Array.isArray(groupLinks))throw Error('STATE_INVALID');
  const links=Object.entries(groupLinks);
  const names=raw.groupNames??{};
  if(typeof names!=='object'||Array.isArray(names)||Object.entries(names).some(([key,row])=>
    !groupKeys.has(key)||!row||typeof row!=='object'||Array.isArray(row)||Object.entries(row).some(([source,name])=>
      !['official','milky'].includes(source)||!validGroupName(name))))throw Error('STATE_INVALID');
  if(links.some(([key,link])=>!groupKeys.has(key)||!validGroupLink(link)) ||
    new Set(links.map(([,link])=>link.account+'/'+link.peer)).size!==links.length)throw Error('STATE_INVALID');
  for(const {id} of allGroups.filter(g=>isOrdinaryGroupId(g.id))){
    const link=groupLinks[groupKeyFor(id)];
    if(link?.active!=='milky'||ordinaryGroupId(link.account,link.peer)!==id)throw Error('STATE_INVALID');
  }
  if(helpNotes.some(([key,note])=>!groupKeys.has(key)||typeof note!=='string'||normalizeGroupHelpNote(note)!==note))throw new Error('STATE_INVALID');
  const removedOfficialGroups=raw.removedOfficialGroups===undefined?[]:raw.removedOfficialGroups;
  if(!Array.isArray(removedOfficialGroups)||removedOfficialGroups.length>CORE_LIMITS.historySize||
      removedOfficialGroups.some(entry=>!validGroupKey(entry?.key)||!Number.isSafeInteger(entry.at)||entry.at<0)||
      new Set(removedOfficialGroups.map(entry=>entry.key)).size!==removedOfficialGroups.length)throw Error('STATE_INVALID');
  const wakeWords=raw.wakeWords===undefined?structuredClone(DEFAULT_WAKE_WORDS):raw.wakeWords;
  const wakeWordRevision=raw.wakeWordRevision??0;
  if (!validWakeWords(wakeWords)||!Number.isSafeInteger(wakeWordRevision)||wakeWordRevision<0||
      allGroups.some(g=>(g.disabledWakeWords||[]).some(id=>!wakeWords.some(w=>w.id===id)))) throw Error('STATE_INVALID');
  const morningAttempts=raw.morningAttempts;
  if(morningAttempts!==undefined&&(!morningAttempts||typeof morningAttempts!=='object'||Array.isArray(morningAttempts)||
      typeof morningAttempts.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(morningAttempts.date)||
      Object.entries(morningAttempts).some(([part,entry])=>part!=='date'&&
        (!Object.hasOwn(MORNING_PART_FEATURES,part)||!validMorningAttempt(entry)))))throw Error('STATE_INVALID');
  return {
    version: 1,
    ...(raw.scheduledTasks!==undefined?{scheduledTasks:restoreScheduledTasks(raw.scheduledTasks)}:{}),
    ownerId: raw.ownerId,
    paused: raw.ownerId ? raw.paused : true,
    pauseReason: raw.ownerId ? (raw.pauseReason ?? null) : 'UNPAIRED',
    attempts,
    deliveries,
    incoming,
    lastDeliveryCode: raw.lastDeliveryCode ?? null,
    allowedGroups,
    grayGroups,
    ...(links.length?{groupLinks:structuredClone(groupLinks)}:{}),
    ...(Object.keys(names).length?{groupNames:structuredClone(names)}:{}),
    ...(helpNotes.length?{groupHelpNotes:Object.fromEntries(helpNotes)}:{}),
    ...(removedOfficialGroups.length?{removedOfficialGroups:removedOfficialGroups.map(({key,at})=>({key,at}))}:{}),
    ...(Object.keys(schedules).length?{groupMorningSchedules:structuredClone(schedules)}:{}),
    ...(customAttempts?{customMorningAttempts:structuredClone(customAttempts)}:{}),
    ...(morningAttempts?{morningAttempts:structuredClone(morningAttempts)}:{}),
    wakeWords:structuredClone(wakeWords),wakeWordRevision,
  };
}

// Only return fixed categories. Upstream error text, URLs, message bodies and
// credentials must never reach status(), persisted state or API responses.
function classifyError(error) {
  // Preserve the existing settled-ledger vocabulary so an older release can
  // still read the latest state during rollback. The API keeps the exact cause.
  if(error?.code==='QQ_REQUEST_EXPIRED'&&error?.messageAttempted===false)return {code:'REQUEST_EXPIRED',persistedCode:'PLATFORM_REJECTED',pause:false,uncertain:false};
  if(error?.timedOut===true){
    if(error.messageAttempted===false)return {code:'PLATFORM_REJECTED',pause:false,uncertain:false,timeoutText:'图片上传到QQ超时（120秒时限），图片消息尚未提交，请稍后重试'};
    return {code:'DELIVERY_UNCERTAIN',pause:error.code!=='QQ_SEND_TIMEOUT',uncertain:true};
  }
  if(error?.code==='QQ_SEND_CANCELLED'&&error?.messageAttempted===false)return {code:'PLATFORM_REJECTED',pause:false,uncertain:false};
  if(error?.code==='QQ_TARGET_PERMISSION_DENIED'){
    return {code:error.code,persistedCode:'PERMISSION_DENIED',pause:false,uncertain:false};
  }
  if(error?.code==='QQ_NOT_CONNECTED'&&error.messageAttempted===false){
    return {code:'NOT_CONNECTED',persistedCode:'PLATFORM_REJECTED',pause:false,uncertain:false};
  }
  if(error?.code==='QQ_SERVICE_UNAVAILABLE'){
    return error.messageAttempted===false?
      {code:error.code,persistedCode:'PLATFORM_REJECTED',pause:false,uncertain:false}:
      {code:'DELIVERY_UNCERTAIN',pause:false,uncertain:true};
  }
  if(error?.messageAttempted===false&&['QQ_UPLOAD_FAILED','QQ_UPLOAD_RESPONSE_INVALID','QQ_CONNECTION_CHANGED'].includes(error.code)){
    return {code:'PLATFORM_REJECTED',pause:false,uncertain:false};
  }
  const status = Number(error?.httpStatus ?? error?.status ?? error?.statusCode);
  const category = `${error?.code ?? ''} ${error?.kind ?? ''}`.toLowerCase().slice(0, 256);
  const bizCode = error?.bizCode;
  if (status === 429 || /rate.?limit|too.?many|\b429\b/.test(category)) {
    return { code: 'RATE_LIMITED', pause: error?.code!=='QQ_RATE_LIMITED', uncertain: false };
  }
  if (status === 401 || status === 403 || /permission|forbidden|unauthori|auth.?fail/.test(category)) {
    return { code: 'PERMISSION_DENIED', pause: true, uncertain: false };
  }
  if (/content|sensitive|moderation/.test(category)) {
    return { code: 'CONTENT_REJECTED', pause: true, uncertain: false };
  }
  if (error?.fatal === true || /fatal/.test(category)) {
    return { code: 'FATAL_ERROR', pause: true, uncertain: error?.messageAttempted !== false && !(status >= 400 || (bizCode != null && String(bizCode) !== '0')) };
  }
  if ((status >= 400 && status < 500) || /reject|invalid.?target|invalid.?reply|expired.?reply|reply.*(?:invalid|expired)|target.*(?:invalid|expired)/.test(category) ||
      (bizCode !== undefined && bizCode !== null && String(bizCode) !== '0')) {
    // An explicit message rejection is final for this attempt, not a global outage.
    // Authentication, platform rate limits, fatal and uncertain failures above/below
    // retain their global stop behavior. Never retry this rejected message.
    return { code: 'PLATFORM_REJECTED', pause: false, uncertain: false };
  }
  if (error?.messageAttempted === false) return { code: 'PLATFORM_REJECTED', pause: true, uncertain: false };
  return { code: 'DELIVERY_UNCERTAIN', pause: true, uncertain: true };
}

/** Owner C2C notifications and explicitly allowed group replies share one serial queue. */
export class BridgeCore {
  #weatherAlertPermits=new WeakSet();
  #groupProbe;
  #loadState;
  #saveState;
  #send;
  #now;
  #state = initialState();
  #ready = false;
  #tail = Promise.resolve();
  #pairing = null;
  #candidate = null;
  #groupPairing = null;
  #groupCandidate = null;
  #pendingGroupJoins = new Set();
  #commandHandler;
  #feedbackStore;
  #helpSubscriptions;
  #pauseRequested = false;
  #limits;
  #groupContexts = new Map();
  #pendingIncoming = 0;
  #officialTail = Promise.resolve();
  #officialPending = 0;
  #milkyReplyTails = new Map();
  #officialRequest = new AsyncLocalStorage();
  #policyChange = new AbortController();
  #pauseEpoch = 0;
  #groupRestrictions = new Map();
  #groupRevisions = new Map();
  #morningRevisions = new Map();
  #qqRateLimitUntil = new Map();
  #ordinaryDirectory;
  #ownerChannels;
  ordinaryOwner(){return this.#ownerChannels?.forOwner(this.#state?.ownerId)??null;}
  ownerPreferences(){return this.ordinaryOwner()?this.#ownerChannels.preferences():{official:true,milky:false};}
  configureOwnerNotifications(data){
    return this.#enqueue(()=>this.ordinaryOwner()?this.#ownerChannels.change(data):result(false,'NOT_PAIRED'));
  }
  #removedEntries;
  #removedKeys=new Set();

  constructor({ loadState, saveState, send, ownerChannels, now = Date.now, commandHandler = null, feedbackStore = null, observeMessage = null, helpSubscriptions = () => ({}), limits = {} }) {
    if (![loadState, saveState, send, now].every((fn) => typeof fn === 'function')) {
      throw new TypeError('INVALID_CORE_DEPENDENCIES');
    }
    this.#ownerChannels = ownerChannels;
    this.#loadState = loadState;
    this.#saveState = saveState;
    this.#send = send;
    this.#now = now;
    this.#commandHandler = commandHandler;
    this.#feedbackStore = feedbackStore;
    this.#helpSubscriptions = helpSubscriptions;
    this.observeMessage = observeMessage;
    this.#limits = sendingLimits(limits);
  }

  #time() {
    const value = Number(this.#now());
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('INVALID_CLOCK');
    return value;
  }

  #budgetCode(now, { reply = false, count = 1, target } = {}) {
    if (this.#qqRateLimitUntil.get(target)>now) return 'RATE_LIMITED';
    const dayAttempts = this.#state.attempts.filter(entry => entry.day === hkDay(now)).length;
    if (reply && dayAttempts + count > this.#limits.dailyAttempts - this.#limits.reservedNotifications) return 'RATE_LIMIT_REPLY_DAY';
    if (dayAttempts + count > this.#limits.dailyAttempts) return 'RATE_LIMIT_DAY';
    if (this.#state.attempts.filter(entry => entry.at > now - 60_000).length + count > this.#limits.minuteAttempts) return 'RATE_LIMIT_MINUTE';
    return null;
  }

  #enqueue(work, measureQueue = true) {
    const queuedAt=performance.now();
    const pending = this.#tail.then(()=>{if(measureQueue)recordTiming('core_queue',performance.now()-queuedAt);return work();});
    this.#tail = pending.catch(() => {});
    return pending;
  }

  // Orchestrators may wait for pending settings saves before checking captured
  // permissions. A transient restriction during an unrelated save is not a
  // permanent cancellation of another morning subscription.
  waitForPendingOperations() {return this.#enqueue(()=>undefined,false);}

  #wakeWaitingCommands() {
    this.#policyChange.abort();
    this.#policyChange = new AbortController();
  }

  #commandStop(ticket) {
    if (!this.#ready) return 'NOT_READY';
    if (this.#state.paused || this.#pauseRequested || ticket.epoch !== this.#pauseEpoch) return 'PAUSED';
    if (ticket.groupId !== undefined && (!this.groupEnabled(ticket.groupId) ||
        this.#groupRevisions.get(ticket.groupId) !== ticket.revision)) return 'GROUP_ACCESS_DENIED';
    return this.#time() >= ticket.expiresAt ? 'REQUEST_EXPIRED' : null;
  }

  async #waitForQuota(ticket, retryAt) {
    while (!this.#commandStop(ticket) && this.#time() < retryAt && retryAt < ticket.expiresAt) {
      try { await delay(retryAt - this.#time(), undefined, { signal: this.#policyChange.signal }); }
      catch (error) { if (error.name !== 'AbortError') throw error; }
    }
    return retryAt < ticket.expiresAt && !this.#commandStop(ticket);
  }

  async #runWithQuota(ticket, work, queuedAt) {
    // Check the ledger under the same lock as sends. Wait outside that lock
    // so control operations and active notifications still get a turn.
    for (;;) {
      const outcome = await this.#enqueue(() => {
        const stop = this.#commandStop(ticket);
        if (stop) return result(false, stop);
        const now = this.#time();
        if (this.#budgetCode(now, { reply: true }) === 'RATE_LIMIT_MINUTE') {
          const attempts = this.#state.attempts.filter(row => row.at > now - 60_000)
            .map(row => row.at).sort((a,b) => b-a);
          return {retryAt: attempts[this.#limits.minuteAttempts - 1] + 60_000};
        }
        if (queuedAt !== undefined) recordTiming('core_queue', performance.now() - queuedAt);
        return this.#officialRequest.run(ticket, () => withHeavyWorkGuard(() => this.#commandStop(ticket), work));
      }, false);
      if (outcome.retryAt === undefined) return outcome;
      if (!await this.#waitForQuota(ticket, outcome.retryAt)) {
        return result(false, this.#commandStop(ticket) || 'REQUEST_EXPIRED');
      }
    }
  }

  // Route and persist under the normal lock. A render returns a non-thenable
  // envelope so neither the state lock nor the command tail waits for Python.
  #reply(response, incomingKey, target, groupId) {
    const ticket = this.#officialRequest.getStore();
    if (ticket && typeof response?.[deferredMedia] === 'function') {
      const finish = async () => {
        let reply;
        try { reply = await response[deferredMedia](); }
        catch (error) {
          recordRequestFailure(error);
          reply = {text:timeoutNotice(error)||'这次处理未完成，请稍后再试。',requiredFeature:response.requiredFeature};
        }
        const outcome = await this.#runWithQuota(ticket, () => this.#reply(reply, incomingKey, target, groupId));
        return outcome.pendingDelivery ?? outcome;
      };
      return {pendingDelivery:finish()};
    }
    if (!response) return result(true, 'IGNORED');
    return this.#notify({text:response.text, image:response.image, video:response.video,
      ...(response.richMedia===true?{richMedia:true}:{}),
      ...(groupId===undefined?{}:{requiredAccess:response.requiredAccess,requiredFeature:response.requiredFeature,sensitive:response.sensitive}),
      idempotencyKey:`reply:${incomingKey}`}, target, groupId);
  }

  #queueOfficial(ticket, work) {
    if (this.#officialPending >= MAX_OFFICIAL_COMMANDS) return result(false, 'BUSY');
    this.#officialPending++;
    const queuedAt = performance.now();
    const schedule = () => {
      const run = this.#officialTail.then(runCommand);
      this.#officialTail = run.catch(() => {});
      return run.then(outcome => outcome.pendingDelivery ?? outcome);
    };
    const runCommand = () => this.#runWithQuota(ticket, work, queuedAt);
    const ordinaryGroup = ticket.channel === 'milky' && ticket.groupId;
    const previous = ordinaryGroup && this.#milkyReplyTails.get(ordinaryGroup);
    const run = previous ? previous.then(schedule) : schedule();
    const tail = run.catch(() => {});
    if (ordinaryGroup) this.#milkyReplyTails.set(ordinaryGroup, tail);
    return run.finally(() => {
      this.#officialPending--;
      if (ordinaryGroup && this.#milkyReplyTails.get(ordinaryGroup) === tail) this.#milkyReplyTails.delete(ordinaryGroup);
    });
  }

  #canRememberGroup(groupId) {
    return this.#ready && Boolean(this.#state.ownerId) && !this.#state.paused && !this.#pauseRequested &&
      this.groupAccess(groupId)!==null;
  }

  groupAccess(groupId) {
    if(this.#groupRestrictions.has(groupId))return this.#groupRestrictions.get(groupId).access;
    if(this.#state.allowedGroups.some(g=>g.id===groupId))return 'white';
    if(this.#state.grayGroups.some(g=>g.id===groupId))return 'gray';
    return null;
  }

  groupEnabled(groupId) {
    const group=[...this.#state.allowedGroups,...this.#state.grayGroups].find(g=>g.id===groupId);
    return this.groupAccess(groupId)!==null && group?.enabled!==false;
  }

  groupRoutes() {
    return [...this.#state.allowedGroups,...this.#state.grayGroups].map(({id})=>{
      const key=groupKeyFor(id), link=this.#state.groupLinks?.[key];
      return {id,key,names:{...this.#state.groupNames?.[key]},...(link??{active:'official',revision:0}),ordinaryOnly:isOrdinaryGroupId(id)};
    });
  }

  clearOrdinaryDirectory() { this.#ordinaryDirectory=undefined; }

  async reconcileOrdinaryDirectory(account,directory,isCurrent) {
    if(!validQQNumber(account)||!(directory instanceof Map)||directory.size>5000||typeof isCurrent!=='function'||!isCurrent())return;
    const entries=new Map();
    for(const [peer,name] of directory){
      if(!validQQNumber(peer))return;
      const row=ordinaryEntry(account,peer,name);
      entries.set(row.key,row);
    }
    this.#ordinaryDirectory={entries,isCurrent};
    const updates=this.groupRoutes().filter(r=>r.account===account&&directory.has(r.peer)&&r.names.milky!==directory.get(r.peer));
    if(updates.length)await this.rememberGroupNames(updates.map(r=>({...r,name:directory.get(r.peer)})),'milky',isCurrent);
  }

  #removedGroupKeys() {
    if(this.#removedEntries!==this.#state.removedOfficialGroups){
      this.#removedEntries=this.#state.removedOfficialGroups;
      this.#removedKeys=new Set(this.#removedEntries?.map(row=>row.key));
    }
    return this.#removedKeys;
  }

  ordinaryGroupRemoved(account,peer) {
    if(!this.#removedGroupKeys().has(groupKeyFor(ordinaryGroupId(account,peer))))return false;
    // Older releases kept the removal marker when the owner reopened the group.
    return !this.groupRoutes().some(route=>route.account===account&&route.peer===peer);
  }

  discoveredOrdinaryGroups() {
    const directory=this.#ordinaryDirectory;
    if(!this.#state.ownerId||!directory?.isCurrent())return [];
    const linked=new Set(this.groupRoutes().filter(r=>r.peer).map(r=>r.account+'/'+r.peer));
    const removed=this.#removedGroupKeys(),groups=[];
    for(const row of directory.entries.values()){
      if(removed.has(row.key)||linked.has(row.account+'/'+row.peer))continue;
      groups.push({...describeGroup({...disabledGroup(row.id),name:row.name}),number:row.peer,discovered:true});
    }
    return groups;
  }

  #discoveredEntry(key) {
    const directory=this.#ordinaryDirectory,row=directory?.entries.get(key);
    if(!row||!this.#state.ownerId||!directory.isCurrent()||this.#removedGroupKeys().has(key))return;
    if(!this.groupRoutes().some(r=>r.account===row.account&&r.peer===row.peer))return row;
  }

  #editableGroup(key) {
    const stored=[...this.#state.allowedGroups,...this.#state.grayGroups].find(g=>groupKeyFor(g.id)===key);
    if(stored)return stored;
    const row=this.#discoveredEntry(key);
    if(row)return disabledGroup(row.id);
  }

  #groupForSave(next,key,list='allowedGroups'){
    const stored=[...next.allowedGroups,...next.grayGroups].find(g=>groupKeyFor(g.id)===key);
    if(stored)return {group:stored};
    // Recheck the active account and roster under the same lock as the first permission write.
    const row=this.#discoveredEntry(key);
    if(!row)return {code:'GROUP_NOT_FOUND'};
    if(next[list].length>=CORE_LIMITS[list])return {code:'GROUP_LIMIT_REACHED'};
    return {group:stageOrdinaryGroup(next,row,list)};
  }

  async rememberGroupNames(rows,source,isCurrent=()=>true) {
    if(!['milky','official'].includes(source)||!rows.length)return;
    await this.#enqueue(async()=>{
      if(!isCurrent())return;
      const names={...this.#state.groupNames};
      let changed=false;
      for(const {key,account,peer} of this.groupRoutes()){
        const row=rows.find(r=>r.key===key&&(source==='official'||(account===r.account&&peer===r.peer)));
        if(!row||!validGroupName(row.name)||row.name===names[key]?.[source])continue;
        names[key]={...names[key],[source]:row.name};
        changed=true;
      }
      if(changed)await this.#persist({...this.#state,groupNames:names});
    });
  }

  #displayName(group) {
    if(!group||group.name!==discoveredName(group.id))return group?.name;
    const key=groupKeyFor(group.id);
    const names=this.#state.groupNames?.[key];
    const active=this.#state.groupLinks?.[key]?.active;
    return names?.[active]||names?.official||names?.milky||group.name;
  }

  async openOrdinaryGroup(account,peer,groupName,isCurrent) {
    if(!validQQNumber(account)||!validQQNumber(peer))return result(false,'INVALID_INPUT');
    return this.#enqueue(async()=>{
      if(!this.#ready||!this.#state.ownerId)return result(false,'NOT_PAIRED');
      if(!isCurrent())return result(false,'GROUP_ROUTE_OFFLINE');
      const existing=this.groupRoutes().find(r=>r.account===account&&r.peer===peer);
      if(existing)return result(true,'GROUP_OPENED',{groupKey:existing.key});
      const entry=ordinaryEntry(account,peer,groupName),key=entry.key;
      const next=structuredClone(this.#state);
      if(this.#removedGroupKeys().has(key)){
        next.removedOfficialGroups=next.removedOfficialGroups.filter(r=>r.key!==key);
      }else if(this.#state.allowedGroups.length>=CORE_LIMITS.allowedGroups){
        if(this.#discoveredEntry(key))return result(true,'GROUP_OPENED',{groupKey:key});
        return result(false,'GROUP_LIMIT_REACHED');
      }else stageOrdinaryGroup(next,entry);
      try{await this.#persist(next);}catch{return this.#storageFailed();}
      return result(true,'GROUP_OPENED',{groupKey:key});
    });
  }

  async linkGroupRoute(groupKey,account,peer,groupName,isCurrent=()=>true) {
    if(!validGroupKey(groupKey)||!validQQNumber(account)||!validQQNumber(peer))return result(false,'INVALID_INPUT');
    return this.#enqueue(async()=>{
      if(!this.#ready||!this.#state.ownerId)return result(false,'NOT_PAIRED');
      if(!isCurrent())return result(false,'GROUP_ROUTE_UNVERIFIED');
      const routes=this.groupRoutes(), route=routes.find(r=>r.key===groupKey);
      if(!route)return result(false,'GROUP_NOT_FOUND');
      const existing=routes.find(r=>r.account===account&&r.peer===peer);
      if(route.peer||(existing&&!existing.ordinaryOnly))return result(false,'GROUP_ROUTE_ALREADY_LINKED');
      const next=structuredClone(this.#state);
      if(existing){
        const group=next.allowedGroups.find(g=>g.id===existing.id);
        if(!existing.unconfigured||!group||group.enabled||group.disabledWakeWords?.length||
          Object.values(group.features).some(Boolean)||next.groupMorningSchedules?.[existing.key]||next.groupHelpNotes?.[existing.key]!==undefined)return result(false,'GROUP_ROUTE_HAS_SETTINGS');
        next.allowedGroups=next.allowedGroups.filter(g=>g.id!==existing.id);
        delete next.groupLinks[existing.key];
        delete next.groupNames[existing.key];
      }
      const link={account,peer,active:'official',revision:1};
      next.groupLinks={...next.groupLinks,[groupKey]:link};
      if(validGroupName(groupName))next.groupNames={...next.groupNames,[groupKey]:{...next.groupNames?.[groupKey],milky:groupName}};
      try{await this.#persist(next);}
      catch{return this.#storageFailed();}
      return result(true,'GROUP_ROUTE_LINKED');
    });
  }

  async selectGroupRoute({groupKey,channel,revision},available) {
    if(!validGroupKey(groupKey)||!['official','milky'].includes(channel)||!Number.isSafeInteger(revision))return result(false,'INVALID_INPUT');
    const route=this.groupRoutes().find(r=>r.key===groupKey);
    if(!route?.peer||(route.ordinaryOnly&&channel==='official'))return result(false,'GROUP_ROUTE_UNLINKED');
    if(route.revision!==revision)return result(false,'GROUP_ROUTE_CHANGED');
    if(!available(route,channel))return result(false,'GROUP_ROUTE_OFFLINE');
    if(route.active===channel)return result(true,'GROUP_ROUTE_SAVED');
    const restriction=this.#restrictGroup(route.id,null);
    try{return await this.#enqueue(async()=>{
      const link=this.#state.groupLinks?.[groupKey];
      if(!link||link.revision!==revision)return result(false,'GROUP_ROUTE_CHANGED');
      if(!available({...route,...link},channel))return result(false,'GROUP_ROUTE_OFFLINE');
      const next={...this.#state,groupLinks:{...this.#state.groupLinks,[groupKey]:{...link,active:channel,revision:revision+1}}};
      try{await this.#persist(next);}catch{return this.#storageFailed();}
      return result(true,'GROUP_ROUTE_SAVED');
    });}finally{this.#releaseRestriction(route.id,restriction);}
  }

  groupFeatures(groupId) {
    const group=[...this.#state.allowedGroups,...this.#state.grayGroups].find(g=>g.id===groupId);
    return group?.features??defaultGroupFeatures(this.groupAccess(groupId));
  }

  #enabledWakeWords(groupId) {
    const group=[...this.#state.allowedGroups,...this.#state.grayGroups].find(g=>g.id===groupId);
    return this.#state.wakeWords.filter(word=>!(group?.disabledWakeWords||[]).includes(word.id));
  }

  #groupCommand(groupId,text,mentioned) {
    return parseGroupWake(text,mentioned,this.#enabledWakeWords(groupId));
  }

  feedbackWords(groupId) {
    return this.#feedbackStore && this.groupEnabled(groupId) && this.sendingEnabled()
      ? this.#enabledWakeWords(groupId).map(word => word.text) : null;
  }

  addressesGroupMessage(groupId,text) {
    return this.groupEnabled(groupId) && typeof text==='string' && this.#groupCommand(groupId,text,false).addressed;
  }

  #wakeWordHelp(groupId) {
    const names=this.#enabledWakeWords(groupId).map(word=>word.text).join('、');
    const visible=Array.from(names);
    return names?'也可用'+visible.slice(0,300).join('')+(visible.length>300?'…（完整列表见控制台）':'')+'加空格。':'本群已关闭全部唤醒词。';
  }

  canUseFeature(groupId,feature) {
    if (feature==='notifications' && groupId!==undefined) {
      const group=[...this.#state.allowedGroups,...this.#state.grayGroups].find(g=>g.id===groupId);
      return this.groupEnabled(groupId) && !group?.features && this.groupAccess(groupId)==='white';
    }
    return groupId===undefined || (this.groupEnabled(groupId) && this.groupFeatures(groupId)[feature]===true);
  }

  canDeliver({groupId,requiredAccess='chat',requiredFeature,proactiveGroup=false,deliveryDeadline,weatherAlertPermit}={}) {
    if(!validDeliveryDeadline(deliveryDeadline)||(deliveryDeadline!==undefined&&this.#time()>=deliveryDeadline))return false;
    if(!this.sendingEnabled())return false;
    if(weatherAlertPermit!==undefined){
      if(!this.#weatherAlertPermits.has(weatherAlertPermit)||!weatherAlertPermit.current())return false;
      return groupId===undefined||(this.groupAccess(groupId)==='white'&&this.canUseFeature(groupId,'weather'));
    }
    if(groupId===undefined)return true;
    return this.#groupCanDeliver(groupId,requiredAccess,requiredFeature,proactiveGroup);
  }

  #groupCanDeliver(groupId,requiredAccess,requiredFeature,proactiveGroup) {
    if (!this.groupEnabled(groupId)) return false;
    if(proactiveGroup&&requiredFeature==='connectionProbe')return this.groupAccess(groupId)==='white'&&
      this.#groupProbe?.id===groupId&&this.#groupProbe.current();
    if (proactiveGroup && requiredFeature==='scheduledTasks') return this.canUseFeature(groupId,'scheduledTasks');
    if (proactiveGroup) return this.canUseFeature(groupId,isMorningFeature(requiredFeature)?requiredFeature:'notifications') &&
      (!requiredFeature || this.canUseFeature(groupId,requiredFeature));
    return requiredFeature ? this.canUseFeature(groupId,requiredFeature) :
      !(requiredAccess==='white') || this.groupAccess(groupId)==='white';
  }

  #bindRequest(context, incomingKey, target, groupId, eventKey, mentionEvent) {
    let acknowledged = false;
    const ticket = this.#officialRequest.getStore();
    if (ticket) Object.defineProperty(context, deferredMedia, {value:true});
    if (ticket) Object.defineProperty(context, 'waitForQuota', {value: at => this.#waitForQuota(ticket, at)});
    const revision=this.#groupRevisions.get(groupId);
    const current=()=>(!ticket || !this.#commandStop(ticket)) && (groupId===undefined||this.#groupRevisions.get(groupId)===revision);
    if (groupId!==undefined) context.features=structuredClone(this.groupFeatures(groupId));
    if (groupId!==undefined) context.policyRevision=revision||0;
    if(current()&&this.canDeliver({groupId,requiredFeature:'scheduledTasks'})){
      const {sessionKey:actor,scopeKey}=context;
      const rows=this.#state.scheduledTasks??[];
      Object.defineProperties(context,{
        selectedGroupMemberCount:{value:mentionEvent?.members.length??0},
        scheduledTasks:{value:visibleScheduledTasks(rows,actor,scopeKey)},
        applySchedule:{value:async plan=>{
          if(!current()||!this.canDeliver({groupId,requiredFeature:'scheduledTasks'}))return '当前会话已停用定时功能。';
          const change=changeScheduledTasks(this.#state.scheduledTasks??[],actor,scopeKey,plan,this.#time(),mentionEvent);
          if(change.rows){
            try{await this.#persist({...this.#state,scheduledTasks:change.rows});}
            catch{this.#storageFailed();return '定时任务保存失败，请稍后查看。';}
          }
          return change.text;
        }},
      });
    }
    Object.defineProperties(context, {
      eventKey: { enumerable:false, value:eventKey||incomingKey },
      authorize: { enumerable:false, value:(required,feature) => current()&&this.canDeliver({groupId,requiredAccess:required,requiredFeature:feature}) },
      allowsFeature: { enumerable:false, value:feature => current()&&this.canUseFeature(groupId,feature) },
      progress: { enumerable:false, value:async stage => {
        if(!['campus-fetch','campus-fetch-current'].includes(stage)||acknowledged||!current()||!this.canDeliver({groupId,requiredFeature:'campus'}))return false;
        // Reserve enough capacity for both the acknowledgement and final reply.
        if(this.#budgetCode(this.#time(),{reply:true,count:2,target:groupId??this.#state.ownerId})){
          // For a queued command the final result takes the last available slot.
          return Boolean(ticket) && !this.#budgetCode(this.#time(),{reply:true,target:groupId??this.#state.ownerId});
        }
        acknowledged=true;
        const delivery=await this.#notify({text:stage==='campus-fetch-current'?'正在抓取数据，随后生成当前推荐图':'正在抓取数据',requiredAccess:'white',requiredFeature:'campus',progress:true,
          idempotencyKey:`progress:${incomingKey}:campus-fetch`},target,groupId);
        return delivery.code==='SENT';
      } },
    });
    return context;
  }

  #restrictGroup(groupId,access,morningFeatures=MORNING_FEATURE_KEYS){
    this.#groupRevisions.set(groupId,(this.#groupRevisions.get(groupId)||0)+1);
    this.#wakeWaitingCommands();
    const morning=this.#morningRevisions.get(groupId)||{};
    for (const feature of morningFeatures) morning[feature]=(morning[feature]||0)+1;
    this.#morningRevisions.set(groupId,morning);
    if(access==='white')return null; // Promotion takes effect only after persistence.
    const ticket={access};this.#groupRestrictions.set(groupId,ticket);this.#groupContexts.delete(groupId);return ticket;
  }
  #releaseRestriction(groupId,ticket){if(ticket&&this.#groupRestrictions.get(groupId)===ticket)this.#groupRestrictions.delete(groupId);}

  #groupContext(groupId) {
    const now = this.#time();
    let context = this.#groupContexts.get(groupId);
    if (!context) {
      context = { rows: [], seen: new Map() };
      this.#groupContexts.set(groupId, context);
    }
    context.rows = context.rows.filter(row => row.at <= now && now - row.at < GROUP_CONTEXT_TTL_MS);
    for (const [key, at] of context.seen) if (at > now || now - at >= GROUP_CONTEXT_TTL_MS) context.seen.delete(key);
    return context;
  }

  #rememberGroup(groupId, { key, speaker, role, text }) {
    if (!this.#canRememberGroup(groupId) || !this.canUseFeature(groupId,'memory')) return;
    const context = this.#groupContext(groupId);
    if (context.seen.has(key)) return;
    const cleaned = sanitizeContextText(text);
    if (!cleaned) return;
    const now = this.#time();
    context.seen.set(key, now);
    while (context.seen.size > GROUP_CONTEXT_SEEN_LIMIT) context.seen.delete(context.seen.keys().next().value);
    context.rows.push({ key, at: now, speaker, role, text: cleaned });
    context.rows = context.rows.slice(-GROUP_CONTEXT_SIZE);
  }

  #groupMessageContext(groupId, senderId, excludeKey) {
    const currentSpeaker = 'member-' + hash('group-sender:' + groupId + ':' + senderId).slice(0, 12);
    return { scope: 'group', access:this.groupAccess(groupId), sessionKey: hash('chat:group:' + groupId + ':' + senderId),
      scopeKey: hash('chat-scope-group:' + groupId), userKey: hash('chat-user:' + senderId), currentSpeaker,
      groupContext: this.canUseFeature(groupId,'memory') ? this.#groupContext(groupId).rows.filter(row=>excludeKey===undefined||row.key!==excludeKey).map(({ speaker, role, text }) => ({ speaker, role, text })) : [] };
  }

  async #persist(next) {
    await this.#saveState(structuredClone(next));
    this.#state = next;
  }

  #storageFailed() {
    this.#pauseEpoch++;
    this.#wakeWaitingCommands();
    this.#clearGroupPairing();
    this.#groupContexts.clear();
    this.#state.paused = true;
    this.#state.pauseReason = 'STORAGE_ERROR';
    return result(false, 'STORAGE_ERROR');
  }

  async init() {
    return this.#enqueue(async () => {
      if (this.#ready) return this.status();
      let raw;
      try { raw = await this.#loadState(); } catch { throw new Error('STATE_LOAD_FAILED'); }
      const state = restoreState(raw);
      let recovered = false;
      for (const entry of state.deliveries) {
        if (entry.state === 'inFlight') {
          entry.state = 'uncertain';
          entry.code = 'DELIVERY_UNCERTAIN';
          recovered = true;
        }
      }
      if (recovered) {
        state.paused = true;
        state.pauseReason = 'DELIVERY_UNCERTAIN';
        state.lastDeliveryCode = 'DELIVERY_UNCERTAIN';
      }
      try { await this.#persist(state); } catch { throw new Error('STATE_SAVE_FAILED'); }
      this.#ready = true;
      return this.status();
    });
  }

  sendingEnabled() {
    return this.#ready && Boolean(this.#state.ownerId) && !this.#state.paused && !this.#pauseRequested;
  }

  status({includeHelpNotes=true}={}) {
    const now = this.#time();
    const day = hkDay(now);
    const dailyAttempts = this.#state.attempts.filter(entry => entry.day === day).length;
    const helpNotes=includeHelpNotes?this.#state.groupHelpNotes:undefined;
    return {
      ready: this.#ready,
      paired: Boolean(this.#state.ownerId),
      ownerHint: hint(this.#state.ownerId),
      pendingPairing: Boolean(this.#candidate && now < this.#candidate.expiresAt),
      candidateHint: this.#candidate && now < this.#candidate.expiresAt ? hint(this.#candidate.ownerId) : null,
      paused: this.#state.paused || this.#pauseRequested,
      pauseReason: this.#state.pauseReason,
      dailyAttempts,
      minuteAttempts: this.#state.attempts.filter((entry) => entry.at > now - 60_000).length,
      limits: { ...this.#limits, replyDailyAttempts: this.#limits.dailyAttempts - this.#limits.reservedNotifications },
      remainingDailyAttempts: Math.max(0, this.#limits.dailyAttempts - dailyAttempts),
      day,
      timezone: 'Asia/Hong_Kong',
      lastDeliveryCode: this.#state.lastDeliveryCode,
      uncertainDeliveries: this.#state.deliveries.filter((entry) => entry.state === 'uncertain' || entry.state === 'inFlight').length,
      groupCount: this.#state.allowedGroups.length,
      allowedGroups: this.#state.allowedGroups.map(g=>describeGroup({...g,name:this.#displayName(g)},'white',helpNotes,this.#state.groupMorningSchedules)),
      grayGroupCount:this.#state.grayGroups.length,
      grayGroups:this.#state.grayGroups.map(g=>describeGroup({...g,name:this.#displayName(g)},'gray',helpNotes,this.#state.groupMorningSchedules)),
      groupFeatureCatalog:GROUP_FEATURES.filter(feature=>!feature.hidden),
      groupDefaultFeatures:basicGroupFeatures(),
      groupHelpNote:{...HELP_NOTE_LIMITS,defaultWhenChatOff:DEFAULT_CHAT_OFF_HELP_NOTE},
      wakeWords:structuredClone(this.#state.wakeWords),wakeWordRevision:this.#state.wakeWordRevision,wakeWordLimits:WAKE_WORD_LIMITS,
      pendingGroupPairing: Boolean((this.#groupPairing && now < this.#groupPairing.expiresAt) ||
        (this.#groupCandidate && now < this.#groupCandidate.expiresAt)),
      pendingGroup: this.#groupCandidate && now < this.#groupCandidate.expiresAt
        ? { ...describeGroup(this.#groupCandidate), ...(this.#groupCandidate.access==='gray'?{access:'gray'}:{}), expiresAt: this.#groupCandidate.expiresAt } : null,
    };
  }

  groupDeliveryLog(groupKey) {
    if (!validGroupKey(groupKey)) return result(false, 'INVALID_INPUT');
    if (!this.#editableGroup(groupKey)) return result(false, 'GROUP_NOT_FOUND');
    return result(true, 'OK', {entries: groupFailureHistory(this.#state.deliveries, groupKey)});
  }

  async startPairing() {
    return this.#enqueue(async () => {
      if (!this.#ready) return result(false, 'NOT_READY');
      if (this.#state.ownerId) return result(false, 'ALREADY_PAIRED');
      const expiresAt = this.#time() + CORE_LIMITS.pairingTtlMs;
      const code = randomBytes(16).toString('hex');
      this.#pairing = { code, expiresAt };
      this.#candidate = null;
      return result(true, 'PAIRING_STARTED', { pairingCode: code, expiresAt });
    });
  }

  async cancelPairing() {
    // Configuration changes/disconnects also discard ephemeral conversation data.
    this.#groupContexts.clear();
    return this.#enqueue(async () => {
      this.#pairing = null;
      this.#candidate = null;
      this.#clearGroupPairing();
      this.#groupContexts.clear();
      return result(true, 'PAIRING_CANCELLED');
    });
  }

  #clearGroupPairing() {
    this.#groupPairing = null;
    this.#groupCandidate = null;
  }

  async startGroupPairing({ name, access='white' } = {}) {
    return this.#enqueue(async () => {
      if (!this.#ready) return result(false, 'NOT_READY');
      if (!this.#state.ownerId) return result(false, 'NOT_PAIRED');
      if (this.#state.paused) return result(false, 'PAUSED');
      const normalizedName = typeof name === 'string' ? name.trim() : name;
      if (!validGroupName(normalizedName)||!['white','gray'].includes(access)) return result(false, 'INVALID_INPUT');
      if ((access==='white'?this.#state.allowedGroups:this.#state.grayGroups).length >= (access==='gray'?CORE_LIMITS.grayGroups:CORE_LIMITS.allowedGroups)) return result(false, 'GROUP_LIMIT_REACHED');
      const expiresAt = this.#time() + CORE_LIMITS.pairingTtlMs;
      const code = randomBytes(16).toString('hex');
      this.#groupPairing = { name: normalizedName, access, code, expiresAt };
      this.#groupCandidate = null;
      return result(true, 'GROUP_PAIRING_STARTED', { groupPairingCode: code, expiresAt });
    });
  }

  async cancelGroupPairing() {
    return this.#enqueue(async () => {
      this.#clearGroupPairing();
      return result(true, 'GROUP_PAIRING_CANCELLED');
    });
  }

  async confirmGroupPairing({ groupKey,features } = {}) {
    return this.#enqueue(async () => {
      if (!this.#ready) return result(false, 'NOT_READY');
      if (!this.#state.ownerId) return result(false, 'NOT_PAIRED');
      if (this.#state.paused) return result(false, 'PAUSED');
      if (!validGroupKey(groupKey)) return result(false, 'INVALID_INPUT');
      if (features!==undefined&&!validGroupFeatures(features)) return result(false,'INVALID_INPUT');
      if (!this.#groupCandidate) return result(false, 'NO_GROUP_PAIRING_CANDIDATE');
      if (this.#time() >= this.#groupCandidate.expiresAt) {
        this.#clearGroupPairing();
        return result(false, 'GROUP_PAIRING_EXPIRED');
      }
      if (groupKey !== groupKeyFor(this.#groupCandidate.id)) return result(false, 'GROUP_PAIRING_KEY_MISMATCH');
      if ([...this.#state.allowedGroups,...this.#state.grayGroups].some(group => group.id === this.#groupCandidate.id)) return result(false, 'GROUP_ALREADY_ALLOWED');
      const access=this.#groupCandidate.access||'white',key=access==='gray'?'grayGroups':'allowedGroups';
      if (this.#state[key].length >= (access==='gray'?CORE_LIMITS.grayGroups:CORE_LIMITS.allowedGroups)) return result(false, 'GROUP_LIMIT_REACHED');
      const next = structuredClone(this.#state);
      // Existing operator clients retain their default; the console always
      // submits an explicit mask, initially the basic three features.
      next[key].push({ id: this.#groupCandidate.id, name: this.#groupCandidate.name,
        ...(features===undefined?{}:{enabled:true,features:normalizeGroupFeatures(features)}) });
      if (next.removedOfficialGroups) next.removedOfficialGroups=next.removedOfficialGroups.filter(entry=>entry.key!==groupKey);
      try { await this.#persist(next); } catch { return this.#storageFailed(); }
      this.#clearGroupPairing();
      return result(true, access==='gray'?'GRAY_GROUP_ALLOWED':'GROUP_ALLOWED', { status: this.status() });
    });
  }

  async recordOfficialGroupJoin({groupId, joinedAt, messageId, isCurrent} = {}) {
    if (!validGroupId(groupId) || isOrdinaryGroupId(groupId) || !Number.isSafeInteger(joinedAt) || typeof isCurrent !== 'function' ||
        (messageId !== undefined && !validId(messageId))) {
      return result(false, 'INVALID_INPUT');
    }
    const fromMessage=messageId!==undefined;
    const age=this.#time()-joinedAt;
    if (age < -GROUP_JOIN_CLOCK_SKEW_MS || age > GROUP_JOIN_MAX_AGE_MS) return result(false, 'GROUP_JOIN_EXPIRED');
    const groupKey=groupKeyFor(groupId);
    const eventKey=hash(fromMessage?`official-group-seen:${groupId}:${messageId}`:`official-group-join:${groupId}:${joinedAt}`);
    const pendingKey=fromMessage?groupKey:eventKey;
    if (this.#pendingGroupJoins.has(pendingKey) || this.#state.incoming.includes(eventKey)) return result(false, 'DUPLICATE');
    if (this.#pendingGroupJoins.size >= CORE_LIMITS.allowedGroups) return result(false, 'BUSY');
    this.#pendingGroupJoins.add(pendingKey);
    try {
      return await this.#enqueue(async () => {
        if (!this.#ready || !this.#state.ownerId) return result(false, 'NOT_PAIRED');
        if (!isCurrent()) return result(false, 'GROUP_JOIN_DISCONNECTED');
        const exists = [...this.#state.allowedGroups, ...this.#state.grayGroups].some(group => group.id === groupId);
        if (fromMessage && exists) return result(false, 'GROUP_ALREADY_ALLOWED');
        const removal=this.#state.removedOfficialGroups?.find(entry=>entry.key===groupKey);
        if (removal && (fromMessage || joinedAt<=removal.at)) return result(false,'GROUP_DISCOVERY_REMOVED');
        const now=this.#time();
        if (fromMessage && (this.#groupPairing?.expiresAt>now ||
            (this.#groupCandidate?.id===groupId && this.#groupCandidate.expiresAt>now))) return result(false,'GROUP_PAIRING_ACTIVE');
        if (!exists && this.#state.allowedGroups.length >= CORE_LIMITS.allowedGroups) return result(false, 'GROUP_LIMIT_REACHED');
        const next = structuredClone(this.#state);
        next.incoming = [...next.incoming, eventKey].slice(-CORE_LIMITS.historySize);
        if (removal) next.removedOfficialGroups=next.removedOfficialGroups.filter(entry=>entry.key!==groupKey);
        if (!exists) {
          next.allowedGroups.push(disabledGroup(groupId));
        }
        try { await this.#persist(next); } catch { return this.#storageFailed(); }
        if (this.#groupCandidate?.id === groupId) this.#clearGroupPairing();
        return result(true, exists ? 'GROUP_ALREADY_ALLOWED' : 'GROUP_JOIN_RECORDED');
      }, false);
    } finally {
      this.#pendingGroupJoins.delete(pendingKey);
    }
  }

  async changeWakeWord({operation,id,text,revision}={}) {
    const normalized=normalizeWakeWord(text);
    if (!['add','rename','delete'].includes(operation)||(operation==='add'&&id!==undefined)||!Number.isSafeInteger(revision)||revision<0||
        (operation!=='delete'&&!validWakeWordText(normalized))) return result(false,'INVALID_WAKE_WORD');
    if (revision!==this.#state.wakeWordRevision) return result(false,'WAKE_WORDS_CHANGED');
    if (operation!=='add'&&!this.#state.wakeWords.some(word=>word.id===id)) return result(false,'WAKE_WORD_NOT_FOUND');
    const tickets=[...this.#state.allowedGroups,...this.#state.grayGroups].map(g=>[g.id,this.#restrictGroup(g.id,null)]);
    try {
      return await this.#enqueue(async()=>{
        if (!this.#ready) return result(false,'NOT_READY');
        if (revision!==this.#state.wakeWordRevision) return result(false,'WAKE_WORDS_CHANGED');
        if (operation!=='delete'&&this.#state.wakeWords.some(word=>word.id!==id&&wakeWordKey(word.text)===wakeWordKey(normalized))) return result(false,'WAKE_WORD_EXISTS');
        if (operation==='add'&&this.#state.wakeWords.length>=WAKE_WORD_LIMITS.count) return result(false,'WAKE_WORD_LIMIT');
        const next=structuredClone(this.#state);
        if (operation==='add') next.wakeWords.push({id:randomBytes(8).toString('hex'),text:normalized});
        else if (operation==='rename') next.wakeWords.find(word=>word.id===id).text=normalized;
        else {
          next.wakeWords=next.wakeWords.filter(word=>word.id!==id);
          for (const group of [...next.allowedGroups,...next.grayGroups]) if (group.disabledWakeWords) {
            group.disabledWakeWords=group.disabledWakeWords.filter(wordId=>wordId!==id);
          }
        }
        if (next.wakeWordRevision>=Number.MAX_SAFE_INTEGER) return result(false,'INVALID_INPUT');
        next.wakeWordRevision++;
        try {await this.#persist(next);} catch {return this.#storageFailed();}
        return result(true,'WAKE_WORDS_SAVED',{status:this.status()});
      });
    } finally {for (const [groupId,ticket] of tickets) this.#releaseRestriction(groupId,ticket);}
  }

  async setGroupWakeWords({groupKey,disabledWakeWords,revision}={}) {
    if (!validGroupKey(groupKey)||!validDisabledWakeWords(disabledWakeWords)||!Number.isSafeInteger(revision)||revision<0) return result(false,'INVALID_INPUT');
    if (revision!==this.#state.wakeWordRevision) return result(false,'WAKE_WORDS_CHANGED');
    const group=this.#editableGroup(groupKey);
    if (!group) return result(false,'GROUP_NOT_FOUND');
    const ticket=this.#restrictGroup(group.id,null);
    try {
      return await this.#enqueue(async()=>{
        if (revision!==this.#state.wakeWordRevision) return result(false,'WAKE_WORDS_CHANGED');
        if (disabledWakeWords.some(id=>!this.#state.wakeWords.some(word=>word.id===id))) return result(false,'INVALID_INPUT');
        const next=structuredClone(this.#state),{group:current,code}=this.#groupForSave(next,groupKey);
        if (!current) return result(false,code);
        current.disabledWakeWords=[...disabledWakeWords];
        if(next.groupLinks?.[groupKey]?.unconfigured)delete next.groupLinks[groupKey].unconfigured;
        try {await this.#persist(next);} catch {return this.#storageFailed();}
        return result(true,'GROUP_WAKE_WORDS_SAVED',{status:this.status()});
      });
    } finally {this.#releaseRestriction(group.id,ticket);}
  }

  async setGroupFeatures({groupKey,features,enabled,helpNote,morningSchedule}={}) {
    if(morningSchedule!==undefined&&!validMorningSchedule(morningSchedule))return result(false,'INVALID_INPUT');
    if (!validGroupKey(groupKey) || !validGroupFeatures(features) || typeof enabled!=='boolean') return result(false,'INVALID_INPUT');
    const normalizedNote=helpNote===undefined?undefined:normalizeGroupHelpNote(helpNote);
    if (normalizedNote===null) return result(false,'GROUP_HELP_NOTE_INVALID');
    const group=this.#editableGroup(groupKey);
    if (!group) return result(false,'GROUP_NOT_FOUND');
    // Block admission and ongoing work before waiting for the serial queue.
    const normalized=normalizeGroupFeatures(features),previous=group.features??this.groupFeatures(group.id);
    const changedMorning=enabled!==(group.enabled!==false)?MORNING_FEATURE_KEYS:
      MORNING_FEATURE_KEYS.filter(key=>previous[key]!==normalized[key] || (key==='morningWeather' && morningSchedule!==undefined &&
        morningScheduleKey(morningSchedule)!==morningScheduleKey(this.#state.groupMorningSchedules?.[groupKey])));
    const ticket=this.#restrictGroup(group.id,null,changedMorning);
    try {
      return await this.#enqueue(async()=>{
        const next=structuredClone(this.#state);
        const {group:current,code}=this.#groupForSave(next,groupKey);
        if (!current) return result(false,code);
        // Older consoles omit the new switch when saving unrelated preferences.
        if(!Object.hasOwn(features,'scheduledTasks'))normalized.scheduledTasks=current.features?.scheduledTasks===true;
        current.enabled=enabled;current.features=normalized;
        if((!enabled||!normalized.scheduledTasks)&&next.scheduledTasks)
          next.scheduledTasks=next.scheduledTasks.filter(row=>row.scopeKey!==hash('chat-scope-group:'+current.id));
        if(morningSchedule!==undefined){
          if(morningScheduleKey(morningSchedule)) next.groupMorningSchedules={...next.groupMorningSchedules,[groupKey]:structuredClone(morningSchedule)};
          else if(next.groupMorningSchedules)delete next.groupMorningSchedules[groupKey];
        }
        if(next.groupLinks?.[groupKey]?.unconfigured)delete next.groupLinks[groupKey].unconfigured;
        if (normalizedNote!==undefined) next.groupHelpNotes={...next.groupHelpNotes,[groupKey]:normalizedNote};
        try {await this.#persist(next);} catch {return this.#storageFailed();}
        return result(true,'GROUP_FEATURES_SAVED',{status:this.status()});
      });
    } finally {this.#releaseRestriction(group.id,ticket);}
  }

  async removeAllowedGroup({ groupKey } = {}) {
    const group=this.#editableGroup(groupKey);
    const ticket=group?this.#restrictGroup(group.id,null):null;
    try{
    return await this.#enqueue(async () => {
      if (!this.#ready) return result(false, 'NOT_READY');
      if (!this.#state.ownerId) return result(false, 'NOT_PAIRED');
      if (!validGroupKey(groupKey)) return result(false, 'INVALID_INPUT');
      if (!this.#editableGroup(groupKey)) return result(false, 'GROUP_NOT_FOUND');
      const next = structuredClone(this.#state);
      const removed=new Set([groupKey]),link=next.groupLinks?.[groupKey];
      if(link)removed.add(groupKeyFor(ordinaryGroupId(link.account,link.peer)));
      next.allowedGroups = next.allowedGroups.filter(group => groupKeyFor(group.id) !== groupKey);
      next.grayGroups = next.grayGroups.filter(group => groupKeyFor(group.id) !== groupKey);
      if(next.scheduledTasks)next.scheduledTasks=next.scheduledTasks.filter(row=>row.scopeKey!==hash('chat-scope-group:'+group.id));
      if (next.groupMorningSchedules) delete next.groupMorningSchedules[groupKey];
      if (next.groupHelpNotes) delete next.groupHelpNotes[groupKey];
      if (next.groupLinks) delete next.groupLinks[groupKey];
      if (next.groupNames) delete next.groupNames[groupKey];
      const at=this.#time();
      next.removedOfficialGroups=[...(next.removedOfficialGroups??[]).filter(entry=>!removed.has(entry.key)),
        ...[...removed].map(key=>({key,at}))].slice(-CORE_LIMITS.historySize);
      try { await this.#persist(next); } catch { return this.#storageFailed(); }
      for (const id of this.#groupContexts.keys()) if (groupKeyFor(id) === groupKey) this.#groupContexts.delete(id);
      return result(true, 'GROUP_REMOVED', { status: this.status() });
    });
    }finally{if(group)this.#releaseRestriction(group.id,ticket);}
  }

  async setGroupAccess({groupKey,access}={}){
    if(!validGroupKey(groupKey)||!['white','gray'].includes(access))return result(false,'INVALID_INPUT');
    const group=this.#editableGroup(groupKey);
    if(!group)return result(false,'GROUP_NOT_FOUND');
    const ticket=this.#restrictGroup(group.id,access);
    try{return await this.#enqueue(async()=>{
      if(!this.#ready)return result(false,'NOT_READY');
      if(!this.#state.ownerId)return result(false,'NOT_PAIRED');
      const key=access==='gray'?'grayGroups':'allowedGroups';
      const next=structuredClone(this.#state);
      const {group:current,code}=this.#groupForSave(next,groupKey,key);
      if(!current)return result(false,code);
      if(this.#state[key].some(g=>g.id===group.id) && current.features===undefined)return result(true,'GROUP_ACCESS_CHANGED',{status:this.status()});
      if(this.#state[key].length>=(access==='gray'?CORE_LIMITS.grayGroups:CORE_LIMITS.allowedGroups))return result(false,'GROUP_LIMIT_REACHED');
      next.allowedGroups=next.allowedGroups.filter(g=>g.id!==group.id);next.grayGroups=next.grayGroups.filter(g=>g.id!==group.id);
      const {features,...legacy}=current;
      next[key].push(legacy);
      if(next.groupLinks?.[groupKey]?.unconfigured)delete next.groupLinks[groupKey].unconfigured;
      try{await this.#persist(next);}catch{return this.#storageFailed();}
      this.#groupContexts.delete(group.id);
      return result(true,'GROUP_ACCESS_CHANGED',{status:this.status()});
    });}finally{this.#releaseRestriction(group.id,ticket);}
  }

  async confirmPairing() {
    return this.#enqueue(async () => {
      if (!this.#ready) return result(false, 'NOT_READY');
      if (this.#state.ownerId) return result(false, 'ALREADY_PAIRED');
      if (!this.#candidate) return result(false, 'NO_PAIRING_CANDIDATE');
      if (this.#time() >= this.#candidate.expiresAt) {
        this.#candidate = null;
        return result(false, 'PAIRING_EXPIRED');
      }
      const next = structuredClone(this.#state);
      next.ownerId = this.#candidate.ownerId;
      next.paused = false;
      next.pauseReason = null;
      try { await this.#persist(next); } catch { return this.#storageFailed(); }
      this.#candidate = null;
      this.#pairing = null;
      return result(true, 'PAIRED', { status: this.status() });
    });
  }

  async setPaused(paused) {
    if (paused === true && this.#ready && this.#state.ownerId) {
      this.#pauseRequested = true;
      this.#pauseEpoch++;
      this.#wakeWaitingCommands();
      this.#groupContexts.clear();
    }
    return this.#enqueue(async () => {
      if (!this.#ready) return result(false, 'NOT_READY');
      if (typeof paused !== 'boolean') return result(false, 'INVALID_INPUT');
      if (paused) this.#clearGroupPairing();
      if (!this.#state.ownerId) return result(false, 'NOT_PAIRED');
      const next = structuredClone(this.#state);
      next.paused = paused;
      next.pauseReason = paused ? 'LOCAL_PAUSE' : null;
      try { await this.#persist(next); } catch { return this.#storageFailed(); }
      this.#pauseRequested = paused;
      return result(true, paused ? 'PAUSED' : 'RESUMED');
    });
  }

  async #handleFeedback(message, body, channel, replyExpiresAt, incomingKey) {
    const {groupId, senderId} = message;
    const replyTarget = {scope:'group', targetId:groupId, msgId:message.id};
    const now = this.#time();
    const ticket = {groupId, channel, epoch:this.#pauseEpoch, revision:this.#groupRevisions.get(groupId),
      expiresAt:Number.isSafeInteger(replyExpiresAt) ? replyExpiresAt : now + 300000};
    if (ticket.expiresAt <= now && !message.feedbackOnly) return result(false, 'REQUEST_EXPIRED');
    const group = [...this.#state.allowedGroups, ...this.#state.grayGroups].find(g => g.id === groupId);
    const active = () => this.sendingEnabled() && this.groupEnabled(groupId) && ticket.epoch === this.#pauseEpoch &&
      ticket.revision === this.#groupRevisions.get(groupId) &&
      (this.#state.groupLinks?.[groupKeyFor(groupId)]?.active ?? 'official') === channel;
    const member = hash('group-sender:'+groupId+':'+senderId);
    const qq = channel === 'milky' && senderId.match(/^milky:\d+:(\d+)$/u);
    const author = typeof message.senderName === 'string' && message.senderName !== senderId
      ? [...message.senderName.replace(/[\p{Cc}\p{Cf}]/gu,'').trim()].slice(0,80).join('') : '';
    let code = 'EMPTY';
    if (body) {
      try {
        // Capture before waiting for any model, media or send slot. No text enters chat memory.
        code = await this.#feedbackStore.save({
          event:incomingKey, group:groupKeyFor(groupId), name:this.#displayName(group), member, author,
          identity:qq ? 'QQ '+qq[1] : '群成员 #'+member.slice(0,10),
          at:Number.isSafeInteger(message.sentAt) ? Math.min(now, message.sentAt) : now, content:body,
        }, active);
      } catch { code = 'UNAVAILABLE'; }
    }
    if (code === 'DUPLICATE') return result(false, code);
    if (code === 'CANCELLED' || !active()) return result(false,'GROUP_ACCESS_DENIED');
    if (this.#time() >= ticket.expiresAt) return result(code === 'STORED','FEEDBACK_'+code);
    const text = {STORED:FEEDBACK_ACK, LIMIT:'你今天在本群已反馈 3 条，请明天再试。',
      EMPTY:'请在「反馈」或「issue」后加空格，写下反馈内容。'}[code] ?? '反馈暂时无法保存，请稍后重试。';
    const send = () => this.#notify({text, feedback:true, idempotencyKey:'reply:'+incomingKey}, replyTarget, groupId);
    const outcome = code === 'STORED' ? await this.#runWithQuota(ticket, send)
      : await this.#enqueue(() => this.#officialRequest.run(ticket, send));
    return outcome.pendingDelivery ?? outcome;
  }

  async handleMessage(message, replyExpiresAt, channel='official') {
    // Capture only normalized scalar fields: a queued caller cannot replace its
    // identity/target while another request is waiting for a model or provider.
    if (message && typeof message === 'object') {
      const { kind, groupId, id, senderId, text, replyTarget, mentioned, media } = message;
      const members = Array.isArray(message.mentionedMembers) ? [...new Set(message.mentionedMembers.slice(0,100))] : [];
      message = { kind, groupId, id, senderId, text, senderName:message.senderName, sentAt:message.sentAt,
        feedbackOnly:channel === 'milky' && message.feedbackOnly === true,
        mentionedMembers:members, media:copyIncomingMedia(media), ...(mentioned === true ? { mentioned: true } : {}), ...(replyTarget ? { replyTarget: { ...replyTarget } } : {}) };
    }
    if (!this.#ready) return result(false, 'NOT_READY');
    if (!message || !['c2c','group'].includes(message.kind)) return result(false, 'SCOPE_DENIED');
    if (!validId(message.id) || !validId(message.senderId) || typeof message.text !== 'string' || message.text.length > CORE_LIMITS.textLength) return result(false, 'INVALID_INPUT');
    const privateLink=channel==='milky'&&message.kind==='c2c'?this.ordinaryOwner():null;
    const expectedOwner=privateLink?.alias??this.#state.ownerId;
    if(message.kind==='c2c'&&channel!=='official'&&
       (!privateLink||message.senderId!==privateLink.alias||message.replyTarget?.targetId!==privateLink.alias||
        message.replyTarget.scope!=='c2c'||message.replyTarget.msgId!==message.id||!Number.isSafeInteger(replyExpiresAt))){
      return result(false,'SENDER_DENIED');
    }
    if (this.#ready && this.#state.ownerId && message?.kind === 'c2c' &&
        message.senderId === expectedOwner && validId(message.id) &&
        typeof message.text === 'string' && message.text.trim() === '/pause') {
      this.#pauseRequested = true;
      this.#pauseEpoch++;
      this.#wakeWaitingCommands();
      this.#groupContexts.clear();
    }
    // Every queued incoming message consumes capacity by default. Only actual
    // owner management commands bypass it; group binding and public help/ping
    // cannot build an unbounded queue while a model/provider is pending.
    let groupContext, routeRevision, countedIncoming = true;
    const currentRoute=()=>this.#state.groupLinks?.[groupKeyFor(message.groupId)];
    if (this.#ready && message?.kind === 'group') {
      const { groupId, id, senderId, text, replyTarget } = message;
      if (!validGroupId(groupId)) return result(false, 'SCOPE_DENIED');
      if((currentRoute()?.active??'official')!==channel)return result(true,'IGNORED');
      routeRevision=currentRoute()?.revision??0;
      if (!validId(id) || !validId(senderId) || typeof text !== 'string' || text.length > CORE_LIMITS.textLength) return result(false, 'INVALID_INPUT');
      if (replyTarget?.scope !== 'group' || replyTarget.targetId !== groupId || replyTarget.msgId !== id) return result(false, 'GROUP_REPLY_TARGET_INVALID');
      if (!this.#state.ownerId) return result(false, 'NOT_PAIRED');
      if (this.#state.paused || this.#pauseRequested) return result(false, 'PAUSED');
      if (this.groupAccess(groupId) !== null && !this.groupEnabled(groupId)) return result(false, 'GROUP_DISABLED');
      if (this.#canRememberGroup(groupId)) {
        const { command, addressed } = this.#groupCommand(groupId,text, message.mentioned);
        const incomingKey = hash(`incoming:group:${groupId}:${id}`);
        if (addressed && this.#state.incoming.includes(incomingKey)) return result(false, 'DUPLICATE');
        const feedback = addressed ? feedbackBody(command) : null;
        if (feedback !== null) return this.#handleFeedback(message, feedback, channel, replyExpiresAt, incomingKey);
        if (message.feedbackOnly) return result(true, 'IGNORED');
        // Freeze preceding context at receipt, before recording this message.
        groupContext = this.#groupMessageContext(groupId, senderId,hash(`context:member:${groupId}:${id}`));
        if (!contextControl(command)) this.#rememberGroup(groupId, {
          key: hash(`context:member:${groupId}:${id}`), speaker: groupContext.currentSpeaker, role: 'member', text: command,
        });
        this.#observe(message,groupContext);
        // Ordinary allowed-group chatter never joins the expensive serial queue.
        if (!addressed || !command) return result(true, 'IGNORED');
        if (command.startsWith('/') && !['/ping', '/help'].includes(command)&&!/^\/(?:识图|记忆)(?:\s|$)/u.test(command)&&!/^\/(?:(?:开启|关闭)\s*)?实时预警(?:\s|$)/u.test(command)) return result(true, 'IGNORED');
        if(this.groupEnabled(groupId))setTraceMessage(text);
      } else if (!this.#groupPairing) return result(false, 'GROUP_DENIED');
    } else if (this.#ready && this.#state.ownerId && message?.kind === 'c2c') {
      if (message.senderId !== expectedOwner) return result(false, 'SENDER_DENIED');
      countedIncoming = !ownerControlCommands.has(message.text.trim());
      if (countedIncoming && (this.#state.paused || this.#pauseRequested)) return result(false, 'PAUSED');
      if(!this.#state.incoming.includes(hash(`incoming:c2c:${message.id}`)))setTraceMessage(message.text);
      if(countedIncoming)this.#observe(message,{scope:'c2c',sessionKey:hash('chat:c2c:'+message.senderId),scopeKey:hash('chat-scope-c2c:'+message.senderId),userKey:hash('chat-user:'+message.senderId)});
    }
    // Only the official adapter supplies the verified passive-reply deadline.
    // Pairing traffic retains its own small admission bound.
    const official = Number.isSafeInteger(replyExpiresAt) &&
      (message.kind === 'group' ? Boolean(groupContext) : expectedOwner === message.senderId && message.text.trim() !== '/pause');
    if (!official && countedIncoming && this.#pendingIncoming >= MAX_PENDING_INCOMING) return result(false, 'BUSY');
    if (!official && countedIncoming) this.#pendingIncoming++;
    const work = async () => {
      if (!this.#ready) return result(false, 'NOT_READY');
      if (message?.kind === 'group') {
        if((currentRoute()?.active??'official')!==channel||(currentRoute()?.revision??0)!==routeRevision)return result(true,'IGNORED');
        return this.#handleGroupMessage(message, groupContext, channel);
      }
      if (!message || message.kind !== 'c2c') return result(false, 'SCOPE_DENIED');
      const { id, senderId, text, replyTarget } = message;
      if (!validId(id) || !validId(senderId) || typeof text !== 'string' || text.length > CORE_LIMITS.textLength) {
        return result(false, 'INVALID_INPUT');
      }
      if (!this.#state.ownerId) {
        if (!this.#pairing) return result(false, 'NOT_PAIRED');
        if (this.#time() >= this.#pairing.expiresAt) {
          this.#pairing = null;
          return result(false, 'PAIRING_EXPIRED');
        }
        const match = /^\/pair ([a-f0-9]{32})$/.exec(text.trim());
        if (!match || !timingSafeEqual(Buffer.from(match[1]), Buffer.from(this.#pairing.code))) {
          return result(false, 'PAIRING_CODE_INVALID');
        }
        this.#candidate = { ownerId: senderId, expiresAt: this.#pairing.expiresAt };
        this.#pairing = null; // One use. A second sender cannot replace the candidate.
        return result(true, 'PAIRING_PENDING', { candidateHint: hint(senderId) });
      }
      if (senderId !== expectedOwner) return result(false, 'SENDER_DENIED');
      const incomingKey = hash(`incoming:c2c:${id}`);
      if (this.#state.incoming.includes(incomingKey)) return result(false, 'DUPLICATE');
      const next = structuredClone(this.#state);
      next.incoming.push(incomingKey);
      next.incoming = next.incoming.slice(-CORE_LIMITS.historySize);
      const command = text.trim();
      if (command === '/pause') {
        this.#clearGroupPairing();
        this.#groupContexts.clear();
        next.paused = true;
        next.pauseReason = 'OWNER_PAUSE';
      }
      try { await this.#persist(next); } catch { return this.#storageFailed(); }
      if (command === '/pause') return result(true, 'PAUSED');
      if (command === '/ping') {
        return this.#notify({ text: '连接正常（固定测试回复）', idempotencyKey: `reply:${incomingKey}` }, replyTarget);
      }
      if (command === '/status') {
        return this.#notify({ text: '状态：已配对；发送已启用；支持本人天气查询。发送“帮助”查看命令。', idempotencyKey: `reply:${incomingKey}` }, replyTarget);
      }
      if (this.#state.paused || this.#pauseRequested) return result(false, 'PAUSED');
      if (['帮助', '菜单', '/help'].includes(command)) {
        const budgetCode=this.#budgetCode(this.#time(),{reply:true,target:senderId});
        if (budgetCode) return result(false,budgetCode);
        const image=await this.#helpImage(undefined,privateLink?.key);
        return this.#notify({text:'私聊使用指南',image,idempotencyKey:`reply:${incomingKey}`},replyTarget);
      }
      if (this.#commandHandler) {
        const now = this.#time();
        const budgetCode = this.#budgetCode(now, { reply: true, target:senderId });
        if (budgetCode) return result(false, budgetCode);
        let response;
        const context=this.#bindRequest({scope:'c2c',sessionKey:hash('chat:c2c:'+senderId),
          scopeKey:hash('chat-scope-c2c:'+senderId),userKey:hash('chat-user:'+senderId)},incomingKey,replyTarget,undefined,hash('social-event:'+message.kind+':'+(message.groupId||'')+':'+message.id));
        if (message.media?.length || message.readVoiceTranscript) {
          context.media = message.media || [];
          context.mediaEventKey = context.eventKey;
          if (typeof message.readVoiceTranscript === 'function') context.readVoiceTranscript = message.readVoiceTranscript;
        }
        try { response = await this.#commandHandler(command, context); }
        catch(error) { response = { text: timeoutNotice(error)||'这次处理未完成，请稍后再试。' }; }
        return this.#reply(response,incomingKey,replyTarget);
      }
      return result(true, 'IGNORED');
    };
    if (official) return this.#queueOfficial({channel,expiresAt:replyExpiresAt, epoch:this.#pauseEpoch,
      groupId:message.groupId, revision:this.#groupRevisions.get(message.groupId)}, work);
    try { return await this.#enqueue(work); } finally { if (countedIncoming) this.#pendingIncoming--; }
  }

  #observe(message,context) {
    if(typeof this.observeMessage!=='function')return;
    const revision=this.#groupRevisions.get(message.groupId);
    const isAllowed=()=>this.sendingEnabled()&&(message.kind==='group'?this.groupEnabled(message.groupId)&&this.#groupRevisions.get(message.groupId)===revision:
      this.#state.ownerId===message.senderId||this.ordinaryOwner()?.alias===message.senderId);
    if(!isAllowed())return;
    const media = message.media || [];
    // Owner voice is processed once in the foreground after memory opt-out checks.
    const {command, addressed} = message.kind === 'group'
      ? this.#groupCommand(message.groupId, message.text, message.mentioned)
      : {command: message.text, addressed: true};
    const data={text:command,addressed,media:message.readVoiceTranscript?media.filter(a=>a.kind!=='audio'):media,eventKey:hash('social-event:'+message.kind+':'+(message.groupId||'')+':'+message.id)};
    try{Promise.resolve(this.observeMessage(data,{...context,eventKey:data.eventKey,isAllowed,
      allowsFeature:feature=>isAllowed()&&this.canUseFeature(message.groupId,feature)})).catch(()=>{});}catch{}
  }

  async #handleGroupMessage(message, groupContext, channel) {
    const { groupId, id, senderId, text, replyTarget } = message;
    // Reject legacy/un-normalized group objects before any query or mutation.
    if (!validGroupId(groupId)) return result(false, 'SCOPE_DENIED');
    if (!validId(id) || !validId(senderId) || typeof text !== 'string' || text.length > CORE_LIMITS.textLength) return result(false, 'INVALID_INPUT');
    if (replyTarget?.scope !== 'group' || replyTarget.targetId !== groupId || replyTarget.msgId !== id) return result(false, 'GROUP_REPLY_TARGET_INVALID');
    if (!this.#state.ownerId) return result(false, 'NOT_PAIRED');
    if (this.#state.paused || this.#pauseRequested) return result(false, 'PAUSED');
    const rawCommand = text.trim();
    if (this.groupAccess(groupId)===null) {
      if (!this.#groupPairing) return result(false, 'GROUP_DENIED');
      if (this.#time() >= this.#groupPairing.expiresAt) {
        this.#clearGroupPairing();
        return result(false, 'GROUP_PAIRING_EXPIRED');
      }
      const match = /^\/group-bind ([a-f0-9]{32})$/.exec(rawCommand);
      if (!match || !timingSafeEqual(Buffer.from(match[1]), Buffer.from(this.#groupPairing.code))) return result(false, 'GROUP_DENIED');
      this.#groupCandidate = { id: groupId, name: this.#groupPairing.name, access:this.#groupPairing.access, expiresAt: this.#groupPairing.expiresAt };
      this.#groupPairing = null;
      // Candidate capture is memory-only and sends no group acknowledgement.
      return result(true, 'GROUP_PAIRING_PENDING', { ...describeGroup(this.#groupCandidate), expiresAt: this.#groupCandidate.expiresAt });
    }
    if (!this.groupEnabled(groupId)) return result(false,'GROUP_DISABLED');
    const revision=this.#groupRevisions.get(groupId);
    // Official normalized @ events and leading aliases share the same path.
    const { command, addressed } = this.#groupCommand(groupId,rawCommand, message.mentioned);
    if (!addressed || !command) return result(true, 'IGNORED');
    // No group participant, including the owner, may invoke private management
    // or inspect owner status through group commands. /help is a fixed menu.
    if (command.startsWith('/') && !['/ping', '/help'].includes(command)&&!/^\/(?:识图|记忆)(?:\s|$)/u.test(command)&&!/^\/(?:(?:开启|关闭)\s*)?实时预警(?:\s|$)/u.test(command)) return result(true, 'IGNORED');
    const incomingKey = hash(`incoming:group:${groupId}:${id}`);
    if (this.#state.incoming.includes(incomingKey)) return result(false, 'DUPLICATE');
    const next = structuredClone(this.#state);
    next.incoming.push(incomingKey);
    next.incoming = next.incoming.slice(-CORE_LIMITS.historySize);
    try { await this.#persist(next); } catch { return this.#storageFailed(); }
    const target = { scope: 'group', targetId: groupId, msgId: id };
    if (command === '/ping') return this.#notify({ text: '连接正常（固定测试回复）', idempotencyKey: `reply:${incomingKey}` }, target, groupId);
    if (['帮助', '菜单', '/help'].includes(command)) {
      const budgetCode=this.#budgetCode(this.#time(),{reply:true,target:groupId});
      if (budgetCode) return result(false,budgetCode);
      const image=await this.#helpImage(groupId);
      if (!this.groupEnabled(groupId)||this.#groupRevisions.get(groupId)!==revision) return result(false,'GROUP_ACCESS_DENIED');
      return this.#notify({
        image,requiredAccess:'chat',text:'本群使用指南',idempotencyKey:`reply:${incomingKey}`,
      }, target, groupId);
    }
    if (this.#commandHandler) {
      if (this.#state.paused || this.#pauseRequested) return result(false, 'PAUSED');
      const now = this.#time();
      const budgetCode = this.#budgetCode(now, { reply: true, target:groupId });
      if (budgetCode) return result(false, budgetCode);
      let response;
      const access=this.groupAccess(groupId);
      const context=groupContext&&groupContext.access===access?groupContext:{ scope: 'group', access,
        sessionKey: hash('chat:group:'+groupId+':'+senderId), scopeKey: hash('chat-scope-group:'+groupId),
        userKey: hash('chat-user:'+senderId), currentSpeaker: 'member-'+hash('group-sender:'+groupId+':'+senderId).slice(0,12), groupContext: [] };
      const link=this.#state.groupLinks?.[groupKeyFor(groupId)];
      const sender=channel==='milky' ? senderId.match(/^milky:(\d+):(\d+)$/) : null;
      const mentionEvent={channel,account:link?.account,peer:link?.peer,text:command,members:message.mentionedMembers,
        sender:channel==='official'?senderId:sender?.[1]===link?.account?sender?.[2]:undefined};
      this.#bindRequest(context,incomingKey,target,groupId,hash('social-event:'+message.kind+':'+(message.groupId||'')+':'+message.id),mentionEvent);
      if(message.media?.length||message.readVoiceTranscript){
        context.media=message.media||[];context.mediaEventKey=context.eventKey;
        if (typeof message.readVoiceTranscript==='function') context.readVoiceTranscript=message.readVoiceTranscript;
      }
      try { response = await this.#commandHandler(command, context); }
      catch(error) { response = { text: timeoutNotice(error)||'这次处理未完成，请稍后再试。' }; }
      if (this.#groupRevisions.get(groupId)!==revision) return result(false,'GROUP_ACCESS_DENIED');
      if(response?.memoryReset===true)this.#groupContexts.delete(groupId);
      return this.#reply(response,incomingKey,target,groupId);
    }
    return result(true, 'IGNORED');
  }

  async deliverScheduledTasks(available) {
    if(!this.#state.scheduledTasks?.length||!this.sendingEnabled())return;
    return this.#enqueue(async()=>{
      if(!this.sendingEnabled())return;
      const now=this.#time();
      const due=this.#state.scheduledTasks.filter(row=>row.due<=now).sort((a,b)=>a.due-b.due);
      if(!due.length)return;
      const ownerKey=hash('chat-scope-c2c:'+this.#state.ownerId);
      const routes=new Map(this.groupRoutes().map(route=>[hash('chat-scope-group:'+route.id),route]));
      for(const task of due){
        const route=routes.get(task.scopeKey);
        const ordinary=task.scopeKey===this.ordinaryOwner()?.key;
        if(task.scopeKey!==ownerKey&&!ordinary&&!route)continue;
        if(task.mention&&!matchesMentionRoute(task.mention,route))continue;
        if(!this.canDeliver({groupId:route?.id,requiredFeature:'scheduledTasks',proactiveGroup:Boolean(route)})||
          !available(route,ordinary?'milky':'official')||this.#budgetCode(now,{target:route?.id??this.#state.ownerId}))continue;
        const text=task.kind==='reminder'?'提醒：'+task.body:task.body;
        return this.#notify({text,ownerChannel:ordinary?'milky':undefined,scheduledTask:task.id,mention:task.mention,requiredFeature:'scheduledTasks',
          idempotencyKey:'schedule:'+task.id+':'+task.due},undefined,route?.id,Boolean(route));
      }
    },false);
  }

  async notify(input) {
    // replyTarget in input is deliberately ignored. Public/API notifications
    // always address the persisted owner, never a caller-specified destination.
    const {text,idempotencyKey}=input??{};
    return this.#enqueue(() => this.#notifyOwners({text,idempotencyKey}));
  }

  // Incidents affecting the ordinary account must never loop back to it.
  notifyOfficialOwner({text,idempotencyKey}){
    return this.#enqueue(()=>this.#notify({text,idempotencyKey}));
  }

  #ownerTargets(key){
    const prefs=this.ownerPreferences();
    return [
      ...(prefs.official?[{destination:'owner',idempotencyKey:key}]:[]),
      ...(prefs.milky?[{destination:'owner-milky',ownerChannel:'milky',
        idempotencyKey:'owner-milky:'+hash(this.ordinaryOwner().key+':'+key)}]:[]),
    ];
  }

  async #notifyOwners(input){
    if(!validId(input.idempotencyKey))return result(false,'INVALID_INPUT');
    const targets=this.#ownerTargets(input.idempotencyKey);
    if(!targets.length)return result(false,'NOT_SUBSCRIBED');
    const receipts=[];
    for(const target of targets){
      receipts.push(await this.#notify({...input,...target}));
    }
    return receipts.find(r=>!r.ok&&r.code!=='DUPLICATE')??receipts.find(r=>r.ok)??receipts[0];
  }

  notifyGroupProbe(groupKey,nonce,deadline,isCurrent) {
    if(!validGroupKey(groupKey)||!(/^[a-f0-9]{32}$/).test(nonce)||typeof isCurrent!=='function')
      return Promise.resolve(result(false,'INVALID_INPUT'));
    return this.#enqueue(async()=>{
      const route=this.groupRoutes().find(r=>r.key===groupKey);
      if(!route||route.peer||!isCurrent())return result(false,'GROUP_ROUTE_CHANGED');
      this.#groupProbe={id:route.id,current:isCurrent};
      try{return await this.#notify({text:'群连接核验 '+nonce,idempotencyKey:'group-probe:'+nonce,
        requiredAccess:'white',requiredFeature:'connectionProbe',deliveryDeadline:deadline},undefined,route.id,true);}
      finally{this.#groupProbe=undefined;}
    });
  }

  async #helpImage(groupId,ownerKey) {
    const {renderHelpImage}=await import('./help-image.mjs');
    const groupKey=groupId===undefined ? undefined : groupKeyFor(groupId);
    const subscriptions=await this.#helpSubscriptions(groupKey,ownerKey);
    if(groupId===undefined) return renderHelpImage({
      features:{...defaultGroupFeatures('white'),scheduledTasks:true},privateChat:true,subscriptions,
    });
    return renderHelpImage({
      features:this.groupFeatures(groupId),words:this.#enabledWakeWords(groupId).map(word=>word.text),
      helpNote:this.#state.groupHelpNotes?.[groupKey],morningSchedule:this.#state.groupMorningSchedules?.[groupKey],
      subscriptions,
    });
  }

  // The admin selects a guide. Only the paired owner can receive its copy.
  async sendGroupHelpToOwner({groupKey,requestId}={}) {
    if(!validGroupKey(groupKey)||typeof requestId!=='string'||!/^[a-f0-9]{32}$/.test(requestId))
      return result(false,'INVALID_INPUT');
    return this.#enqueue(async()=>{
      const group=this.#editableGroup(groupKey);
      if(!group||!this.groupEnabled(group.id))return result(false,'GROUP_ACCESS_DENIED');
      if(!this.sendingEnabled())return result(false,'PAUSED');
      const revision=this.#groupRevisions.get(group.id);
      const image=await this.#helpImage(group.id);
      if(!this.groupEnabled(group.id)||this.#groupRevisions.get(group.id)!==revision)
        return result(false,'GROUP_ACCESS_DENIED');
      return this.#notify({text:'',image,idempotencyKey:'group-help-owner:'+requestId});
    });
  }

  async notifyImage({image,idempotencyKey}={}) {
    // Called only with media generated by the local weather service; no HTTP
    // or MCP input can supply images, file paths, URLs or arbitrary recipients.
    if(image===undefined)return result(false,'INVALID_INPUT');
    return this.#enqueue(() => this.#notifyOwners({text:'',image,idempotencyKey}));
  }

  weatherAlertTargets(){
    const link=this.ordinaryOwner();
    return [...(this.#state.ownerId?[{key:hash('chat-scope-c2c:'+this.#state.ownerId),scope:'c2c',name:link?'主人私聊 · 官方 Bot':'主人私聊',allowed:true}]:[]),
      ...(link?[{key:link.key,scope:'c2c',name:'主人私聊 · 小瘦鱼（普通 QQ）',allowed:true}]:[]),
      ...this.#state.allowedGroups.map(g=>({key:hash('chat-scope-group:'+g.id),groupKey:groupKeyFor(g.id),scope:'group',name:this.#displayName(g),
        allowed:this.groupEnabled(g.id)&&this.canUseFeature(g.id,'weather')}))];
  }

  weatherTargetGuard(targetKey) {
    const epoch=this.#pauseEpoch, owner=this.#state.ownerId;
    const group=this.#state.allowedGroups.find(g=>hash('chat-scope-group:'+g.id)===targetKey);
    const revision=this.#groupRevisions.get(group?.id);
    return ()=>epoch===this.#pauseEpoch&&this.#state.ownerId===owner&&
      (!group||this.#groupRevisions.get(group.id)===revision)&&
      this.weatherAlertTargets().some(t=>t.key===targetKey&&t.allowed);
  }

  /** A local subscription grant, never a recipient supplied by a model or QQ text. */
  notifyWeatherAlert({targetKey,text='',image,idempotencyKey,authorize,deliveryDeadline}={}){
    const ordinary=Boolean(targetKey&&this.ordinaryOwner()?.key===targetKey);
    const owner=ordinary||this.#state.ownerId&&hash('chat-scope-c2c:'+this.#state.ownerId)===targetKey;
    const group=this.#state.allowedGroups.find(g=>hash('chat-scope-group:'+g.id)===targetKey);
    if((!owner&&!group)||typeof authorize!=='function')return Promise.resolve(result(false,'ALERT_TARGET_DENIED'));
    const revision=this.#groupRevisions.get(group?.id),epoch=this.#pauseEpoch,ownerId=this.#state.ownerId;
    const permit={current:()=>this.#pauseEpoch===epoch&&this.#state.ownerId===ownerId&&authorize()===true&&
      (!group||this.#groupRevisions.get(group.id)===revision)};
    this.#weatherAlertPermits.add(permit);
    return this.#enqueue(()=>!permit.current()?result(false,'ALERT_CANCELLED'):
      this.#notify({text,image,idempotencyKey,ownerChannel:ordinary?'milky':undefined,requiredFeature:'weather',deliveryDeadline,weatherAlertPermit:permit},undefined,group?.id,Boolean(group)))
      .finally(()=>this.#weatherAlertPermits.delete(permit));
  }

  /** Explicitly authorized operation summaries only; recipients come from state. */
  async notifyAllAllowed({text,idempotencyKey}={}) {
    // This public text entry point deliberately discards caller-supplied media.
    return this.#notifyAllAllowed({text,idempotencyKey});
  }

  /** Internal generated-image operation; callers cannot choose recipients. */
  async notifyImageAllAllowed({image,idempotencyKey,groupsOnly=false,requiredFeature,groupTargets,deliveryDeadline}={}) {
    if(requiredFeature==='scheduledTasks'||!validDeliveryDeadline(deliveryDeadline))return result(false,'INVALID_INPUT',{results:[],attempted:0,sent:0});
    if (!Buffer.isBuffer(image?.buffer) || image.buffer.length < 8 || image.buffer.length > 5 * 1024 * 1024 ||
        !['image/png','image/jpeg'].includes(image.mimeType)) {
      return result(false, 'INVALID_INPUT', { results: [], attempted: 0, sent: 0 });
    }
    return this.#notifyAllAllowed({text:'',image,idempotencyKey,groupsOnly,requiredFeature,groupTargets,deliveryDeadline});
  }

  captureMorningTargets(feature) {
    if (feature!==undefined&&!isMorningFeature(feature)) return [];
    return [...this.#state.allowedGroups,...this.#state.grayGroups]
      .filter(g=>(feature?[feature]:MORNING_FEATURE_KEYS).some(key=>this.canUseFeature(g.id,key)))
      .map(g=>({groupKey:groupKeyFor(g.id),revision:this.#groupRevisions.get(g.id)||0,
        ...(this.#state.groupMorningSchedules?.[groupKeyFor(g.id)]?{morningSchedule:structuredClone(this.#state.groupMorningSchedules[groupKeyFor(g.id)])}:{}),
        morningRevisions:Object.fromEntries(MORNING_FEATURE_KEYS.filter(key=>this.canUseFeature(g.id,key))
          .map(key=>[key,this.#morningRevisions.get(g.id)?.[key]||0]))}));
  }

  #broadcastGroups(requiredFeature,groupTargets) {
    return [...this.#state.allowedGroups,...this.#state.grayGroups].filter(g=>
      this.groupEnabled(g.id)&&this.canUseFeature(g.id,requiredFeature||'notifications')&&
      (!groupTargets||groupTargets.some(t=>t.groupKey===groupKeyFor(g.id)&&
        (isMorningFeature(requiredFeature)&&t.morningRevisions?
          t.morningRevisions[requiredFeature]===(this.#morningRevisions.get(g.id)?.[requiredFeature]||0):
          t.revision===(this.#groupRevisions.get(g.id)||0)))));
  }

  pendingMorningParts(date,groupTargets) {
    return Object.fromEntries(['weather','campus'].map(part=>{
      const groups=this.#broadcastGroups(MORNING_PART_FEATURES[part],groupTargets);
      const count=groups.filter(g=>!this.#state.deliveries.some(d=>d.key===morningDeliveryKey(date,part,groupKeyFor(g.id)))).length;
      return [part,count];
    }));
  }

  // Claim before starting upstream work so a restart cannot reset the daily limit.
  claimMorningAttempt(date,part,authorize,scope=null) {
    return this.#enqueue(async()=>{
      if(!this.#ready||date!==hkDay(this.#time())||!Object.hasOwn(MORNING_PART_FEATURES,part)||!authorize()){
        return result(false,'MORNING_CANCELLED');
      }
      const field=scope?'customMorningAttempts':'morningAttempts',key=scope??part;
      const attempts=this.#state[field]?.date===date?this.#state[field]:{date};
      const {count=0,lastCode}=attempts[key]??{};
      if(count>=1+MORNING_MAX_RETRIES)return result(false,'MORNING_RETRIES_EXHAUSTED',{attempt:count,lastCode});
      const attempt=count+1;
      try{await this.#persist({...this.#state,[field]:{...attempts,[key]:{count:attempt,...(lastCode?{lastCode}:{})}}});}
      catch{return this.#storageFailed();}
      return {ok:true,attempt};
    },false);
  }

  recordMorningFailure(date,part,attempt,code,scope=null) {
    return this.#enqueue(async()=>{
      const field=scope?'customMorningAttempts':'morningAttempts',key=scope??part;
      const attempts=this.#state[field];
      if(!Object.hasOwn(MORNING_PART_FEATURES,part)||attempts?.date!==date||attempts[key]?.count!==attempt)return;
      const lastCode=failureDetail('morning',{code}).code;
      if(!lastCode||attempts[key].lastCode===lastCode)return;
      try{await this.#persist({...this.#state,[field]:{...attempts,[key]:{count:attempt,lastCode}}});}
      catch{this.#storageFailed();}
    },false);
  }

  // Generation only: an unrelated settings save temporarily blocks sending,
  // but must not discard another unchanged morning part. The synchronous
  // per-part revision already invalidates closed/reopened or removed targets.
  hasMorningPreparationTarget(date,groupTargets,part) {
    if(!['weather','campus'].includes(part))return false;
    const feature=MORNING_PART_FEATURES[part];
    return [...this.#state.allowedGroups,...this.#state.grayGroups].some(g=>g.enabled!==false&&
      (g.features??defaultGroupFeatures(this.#state.allowedGroups.some(a=>a.id===g.id)?'white':'gray'))[feature]===true&&
      groupTargets.some(t=>t.groupKey===groupKeyFor(g.id)&&t.morningRevisions?.[feature]===(this.#morningRevisions.get(g.id)?.[feature]||0))&&
      !this.#state.deliveries.some(d=>d.key===morningDeliveryKey(date,part,groupKeyFor(g.id))));
  }

  async #notifyAllAllowed({text,image,idempotencyKey,groupsOnly=false,requiredFeature,groupTargets,deliveryDeadline}) {
    return this.#enqueue(async () => {
      const empty = code => result(false, code, { results: [], attempted: 0, sent: 0 });
      if(!validDeliveryDeadline(deliveryDeadline))return empty('INVALID_INPUT');
      if(deliveryDeadline!==undefined&&this.#time()>=deliveryDeadline)return empty('REQUEST_EXPIRED');
      if (!this.#ready) return empty('NOT_READY');
      if (!this.#state.ownerId) return empty('NOT_PAIRED');
      if (typeof text !== 'string' || (!text.trim() && image === undefined) || text.length > CORE_LIMITS.textLength || !validId(idempotencyKey)) return empty('INVALID_INPUT');
      // Validate before enumerating or sending any target, including after queue wait.
      if (image !== undefined && (!Buffer.isBuffer(image?.buffer) || image.buffer.length < 8 || image.buffer.length > 5 * 1024 * 1024 || !['image/png','image/jpeg'].includes(image.mimeType))) return empty('INVALID_INPUT');
      const operation = hash(`broadcast:${idempotencyKey}`);
      const targets = [...(groupsOnly?[]:this.#ownerTargets(`broadcast:${operation}:owner`)),
        ...this.#broadcastGroups(requiredFeature,groupTargets).map(group => ({ destination: this.#displayName(group), groupId: group.id,
          idempotencyKey: `broadcast:${operation}:${groupKeyFor(group.id)}` }))];
      // Snapshot existing records before new sends can evict settled history.
      for (const target of targets) {
        target.key = hash(`outgoing:${target.idempotencyKey}`);
        target.existing = this.#state.deliveries.find(entry => entry.key === target.key);
      }
      const duplicate = target => ({ destination: target.destination, ok: false, code: 'DUPLICATE', deliveryState: target.existing.state });
      if(!targets.length&&!groupsOnly)return empty('NOT_SUBSCRIBED');
      const needed = targets.filter(target => !target.existing).length;
      if (!needed) return result(false, 'DUPLICATE', { results: targets.map(duplicate), attempted: 0, sent: 0 });
      const blocked = code => result(false, code, { results: targets.map(target => target.existing ? duplicate(target) :
        { destination: target.destination, ok: false, code }), attempted: 0, sent: 0 });
      if (this.#state.paused || this.#pauseRequested) return blocked('PAUSED');
      const budgetCode = this.#budgetCode(this.#time(), { count: needed });
      if (budgetCode) return blocked(budgetCode);
      const results = []; let attempted = 0, sent = 0, stoppedCode = null, groupFailureCode = null, privateFailure = null;
      for (const target of targets) {
        if (target.existing) { results.push(duplicate(target)); continue; }
        if(deliveryDeadline!==undefined&&this.#time()>=deliveryDeadline){
          stoppedCode??='REQUEST_EXPIRED';
          results.push({destination:target.destination,ok:false,code:'REQUEST_EXPIRED'});continue;
        }
        if (stoppedCode || this.#state.paused || this.#pauseRequested) {
          const code = this.#state.paused || this.#pauseRequested ? 'PAUSED' : 'NOT_ATTEMPTED';
          stoppedCode ??= code;
          results.push({ destination: target.destination, ok: false, code }); continue;
        }
        const delivery = await this.#notify({ text, ...(image !== undefined ? {image} : {}), ...(requiredFeature?{requiredFeature}:{}), ...(deliveryDeadline!==undefined?{deliveryDeadline}:{}), idempotencyKey: target.idempotencyKey, ownerChannel:target.ownerChannel }, undefined, target.groupId, target.groupId !== undefined);
        if (this.#state.deliveries.some(entry => entry.key === target.key)) attempted++;
        if (delivery.code === 'SENT') sent++;
        results.push({ destination: target.destination, ok: delivery.ok, code: delivery.code,
          ...(delivery.deliveryState ? { deliveryState: delivery.deliveryState } : {}) });
        if(target.ownerChannel==='milky'&&this.sendingEnabled()&&isGroupDeliveryError(delivery.code)) privateFailure=delivery.code;
        else if(target.groupId && this.sendingEnabled() && isGroupDeliveryError(delivery.code)) groupFailureCode ??= delivery.code;
        else if (!delivery.ok && delivery.code !== 'DUPLICATE') stoppedCode = delivery.code;
      }
      const failure=stoppedCode??groupFailureCode??privateFailure;
      return result(failure===null, failure??'SENT', { results, attempted, sent,
        ...(groupFailureCode && !stoppedCode ? {groupFailure:true} : {}) });
    });
  }

  async #notify(input, replyTarget, groupId, proactiveGroup = false) {
    if(input?.weatherAlertPermit!==undefined&&!this.canDeliver({groupId,weatherAlertPermit:input.weatherAlertPermit}))return result(false,'ALERT_CANCELLED');
    if(!validDeliveryDeadline(input?.deliveryDeadline))return result(false,'INVALID_INPUT');
    if(input?.deliveryDeadline!==undefined&&this.#time()>=input.deliveryDeadline)return result(false,'REQUEST_EXPIRED');
    const ticket = this.#officialRequest.getStore();
    const stop = ticket && this.#commandStop(ticket);
    if (stop) return result(false, stop);
    if (!this.#ready) return result(false, 'NOT_READY');
    if (!this.#state.ownerId) return result(false, 'NOT_PAIRED');
    if (groupId !== undefined) {
      if (!validGroupId(groupId) || this.groupAccess(groupId)===null) return result(false, 'GROUP_DENIED');
      if(!input?.weatherAlertPermit&&!this.#groupCanDeliver(groupId,input?.requiredAccess||((input?.image||input?.video)?'white':'chat'),input?.requiredFeature,proactiveGroup))return result(false,'GROUP_ACCESS_DENIED');
      if (!proactiveGroup && (replyTarget?.scope !== 'group' || replyTarget.targetId !== groupId || !validId(replyTarget.msgId))) return result(false, 'GROUP_REPLY_TARGET_INVALID');
    }
    const { text, idempotencyKey, image, video } = input ?? {};
    if (typeof text !== 'string' || (text.trim().length === 0 && image === undefined && video === undefined) || text.length > CORE_LIMITS.textLength || !validId(idempotencyKey)) {
      return result(false, 'INVALID_INPUT');
    }
    if(video!==undefined&&(!validVideo(video)||image!==undefined||input?.richMedia))return result(false,'INVALID_INPUT');
    if (image !== undefined && (!Buffer.isBuffer(image?.buffer) || image.buffer.length < 8 || image.buffer.length > 5 * 1024 * 1024 || !['image/png','image/jpeg'].includes(image.mimeType))) return result(false, 'INVALID_INPUT');
    if (input?.richMedia!==undefined && (typeof input.richMedia!=='boolean'||(input.richMedia&&(!image||!text.trim())))) return result(false, 'INVALID_INPUT');
    const key = hash(`outgoing:${idempotencyKey}`);
    const existing = this.#state.deliveries.find((entry) => entry.key === key);
    if (existing) return result(false, 'DUPLICATE', { deliveryState: existing.state });
    if (this.#state.paused || this.#pauseRequested) return result(false, 'PAUSED');
    const now = this.#time();
    const day = hkDay(now);
    const target = groupId ?? this.#state.ownerId;
    const budgetCode = this.#budgetCode(now, { reply: replyTarget !== undefined && replyTarget !== null, target });
    if (budgetCode) return result(false, budgetCode);
    const next = structuredClone(this.#state);
    // Keep uncertain attempts until explicitly dealt with; do not evict them
    // just because more work arrives. Settled history has a fixed bounded capacity.
    if (next.deliveries.length >= CORE_LIMITS.historySize) {
      const index = next.deliveries.findIndex((entry) => entry.state === 'sent' || entry.state === 'rejected');
      if (index < 0) return result(false, 'HISTORY_FULL');
      next.deliveries.splice(index, 1);
    }
    next.attempts = next.attempts.filter((entry) => entry.at >= now - 48 * 60 * 60_000);
    next.attempts.push({ at: now, day });
    next.deliveries.push({ key, state: 'inFlight', at: now, code: 'SENDING',
      ...(groupId ? groupReceiptFields({groupKey:groupKeyFor(groupId),feature:input.requiredFeature}) : {}) });
    if(input.scheduledTask)next.scheduledTasks=reserveOccurrence(next.scheduledTasks,input.scheduledTask,now);
    next.lastDeliveryCode = 'SENDING';
    // Persist the budget and key BEFORE any network call. A crash here favors
    // suppressing an uncertain notification over sending it twice.
    try { await this.#persist(next); } catch { return this.#storageFailed(); }
    const submission = this.#submitDelivery({input, replyTarget, groupId, proactiveGroup, text, image, video});
    const record = error => this.#recordDelivery({error, input, replyTarget, groupId, proactiveGroup, text, image, video, key, target, ticket});
    // Reserve the key and budget under the state lock. Waiting for an ordinary
    // group's remote receipt must not occupy the command queue for every group.
    if (ticket?.channel === 'milky' && groupId && replyTarget && !input.progress && !proactiveGroup) {
      return {pendingDelivery: submission.then(error => this.#enqueue(() => record(error), false))};
    }
    return record(await submission);
  }

  async #submitDelivery({input, replyTarget, groupId, proactiveGroup, text, image, video}) {
    try {
      const channel=replyTarget?this.#officialRequest.getStore()?.channel:input.ownerChannel;
      const ordinary=groupId===undefined&&channel==='milky';
      if(ordinary&&!this.ordinaryOwner())return {code:'QQ_SEND_CANCELLED',messageAttempted:false};
      const response = await this.#send({ ownerId: this.#state.ownerId, ...(ordinary?{ownerChannel:'milky'}:{}), text, ...(input?.scheduledTask&&input.mention?{mention:input.mention}:{}), ...(input?.weatherAlertPermit?{weatherAlertPermit:input.weatherAlertPermit}:{}), ...(input?.deliveryDeadline!==undefined?{deliveryDeadline:input.deliveryDeadline}:{}), ...(input?.richMedia===true?{richMedia:true}:{}), ...(groupId !== undefined ? { groupId,requiredAccess:proactiveGroup?'white':input?.requiredAccess||(image||video?'white':'chat'),...(input?.requiredFeature?{requiredFeature:input.requiredFeature}:{}) } : {}), ...(proactiveGroup ? { proactiveGroup: true } : {}), ...(replyTarget ? { replyTarget } : {}), ...(image ? { image } : {}),...(video?{video}:{}) });
      if (response?.ok === false) throw response;
      return null;
    } catch (error) { return error || new Error('QQ_SEND_FAILED'); }
  }

  async #recordDelivery({error, input, replyTarget, groupId, proactiveGroup, text, image, video, key, target, ticket}) {
    const failure = error && classifyError(error);
    const rejectedBizCode = error?.bizCode;
    const groupDiagnostics = error && groupId && groupReceiptFields({groupKey:groupKeyFor(groupId),failureCode:failure.code,
      phase:error.phase, bizCode:error.bizCode, httpStatus:error.httpStatus});
    const finished = structuredClone(this.#state);
    const record = finished.deliveries.find((entry) => entry.key === key);
    if (groupDiagnostics) Object.assign(record, groupDiagnostics);
    record.state = failure ? (failure.uncertain ? 'uncertain' : 'rejected') : 'sent';
    record.code = failure?.persistedCode ?? failure?.code ?? 'SENT';
    finished.lastDeliveryCode = record.code;
    if (failure?.pause) {
      this.#pauseEpoch++;
      this.#wakeWaitingCommands();
      this.#clearGroupPairing();
      this.#groupContexts.clear();
      finished.paused = true;
      finished.pauseReason = failure.code;
    }
    try { await this.#persist(finished); } catch {
      const pending = this.#state.deliveries.find((entry) => entry.key === key);
      pending.state = 'uncertain';
      pending.code = 'DELIVERY_UNCERTAIN';
      this.#state.lastDeliveryCode = 'STORAGE_ERROR';
      return this.#storageFailed();
    }
    if(failure?.code==='RATE_LIMITED'&&!failure.pause){
      const now=this.#time();
      for(const [id,until] of this.#qqRateLimitUntil)if(until<=now)this.#qqRateLimitUntil.delete(id);
      this.#qqRateLimitUntil.set(target,now+60_000);
    }
    if(failure?.code==='QQ_TARGET_PERMISSION_DENIED'&&groupId!==undefined){
      const group=[...finished.allowedGroups,...finished.grayGroups].find(entry=>entry.id===groupId);
      const groupHint=hint(groupId);
      const detail={code:failure.code,groupHint,bizCode:rejectedBizCode};
      recordTiming('qq_group_permission',0,{status:'error',error:detail});
      console.warn('[qq_group_permission] '+JSON.stringify({...detail,groupName:this.#displayName(group),reason:'请检查该群的 QQ 发送权限及机器人成员状态'}));
    }
    if (!failure && groupId !== undefined && replyTarget && !proactiveGroup && !input?.progress && !input?.feedback &&
        (!ticket || !this.#commandStop(ticket))) this.#rememberGroup(groupId, {
      key: `context:bot:${key}`, speaker: 'fish', role: 'assistant', text: video ? '[已发送动态天气视频]' : image ? '[已发送查询图片]' : input?.sensitive ? '[已查询账户余额]' : text,
    });
    if(failure?.timeoutText&&replyTarget&&(image||video)){
      // One separate text notice only when no original message was submitted.
      // Never resend an image or send again after uncertain submission.
      const notice=await this.#notify({text:failure.timeoutText,idempotencyKey:'timeout-notice:'+key,requiredAccess:input?.requiredAccess,requiredFeature:input?.requiredFeature},replyTarget,groupId,proactiveGroup);
      return result(false,failure.code,{deliveryState:record.state,timeoutNoticeSent:notice.ok===true});
    }
    return failure ? result(false, failure.code, { deliveryState: record.state }) : result(true, 'SENT');
  }
}
