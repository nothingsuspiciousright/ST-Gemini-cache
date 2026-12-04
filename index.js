import {isGemini,usageOf,mergeUsage,statusOf,snapshot,sharedPrefix,addExplicitMarker,createSSEParser,fingerprint} from './core.js';
import {readAudit,mergeAudit,auditFacts,newLedger,startLedger,settleLedger,compareDebit} from './audit.js';
const KEY='sola-gemini-cache-v1';
const defaults={enabled:true,explicit:false,custom:false};
let cfg={...defaults};try{cfg={...cfg,...JSON.parse(localStorage.getItem(KEY)||'{}')};}catch{}
const previous=new Map(), records=[];let seq=0, active=null, panel=null, ledger=newLedger(), debit=null;
const fmt=n=>n==null?'—':n.toLocaleString('ru-RU');
const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(cfg));}catch{}};
function chatKey(){try{const c=window.SillyTavern?.getContext?.();return JSON.stringify([c?.groupId??null,c?.characterId??null,c?.getCurrentChatId?.()??c?.chatId??'unknown']);}catch{return 'unknown';}}
function scope(b){return JSON.stringify([chatKey(),b.chat_completion_source,b.model,b.secret_id??'',fingerprint(String(b.reverse_proxy??b.custom_url??''))]);}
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
 'Формат usage: '+(a?.schema??'не получен')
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
function display(){if(!panel)return;const r=active;const el=panel.querySelector('.sgc-result');const history=panel.querySelector('.sgc-history');
 if(!r)el.textContent=cfg.enabled?'Ожидание Gemini-запроса':'Выключено';else{
 const u=r.usage;const status=r.state==='done'?statusOf(u):r.state;const pct=u?.total>0&&u.cached!=null&&u.cached<=u.total?` (${(100*u.cached/u.total).toFixed(1)}%)`:'';
 el.textContent=`${status} · ${r.model}\nКеш: ${fmt(u?.cached)} / ${fmt(u?.total)}${pct} · запись: ${fmt(u?.write)}\nПрефикс: ${fmt(r.prefix.count)} сообщений / ~${fmt(r.prefix.chars)} символов (до сервера)\nРежим: ${r.mode}${u?.source?' · '+u.source:''}`;
 }
 panel.querySelector('.sgc-audit').textContent=r?auditText(r):'Нет данных';
 panel.querySelector('.sgc-summary').textContent=summaryText();
 history.replaceChildren(...records.slice(0,30).map(x=>{const d=document.createElement('div');const title=document.createElement('summary');title.textContent='#'+x.id+' · '+new Date(x.time).toLocaleTimeString()+' · '+x.model+' · '+(x.state==='done'?statusOf(x.usage):x.state)+' · '+fmt(x.audit?.reportedTotal);const details=document.createElement('details'),body=document.createElement('div');body.className='sgc-detail';body.textContent=auditText(x);details.append(title,body);d.append(details);return d;}));
}
function finish(r,state){if(r.state!=='PENDING')return;r.state=state;r.elapsed=Math.max(0,Date.now()-r.time);settleLedger(r.ledger,r.audit,state);display();}
function observe(obj,r){if(obj?.error)r.error=true;r.audit=mergeAudit(r.audit,readAudit(obj));r.usage=mergeUsage(r.usage,usageOf(obj));}
async function watch(response,r,stream){
 if(!response.ok){try{if((response.headers.get('content-type')||'').includes('json'))observe(await response.json(),r);}catch{}finish(r,`HTTP ${response.status}`);return;}
 try{
  const type=response.headers.get('content-type')||'';
  if(!stream||type.includes('application/json')){observe(await response.json(),r);finish(r,r.error?'ERROR':'done');return;}
  if(!response.body){finish(r,'UNKNOWN');return;}
  const reader=response.body.getReader(),decoder=new TextDecoder();const parser=createSSEParser(o=>observe(o,r));
  try{while(true){const {done,value}=await reader.read();if(done)break;parser.push(decoder.decode(value,{stream:true}));}parser.push(decoder.decode());parser.finish();finish(r,r.error?'ERROR':'done');}finally{reader.releaseLock();}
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
     const k=scope(b),before=previous.get(k),now=snapshot(b.messages);const prefix=sharedPrefix(before,now);
     const mode=isGemini(b.model)?addExplicitMarker(b,now,before,{enabled:cfg.explicit,custom:cfg.custom}):'audit only / other model';
     previous.delete(k);previous.set(k,now);while(previous.size>12)previous.delete(previous.keys().next().value);
     if(mode==='marker added locally')options={...init,body:JSON.stringify(b)};
     r={id:++seq,model:String(b.model),time:Date.now(),state:'PENDING',usage:null,audit:null,prefix,mode,ledger,route:String(b.chat_completion_source??'unknown'),stream:Boolean(b.stream),messageCount:b.messages.length,payloadChars:options.body.length,maxOutput:Number.isSafeInteger(b.max_tokens)&&b.max_tokens>=0?b.max_tokens:Number.isSafeInteger(b.max_completion_tokens)&&b.max_completion_tokens>=0?b.max_completion_tokens:null};startLedger(ledger);active=r;records.unshift(r);records.splice(100);display();
    }
   }
  }catch{options=init;}
  let response;try{response=await native.call(this,input,options);}catch(e){if(r)finish(r,'FAILED / ABORTED');throw e;}
  if(r){try{void watch(response.clone(),r,Boolean(b.stream));}catch{finish(r,'UNKNOWN');}}
  return response;
 };
}
function mount(){if(document.getElementById('sola-gemini-cache'))return;const host=document.querySelector('#extensions_settings2, #extensions_settings');if(!host)return;
 panel=document.createElement('div');panel.id='sola-gemini-cache';panel.className='inline-drawer';panel.innerHTML=`<div class="inline-drawer-toggle inline-drawer-header"><b>Sola Gemini Cache</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div><div class="inline-drawer-content"><label class="checkbox_label"><input type="checkbox" data-cfg="enabled"> Контроль кеша и аудит запросов</label><label class="checkbox_label"><input type="checkbox" data-cfg="explicit"> Явный кеш (совместимые Gemini 2.5/3, OpenRouter)</label><label class="checkbox_label"><input type="checkbox" data-cfg="custom"> Разрешить явный кеш в Custom (только если прокси документирует cache_control)</label><small>Явный кеш может стоить денег. Gemini 4 — только автоматический. UNKNOWN ≠ MISS.</small><div class="sgc-result" aria-live="polite"></div><details open><summary>Token Audit · текущий запрос</summary><div class="sgc-result sgc-audit"></div></details><details open><summary>Сессия · расход токенов</summary><div class="sgc-result sgc-summary"></div><label>Списание прокси за эту сессию (вручную)<input class="text_pole sgc-debit" type="number" min="0" step="1" placeholder="Например, 300000"></label><small>Сначала очисти статистику, запиши баланс, затем внеси разницу баланса. Не является измерением денег. Учитываются только запросы этой вкладки.</small></details><details><summary>Последние 30 запросов</summary><div class="sgc-history"></div></details><button class="menu_button sgc-reset" type="button">Очистить статистику</button></div>`;
 host.append(panel);
 for(const input of panel.querySelectorAll('[data-cfg]')){input.checked=Boolean(cfg[input.dataset.cfg]);input.addEventListener('change',()=>{cfg[input.dataset.cfg]=input.checked;save();if(!cfg.enabled){active=null;previous.clear();}display();});}
 const debitInput=panel.querySelector('.sgc-debit');debitInput.addEventListener('input',()=>{const v=debitInput.valueAsNumber;debit=Number.isSafeInteger(v)&&v>=0?v:null;display();});
 panel.querySelector('.sgc-reset').addEventListener('click',()=>{records.length=0;active=null;previous.clear();ledger=newLedger();debit=null;debitInput.value='';display();});display();
}
if(window.jQuery)window.jQuery(mount);else if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
