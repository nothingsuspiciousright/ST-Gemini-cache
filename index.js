import {prefixSnapshot,diagnosePrefix} from './prefix.js';
import {isGemini,usageOf,mergeUsage,statusOf,snapshot,sharedPrefix,addExplicitMarker,createSSEParser,fingerprint} from './core.js';
import {readAudit,mergeAudit,auditFacts,newLedger,startLedger,settleLedger,compareDebit} from './audit.js';
import {readQuota,budgetComparison,snapshotDelta,previousSnapshot,intervalComparison,cleanRecord,mergeRecords,modelSummary,exportRecords} from './quota.js';
const KEY='sola-gemini-cache-v1';
const defaults={enabled:true,explicit:false,custom:false};
let cfg={...defaults};try{cfg={...cfg,...JSON.parse(localStorage.getItem(KEY)||'{}')};}catch{}
const previous=new Map(), records=[];let seq=0, active=null, panel=null, ledger=newLedger(), debit=null;
const HISTORY='sola-gemini-cache-history-v3';
let page=globalThis.crypto?.randomUUID?.()??(Date.now()+'-'+Math.random().toString(36).slice(2));
let archive=[],storageOK=true;
function readHistory(){try{const v=JSON.parse(localStorage.getItem(HISTORY)||'[]');return mergeRecords([],v);}catch{storageOK=false;return [];}}
archive=readHistory();
function persist(r){
 if(r.historyDisabled)return;
 const v=cleanRecord({...r,id:r.archiveId,page:r.archivePage,scope:r.quotaScope,end:r.end??null});
 if(!v)return;
 archive=mergeRecords(mergeRecords(archive,readHistory()),[v]);
 try{localStorage.setItem(HISTORY,JSON.stringify(archive));storageOK=true;}catch{storageOK=false;}
}
window.addEventListener('storage',e=>{if(e.key===HISTORY){archive=readHistory();display();}});
function clearArchive(){
 for(const r of records)r.historyDisabled=true;
 archive=[];try{localStorage.removeItem(HISTORY);storageOK=true;}catch{storageOK=false;}display();
}
const fmt=n=>n==null?'—':n.toLocaleString('ru-RU');
const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(cfg));}catch{}};
function chatKey(){try{const c=window.SillyTavern?.getContext?.();return JSON.stringify([c?.groupId??null,c?.characterId??null,c?.getCurrentChatId?.()??c?.chatId??'unknown']);}catch{return 'unknown';}}
function scope(b){return JSON.stringify([chatKey(),b.chat_completion_source,b.model,b.secret_id??'',fingerprint(String(b.reverse_proxy??b.custom_url??''))]);}
function quotaText(r){
 if(!r?.quota)return 'Нет структурированных данных квоты. UNKNOWN не означает нулевой расход.';
 const q=r.quota,prev=previousSnapshot(archive,r),delta=snapshotDelta(prev,r),cmp=intervalComparison(archive,prev,r),budget=budgetComparison(q,r.promptEstimate,r.maxOutput);
 const lines=['Модель: '+r.model+' · '+q.family,'Запрошено квоты (НЕ списание): '+fmt(q.requested),'Использовано всего: '+fmt(q.used),'Резерв сейчас: '+fmt(q.reserved),'Остаток: '+fmt(q.remaining),'Лимит: '+fmt(q.limit),'Сброс: '+(q.resetsAt?new Date(q.resetsAt).toLocaleString():'—'),'Retry after: '+fmt(q.retryAfter)+' сек.','Лимит ответа в запросе: '+fmt(r.maxOutput)];
 if(budget)lines.push('Контекст (ручная оценка) + лимит выхода: '+fmt(budget.estimatedBudget),'Требование / оценочный бюджет: ×'+budget.ratio.toFixed(2)+' · разница '+fmt(budget.difference));
 if(delta)lines.push('Изменение used между снимками: '+fmt(delta.usedDelta)+' (вся квота, не один запрос)');
 else if(prev)lines.push('Снимки несопоставимы: период, лимит, резерв или счётчик изменились.');
 if(cmp)lines.push('За интервал: '+cmp.requests+' видимых успешных запросов · API '+fmt(cmp.apiTotal),'Δ used / API: ×'+cmp.ratio.toFixed(2)+' · '+cmp.models.join(', ')+' (не доказательство тарифа; другие клиенты невидимы)');
 return lines.join('\n');
}
function latestQuota(){return archive.filter(r=>r.quota).sort((a,b)=>b.end-a.end)[0]??null;}
function displayArchive(){
 const q=latestQuota(),estimate=panel.querySelector('.sgc-estimate');
 panel.querySelector('.sgc-quota').textContent=quotaText(q);
 estimate.disabled=!q;
 if(document.activeElement!==estimate){estimate.value=q?.promptEstimate??'';estimate.dataset.id=q?.id??'';}
 panel.querySelector('.sgc-storage').textContent=(storageOK?'Локальный архив':'Хранилище недоступно: только память')+' · '+archive.length+'/200 записей. Сессия выше начинается заново при обновлении.';
 panel.querySelector('.sgc-models').textContent=modelSummary(archive).map(x=>x.model+' · '+x.requests+' запросов · '+x.quotaErrors+' отказов квоты · API '+(x.knownTotals?fmt(x.apiTotal):'—')+' ('+x.knownTotals+'/'+x.requests+')').join('\n')||'Нет данных';
 const history=panel.querySelector('.sgc-archive');
 const open=new Set([...history.querySelectorAll('details[open]')].map(e=>e.dataset.id));
 history.replaceChildren(...archive.slice(0,30).map(x=>{const d=document.createElement('details'),s=document.createElement('summary'),b=document.createElement('div');d.dataset.id=x.id;d.open=open.has(x.id);s.textContent=new Date(x.time).toLocaleString()+' · '+x.model+' · '+x.state+(x.quota?' · quota '+fmt(x.quota.requested):'');b.className='sgc-detail';b.textContent=(x.quota?quotaText(x)+'\n':'')+'API total: '+fmt(x.audit?.reportedTotal)+' · вход '+fmt(x.audit?.input)+' · выход '+fmt(x.audit?.output)+' · reasoning '+fmt(x.audit?.reasoning)+'\nJSON: '+fmt(x.payloadChars)+' символов · сообщений '+fmt(x.messageCount)+'\n'+prefixText(x.prefixDiagnostic);d.append(s,b);return d;}));
}
function prefixText(p){
 if(!p||p.reason==='baseline')return 'Prefix Guardian · первый запрос в этой вкладке/модели/чате. Следующий обычный запрос даст сравнение.';
 const labels={system:'системный блок (точный источник неизвестен)',developer:'developer',user:'пользователь',assistant:'ответ модели',tool:'инструмент',other:'неизвестный блок',anima:'Anima',panorama:'Panorama',archive:'архив Хроники',recap:'рекап',prose:'полная проза', 'dynamic-recall':'Dynamic Recall','world-info':'World Info (маркер)','summary':'Summary (маркер)',persona:'Persona (маркер)'};
 const reasons={identical:'идентичный список сообщений',appended:'добавлен хвост',truncated:'история укорочена с конца',inserted:'вероятная вставка сообщения',removed:'вероятное удаление сообщения',role:'изменилась роль',metadata:'изменились поля сообщения',content:'изменился текст',complex:'изменился сложный/мультимодальный блок'};
 const lines=['Причина: '+(reasons[p.reason]||'не установлена'), 'Общий текстовый префикс: ≥ '+fmt(p.textChars)+' / '+fmt(p.totalTextChars)+' символов (не токены)'];
 if(p.index!==null)lines.push('Первое расхождение: сообщение №'+p.index+' · '+(labels[p.block]||labels[p.previousBlock]||'неизвестно'));
 if(p.previousBlock&&p.block&&p.previousBlock!==p.block)lines.push('Тип: '+labels[p.previousBlock]+' → '+labels[p.block]);
 if(p.oldLength!==null&&p.newLength!==null)lines.push('Размер блока: '+fmt(p.oldLength)+' → '+fmt(p.newLength)+' символов');
 if(p.reason==='content')lines.push('Совпадение внутри блока: ≥ '+fmt(p.partialChars)+' символов (шаг 16)'+(p.limited?' · достигнут предел анализа':''));
 lines.push('До серверной конвертации; не подтверждает cache hit. Сравнение с предыдущей попыткой того же чата/модели/маршрута.');
 return lines.join('\n');
}
function auditText(r){
 const a=r.audit,f=auditFacts(a),lines=[
 'Запрос #'+r.id+' · '+r.route+' · '+(r.stream?'stream':'JSON')+' · '+fmt(r.elapsed??Math.max(0,Date.now()-r.time))+' мс',
 'Отправлено в ST: '+fmt(r.messageCount)+' сообщ. / '+fmt(r.payloadChars)+' символов JSON (НЕ токены)',
 'Лимит выхода: '+fmt(r.maxOutput)+' (параметр запроса, не расход)',
 'Вход API: '+fmt(a?.input)+(f.separate?' (без гарантии включения кеша)':''),
 'Некешированный вход: '+fmt(f.uncached),
 'Выход API: '+fmt(a?.output)+(a?.schema==='google'?' (candidates)':a?.schema?' (может включать reasoning)':''),
 'Reasoning: '+fmt(a?.reasoning),
 'Выход с reasoning: '+fmt(f.outputWithReasoning),
 'Tool input: '+fmt(a?.toolInput),
 'Всего по API: '+fmt(a?.reportedTotal),
 'Формат usage: '+(a?.schema??'не получен'),prefixText(r.prefixDiagnostic)
 ];if(f.invalidCache)lines.push('Внимание: кеш > вход; несовместимые данные.');
 return lines.join('\n');
}
function summaryText(){
 const l=ledger, t=l.known,show=k=>t[k].count?fmt(t[k].sum)+' ('+t[k].count+'/'+l.requests+')':'— (0/'+l.requests+')';
 const lines=['Запросы из этой вкладки: '+l.requests+' · в работе '+l.pending+' · завершены '+l.success+' · ошибки '+l.errors+' · неполные '+l.incomplete,
 'Вход (известная часть): '+show('input'),'Кеш: '+show('cached'),'Выход API: '+show('output'),'Reasoning: '+show('reasoning'),'Всего API: '+show('reportedTotal')];
 const cmp=compareDebit(l,debit);
 if(debit!==null)lines.push('Списано вручную: '+fmt(debit),cmp?'Разница: '+fmt(cmp.difference)+' · x'+cmp.ratio.toFixed(2)+' (только если единицы сопоставимы)':'Сравнение недоступно: неполные итоги, ошибки или запросы в работе.');
 return lines.join('\n');
}
function display(){if(!panel)return;const r=active;const el=panel.querySelector('.sgc-result');const history=panel.querySelector('.sgc-history:not(.sgc-archive)');
 if(!r)el.textContent=cfg.enabled?'Ожидание Gemini-запроса':'Выключено';else{
 const u=r.usage;const status=r.state==='done'?statusOf(u):r.state;const pct=u?.total>0&&u.cached!=null&&u.cached<=u.total?` (${(100*u.cached/u.total).toFixed(1)}%)`:'';
 el.textContent=`${status} · ${r.model}\nКеш: ${fmt(u?.cached)} / ${fmt(u?.total)}${pct} · запись: ${fmt(u?.write)}\nПрефикс: ${fmt(r.prefix.count)} сообщений / ~${fmt(r.prefix.chars)} символов (до сервера)\nРежим: ${r.mode}${u?.source?' · '+u.source:''}`;
 }
 panel.querySelector('.sgc-prefix').textContent=r?prefixText(r.prefixDiagnostic):'Ожидание обычного запроса';panel.querySelector('.sgc-audit').textContent=r?auditText(r):'Нет данных';
 panel.querySelector('.sgc-summary').textContent=summaryText();displayArchive();
 history.replaceChildren(...records.slice(0,30).map(x=>{const d=document.createElement('div');const title=document.createElement('summary');title.textContent='#'+x.id+' · '+new Date(x.time).toLocaleTimeString()+' · '+x.model+' · '+(x.state==='done'?statusOf(x.usage):x.state)+' · '+fmt(x.audit?.reportedTotal);const details=document.createElement('details'),body=document.createElement('div');body.className='sgc-detail';body.textContent=auditText(x);details.append(title,body);d.append(details);return d;}));
}
function finish(r,state){if(r.state!=='PENDING')return;r.state=state;r.end=Date.now();r.elapsed=Math.max(0,r.end-r.time);settleLedger(r.ledger,r.audit,state);persist(r);display();}
function observe(obj,r){const q=readQuota(obj);if(q){r.quota=q;r.error=true;}if(obj?.error)r.error=true;r.audit=mergeAudit(r.audit,readAudit(obj));r.usage=mergeUsage(r.usage,usageOf(obj));}
async function watch(response,r,stream){
 if(!response.ok){
  try{
   const reader=response.body?.getReader();
   if(reader){const decoder=new TextDecoder();let raw='',size=0;try{while(true){const {done,value}=await reader.read();if(done){raw+=decoder.decode();break;}size+=value.byteLength;if(size>262144){raw='';void reader.cancel().catch(()=>{});break;}raw+=decoder.decode(value,{stream:true});}}finally{reader.releaseLock();}
    if(raw){try{observe(JSON.parse(raw),r);}catch{const parser=createSSEParser(o=>observe(o,r));parser.push(raw);parser.finish();const q=readQuota(raw);if(q){r.quota=q;r.error=true;}}}
   }
  }catch{}
  finish(r,'HTTP '+response.status);return;
 }
 try{
  const type=response.headers.get('content-type')||'';
  if(!stream||type.includes('application/json')){const raw=await response.text();try{observe(JSON.parse(raw),r);}catch{const q=readQuota(raw);if(!q)throw Error('Unrecognized response');r.quota=q;r.error=true;}finish(r,r.error?'ERROR':'done');return;}
  if(!response.body){finish(r,'UNKNOWN');return;}
  const reader=response.body.getReader(),decoder=new TextDecoder();let events=0,raw='',capture=true;const parser=createSSEParser(o=>{events++;capture=false;raw='';observe(o,r);});
  const chunk=t=>{if(capture){if(raw.length+t.length<=262144)raw+=t;else{capture=false;raw='';}}parser.push(t);};
  try{while(true){const {done,value}=await reader.read();if(done)break;chunk(decoder.decode(value,{stream:true}));}chunk(decoder.decode());parser.finish();if(!events&&raw){const q=readQuota(raw);if(q){r.quota=q;r.error=true;}}finish(r,r.error?'ERROR':'done');}finally{reader.releaseLock();}
 }catch{finish(r,'INCOMPLETE');}
}
// Intercept only the final ST generation fetch, after event-based prompt builders.
// No extra provider request, no retry, no model/key change, no prompt storage.
if(!window.__solaGeminiCacheInstalled){
 window.__solaGeminiCacheInstalled=true;
 const native=window.fetch;
 window.fetch=async function(input,init){
  let r=null,options=init,b;
  try{
   const url=new URL(typeof input==='string'||input instanceof URL?input:input.url,location.href);
   if(cfg.enabled&&url.origin===location.origin&&url.pathname==='/api/backends/chat-completions/generate'&&typeof init?.body==='string'&&String(init.method??'GET').toUpperCase()==='POST'){
    b=JSON.parse(init.body);
    if(Array.isArray(b.messages)){
     const k=scope(b),before=previous.get(k),now=snapshot(b.messages);const prefix=sharedPrefix(before,now);now.diagnostic=prefixSnapshot(b.messages,now);const prefixDiagnostic=diagnosePrefix(before?.diagnostic,now.diagnostic,prefix);
     const mode=isGemini(b.model)?addExplicitMarker(b,now,before,{enabled:cfg.explicit,custom:cfg.custom}):'audit only / other model';
     previous.delete(k);previous.set(k,now);while(previous.size>4)previous.delete(previous.keys().next().value);
     if(mode==='marker added locally')options={...init,body:JSON.stringify(b)};
     r={id:++seq,archiveId:page+'-'+seq,archivePage:page,quotaScope:fingerprint(JSON.stringify([b.chat_completion_source,b.secret_id??'',b.reverse_proxy??b.custom_url??''])),quota:null,model:String(b.model),time:Date.now(),state:'PENDING',usage:null,audit:null,prefix,prefixDiagnostic,mode,ledger,route:String(b.chat_completion_source??'unknown'),stream:Boolean(b.stream),messageCount:b.messages.length,payloadChars:options.body.length,maxOutput:Number.isSafeInteger(b.max_tokens)&&b.max_tokens>=0?b.max_tokens:Number.isSafeInteger(b.max_completion_tokens)&&b.max_completion_tokens>=0?b.max_completion_tokens:null};startLedger(ledger);active=r;records.unshift(r);records.splice(100);persist(r);display();
    }
   }
  }catch{options=init;}
  let response;try{response=await native.call(this,input,options);}catch(e){if(r)finish(r,'FAILED / ABORTED');throw e;}
  if(r){try{void watch(response.clone(),r,Boolean(b.stream));}catch{finish(r,'UNKNOWN');}}
  return response;
 };
}
function mount(){if(document.getElementById('sola-gemini-cache'))return;const host=document.querySelector('#extensions_settings2, #extensions_settings');if(!host)return;
 panel=document.createElement('div');panel.id='sola-gemini-cache';panel.className='inline-drawer';panel.innerHTML=`<div class="inline-drawer-toggle inline-drawer-header"><b>Sola Gemini Cache</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div><div class="inline-drawer-content"><label class="checkbox_label"><input type="checkbox" data-cfg="enabled"> Контроль кеша и аудит запросов</label><label class="checkbox_label"><input type="checkbox" data-cfg="explicit"> Явный кеш (совместимые Gemini 2.5/3, OpenRouter)</label><label class="checkbox_label"><input type="checkbox" data-cfg="custom"> Разрешить явный кеш в Custom (только если прокси документирует cache_control)</label><small>Явный кеш может стоить денег. Gemini 4 — только автоматический. UNKNOWN ≠ MISS.</small><div class="sgc-result" aria-live="polite"></div><details open><summary>Prefix Guardian · стабильность промпта</summary><div class="sgc-result sgc-prefix"></div></details><details open><summary>Token Audit · текущий запрос</summary><div class="sgc-result sgc-audit"></div></details><details open><summary>Сессия · расход токенов</summary><div class="sgc-result sgc-summary"></div><label>Списание прокси за эту сессию (вручную)<input class="text_pole sgc-debit" type="number" min="0" step="1" placeholder="Например, 300000"></label><small>Сначала очисти статистику, запиши баланс, затем внеси разницу баланса. Не является измерением денег. Учитываются только запросы этой вкладки.</small></details><details open><summary>Proxy Quota Inspector</summary><div class="sgc-result sgc-quota"></div><label>Контекст для последнего отказа (ручная оценка из счётчика ST)<input class="text_pole sgc-estimate" type="number" min="0" step="1" placeholder="77600"></label><small>Не запускает запрос. Введи оценку именно для этого отказа. Сравнение не является фактическим списанием.</small><div class="sgc-storage"></div><details><summary>По моделям · архив</summary><div class="sgc-result sgc-models"></div></details><details><summary>Архив · последние 30 записей</summary><div class="sgc-history sgc-archive"></div></details><button class="menu_button sgc-export" type="button">Экспорт JSON</button><button class="menu_button sgc-clear-archive" type="button">Удалить локальный архив</button></details><details><summary>Последние 30 запросов</summary><div class="sgc-history"></div></details><button class="menu_button sgc-reset" type="button">Очистить статистику</button></div>`;
 host.append(panel);
 const estimate=panel.querySelector('.sgc-estimate');
 estimate.addEventListener('change',()=>{const q=archive.find(r=>r.id===estimate.dataset.id&&r.quota);if(!q)return;const v=estimate.valueAsNumber;q.promptEstimate=Number.isSafeInteger(v)&&v>=0?v:null;
  const live=records.find(r=>r.archiveId===q.id);if(live)live.promptEstimate=q.promptEstimate;
  archive=mergeRecords(mergeRecords(archive,readHistory()),[q]);try{localStorage.setItem(HISTORY,JSON.stringify(archive));storageOK=true;}catch{storageOK=false;}display();
 });
 estimate.addEventListener('blur',()=>{const q=latestQuota();estimate.dataset.id=q?.id??'';estimate.value=q?.promptEstimate??'';});
 panel.querySelector('.sgc-export').addEventListener('click',()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(exportRecords(archive),null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='sola-gemini-quota-'+new Date().toISOString().slice(0,10)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
 panel.querySelector('.sgc-clear-archive').addEventListener('click',()=>{if(window.confirm('Удалить локальную историю квоты и запросов?'))clearArchive();});
 for(const input of panel.querySelectorAll('[data-cfg]')){input.checked=Boolean(cfg[input.dataset.cfg]);input.addEventListener('change',()=>{cfg[input.dataset.cfg]=input.checked;save();if(!cfg.enabled){active=null;previous.clear();}if(input.dataset.cfg==='enabled'&&cfg.enabled)page=globalThis.crypto?.randomUUID?.()??(Date.now()+'-'+Math.random().toString(36).slice(2));display();});}
 const debitInput=panel.querySelector('.sgc-debit');debitInput.addEventListener('input',()=>{const v=debitInput.valueAsNumber;debit=Number.isSafeInteger(v)&&v>=0?v:null;display();});
 panel.querySelector('.sgc-reset').addEventListener('click',()=>{records.length=0;active=null;previous.clear();ledger=newLedger();debit=null;debitInput.value='';display();});display();
}
if(window.jQuery)window.jQuery(mount);else if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
