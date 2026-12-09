import {randomBytes} from 'node:crypto';

import {selectReminderMention,validReminderMention} from './reminder-mention.mjs';

const MAX_PER_PERSON=16;
const MAX_TASKS=512;
const idPattern=/^[a-f0-9]{10}$/;
const keyPattern=/^[a-f0-9]{64}$/;
const periods={once:0,daily:86400000,weekly:604800000};

function validFields(row) {
  return row && ['message','reminder'].includes(row.kind) && Object.hasOwn(periods,row.frequency) &&
    Number.isSafeInteger(row.due) && row.due>0 && row.due<253370764800000 &&
    typeof row.body==='string' && row.body.trim().length>0 && [...row.body].length<=240 &&
    !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|<[@#][^>]*>/u.test(row.body);
}

export function restoreScheduledTasks(rows) {
  if(!Array.isArray(rows)||rows.length>MAX_TASKS||new Set(rows.map(r=>r?.id)).size!==rows.length||
    rows.some(r=>!validFields(r)||typeof r.id!=='string'||!idPattern.test(r.id)||
      (r.mention!==undefined&&(r.kind!=='reminder'||!validReminderMention(r.mention)))||typeof r.actor!=='string'||!keyPattern.test(r.actor)||typeof r.scopeKey!=='string'||!keyPattern.test(r.scopeKey)))throw Error('STATE_INVALID');
  return structuredClone(rows);
}

export function visibleScheduledTasks(rows,actor,scopeKey) {
  return rows.filter(row=>row.actor===actor&&row.scopeKey===scopeKey)
    .map(({id,kind,frequency,body,due})=>({id,kind,frequency,body,due}));
}

// Called inside the inbound message's serialized state operation.
export function changeScheduledTasks(rows,actor,scopeKey,plan,now,event) {
  if(!plan||typeof plan!=='object')throw Error('INVALID_SCHEDULE');
  const {action,id,row}=plan;
  if(action===undefined){
    if(typeof plan.text!=='string'||!plan.text.trim()||plan.text.length>1500)throw Error('INVALID_SCHEDULE');
    return {text:plan.text};
  }
  if(!['create','edit','delete'].includes(action))throw Error('INVALID_SCHEDULE');
  const owned=visibleScheduledTasks(rows,actor,scopeKey);
  if(action!=='create'&&!owned.some(task=>task.id===id))return {text:'这条任务已不存在，可以重新查看。'};
  if(action==='delete')return {rows:rows.filter(task=>task.id!==id),text:'已删除定时任务 '+id+'。'};
  if(!validFields(row))throw Error('INVALID_SCHEDULE');
  if(row.due<=now)return {text:'这个时间已经过去，请重新指定未来时间。'};
  if(action==='create'&&(owned.length>=MAX_PER_PERSON||rows.length>=MAX_TASKS))
    return {text:'待发送的任务数量已满，请先删除不再需要的任务。'};
  let taskId=id;
  if(action==='create'){
    do {taskId=randomBytes(5).toString('hex');} while(rows.some(task=>task.id===taskId));
  }
  const {kind,body,due,frequency}=row;
  if (/<\/?qqbot-|<[@#]/iu.test(body)) return {text:'请用普通文字填写提醒正文，收件人请在群成员列表中选择。'};
  let mention = action === 'edit' ? rows.find(task=>task.id===id)?.mention : undefined;
  if (kind === 'reminder' && event) {
    let audience = plan.audience;
    if (audience === undefined && action === 'create') {
      const target = /提醒\s*(?:一下\s*)?(〔所选群成员〕|[@＠<]|我)/u.exec(event.text)?.[1];
      if (target) audience = target === '我' ? 'self' : 'mentioned';
    }
    if (audience !== undefined) {
      if (!['self','mentioned','group'].includes(audience)) throw Error('INVALID_SCHEDULE');
      mention = selectReminderMention(audience,event);
      if (mention === null) return {text:'请在群成员列表中实际 @ 一位要提醒的人，或说“提醒我”。'};
    }
  } else if (kind === 'message') mention = undefined;
  else if (plan.audience === 'mentioned') return {text:'请在原群中 @ 要提醒的成员。'};
  const task={id:taskId,actor,scopeKey,kind,body,due,frequency,...(mention?{mention}:{})};
  const time=new Date(due+8*3600000).toISOString().slice(0,19).replace('T',' ');
  const cadence={once:'单次',daily:'每天',weekly:'每周'}[frequency];
  const label=kind==='message'?'消息':'提醒';
  return {rows:action==='create'?[...rows,task]:rows.map(old=>old.id===id?task:old),
    text:(action==='create'?'已新增':'已修改')+cadence+label+' '+taskId+'\n北京时间 '+time+'\n'+body};
}

// Advance the queue in the same durable write that reserves the delivery key.
export function reserveOccurrence(rows,id,now) {
  const task=rows.find(row=>row.id===id);
  const step=periods[task.frequency];
  if(!step)return rows.filter(row=>row.id!==id);
  const due=task.due+(Math.floor((now-task.due)/step)+1)*step;
  return rows.map(row=>row.id===id?{...row,due}:row);
}
