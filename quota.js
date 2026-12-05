import {cleanPrefix} from './prefix.js';
// Quota snapshots are admission/account counters, NOT per-request billing.
const num=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const countKeys=['limit','used','reserved','remaining','requested'];
const ident=(v,fallback='unknown')=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(v)&&!v.includes('://')?v:fallback;
const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v)&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
const usageKeys=['input','cached','write','output','reasoning','reportedTotal','toolInput'];
export function readQuota(root){
 const queue=[[root,0]],seen=new Set();let visits=0;
 while(queue.length&&visits++<48){
  let [o,depth]=queue.shift();if(depth>5||!o)continue;
  if(typeof o==='string'){
   if(o.length>262144||!o.includes('proxy_quota_exceeded'))continue;
   // ST can wrap a JSON error as a string, optionally prefixed with a status.
   const a=o.indexOf('{'),b=o.lastIndexOf('}');if(a<0||b<a)continue;
   try{queue.push([JSON.parse(o.slice(a,b+1)),depth+1]);}catch{}continue;
  }
  if(typeof o!=='object'||Array.isArray(o)||seen.has(o))continue;seen.add(o);
  if(o.type==='proxy_quota_exceeded'&&o.info&&typeof o.info==='object'){
   const i=o.info,q={family:ident(i.family),resetsAt:date(i.resetsAt),retryAfter:num(o.retry_after)};
   for(const k of countKeys)q[k]=num(i[k]);
   if(q.requested!==null||q.used!==null||q.remaining!==null)return q;
  }
  // Only recognized error envelope fields; never traverse choices/content.
  for(const k of ['error','response','data','details','message','body','errorData','error_data'])if(o[k]!=null)queue.push([o[k],depth+1]);
 }
 return null;
}
export function budgetComparison(q,prompt,maxOutput){
 const p=num(prompt),m=num(maxOutput),r=num(q?.requested);
 if(p===null||m===null||r===null||p+m===0||!Number.isSafeInteger(p+m))return null;
 return {estimatedBudget:p+m,requested:r,difference:r-p-m,ratio:r/(p+m)};
}
export function snapshotDelta(a,b){
 const x=a?.quota,y=b?.quota;
 if(!x||!y||!a.scope||a.scope!==b.scope||x.family==='unknown'||x.family!==y.family||
 !x.resetsAt||x.resetsAt!==y.resetsAt||x.limit===null||x.limit!==y.limit||
 x.used===null||y.used===null||y.used<x.used||x.reserved!==0||y.reserved!==0||
 !Number.isSafeInteger(a.end)||!Number.isSafeInteger(b.end)||b.end<=a.end||
 a.end>=Date.parse(x.resetsAt)||b.end>=Date.parse(y.resetsAt))return null;
 return {usedDelta:y.used-x.used,from:a.end,to:b.end};
}
export function previousSnapshot(records,current){
 if(!current?.quota)return null;
 // Never skip an intervening incompatible snapshot from the same scope.
 return records.filter(r=>r.id!==current.id&&r.quota&&r.scope===current.scope&&r.end<current.end).sort((a,b)=>b.end-a.end)[0]??null;
}
export function intervalComparison(records,a,b){
 const delta=snapshotDelta(a,b);if(!delta||!a.page||a.page!==b.page||a.end>b.time)return null;
 // Only records from the same uninterrupted page; other tabs/accounts and proxy retries remain invisible.
 const between=records.filter(r=>r.id!==a.id&&r.id!==b.id&&r.page===b.page&&r.time<b.end&&(r.end===null||r.end>a.end));
 if(!between.length||between.some(r=>r.scope!==b.scope||r.time<a.end||r.end===null||r.end>b.time||r.state!=='done'||r.quota||num(r.audit?.reportedTotal)===null))return null;
 const total=between.reduce((s,r)=>s+r.audit.reportedTotal,0);
 if(!Number.isSafeInteger(total)||total<=0)return null;
 return {...delta,apiTotal:total,ratio:delta.usedDelta/total,models:[...new Set(between.map(r=>r.model))],requests:between.length};
}
function cleanQuota(q){
 if(!q||typeof q!=='object')return null;
 return readQuota({error:{type:'proxy_quota_exceeded',info:q,retry_after:q.retryAfter}});
}
export function cleanRecord(r){
 if(!r||typeof r!=='object'||typeof r.id!=='string'||!/^[a-zA-Z0-9-]{1,100}$/.test(r.id)||num(r.time)===null)return null;
 const state=typeof r.state==='string'&&/^(?:done|PENDING|UNKNOWN|INCOMPLETE|ERROR|FAILED \/ ABORTED|HTTP \d{3})$/.test(r.state)?r.state:'UNKNOWN';
 const audit=r.audit&&['google','compatible','compatible-separate-cache'].includes(r.audit.schema)?{schema:r.audit.schema,...Object.fromEntries(usageKeys.map(k=>[k,num(r.audit[k])]))}:null;
 return {id:r.id,page:ident(r.page,''),scope:typeof r.scope==='string'&&/^\d+:\d+:\d+$/.test(r.scope)?r.scope:'',time:r.time,end:num(r.end),model:ident(r.model),route:ident(r.route),state,stream:r.stream===true,messageCount:num(r.messageCount),payloadChars:num(r.payloadChars),maxOutput:num(r.maxOutput),promptEstimate:num(r.promptEstimate),audit,quota:cleanQuota(r.quota),prefixDiagnostic:cleanPrefix(r.prefixDiagnostic)};
}
export function mergeRecords(a,b,limit=200){
 const m=new Map();for(const r of [...(Array.isArray(a)?a:[]),...(Array.isArray(b)?b:[])]){
  const v=cleanRecord(r);if(v)m.set(v.id,v);
 }
 return [...m.values()].sort((x,y)=>y.time-x.time||y.id.localeCompare(x.id)).slice(0,limit);
}
export function modelSummary(records){
 const m=new Map();for(const r of records){
  const k=r.model,s=m.get(k)??{model:k,requests:0,quotaErrors:0,knownTotals:0,apiTotal:0};
  s.requests++;if(r.quota)s.quotaErrors++;
  if(r.state==='done'&&num(r.audit?.reportedTotal)!==null){s.knownTotals++;s.apiTotal+=r.audit.reportedTotal;}
  m.set(k,s);
 }return [...m.values()].sort((a,b)=>b.requests-a.requests);
}
export function exportRecords(records){
 return {version:1,scope:'bounded local history; not a billing statement',records:mergeRecords([],records).map(({scope,page,id,...r})=>r)};
}
