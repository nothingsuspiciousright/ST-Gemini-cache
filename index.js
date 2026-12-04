import {isGemini,usageOf,mergeUsage,statusOf,snapshot,sharedPrefix,addExplicitMarker,createSSEParser,fingerprint} from './core.js';
const KEY='sola-gemini-cache-v1';
const defaults={enabled:true,explicit:false,custom:false};
let cfg={...defaults};try{cfg={...cfg,...JSON.parse(localStorage.getItem(KEY)||'{}')};}catch{}
const previous=new Map(), records=[];let seq=0, active=null, panel=null;
const fmt=n=>n==null?'—':n.toLocaleString('ru-RU');
const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(cfg));}catch{}};
function chatKey(){try{const c=window.SillyTavern?.getContext?.();return JSON.stringify([c?.groupId??null,c?.characterId??null,c?.getCurrentChatId?.()??c?.chatId??'unknown']);}catch{return 'unknown';}}
function scope(b){return JSON.stringify([chatKey(),b.chat_completion_source,b.model,b.secret_id??'',fingerprint(String(b.reverse_proxy??b.custom_url??''))]);}
function display(){if(!panel)return;const r=active;const el=panel.querySelector('.sgc-result');const history=panel.querySelector('.sgc-history');
 if(!r)el.textContent=cfg.enabled?'Ожидание Gemini-запроса':'Выключено';else{
 const u=r.usage;const status=r.state==='done'?statusOf(u):r.state;const pct=u?.total>0&&u.cached!=null&&u.cached<=u.total?` (${(100*u.cached/u.total).toFixed(1)}%)`:'';
 el.textContent=`${status} · ${r.model}\nКеш: ${fmt(u?.cached)} / ${fmt(u?.total)}${pct} · запись: ${fmt(u?.write)}\nПрефикс: ${fmt(r.prefix.count)} сообщений / ~${fmt(r.prefix.chars)} символов (до сервера)\nРежим: ${r.mode}${u?.source?' · '+u.source:''}`;
 }
 history.replaceChildren(...records.slice(0,8).map(x=>{const d=document.createElement('div');d.textContent=`${new Date(x.time).toLocaleTimeString()} · ${x.model} · ${x.state==='done'?statusOf(x.usage):x.state} · ${fmt(x.usage?.cached)} / ${fmt(x.usage?.total)}`;return d;}));
}
function finish(r,state){r.state=state;display();}
function observe(obj,r){if(obj?.error){r.error=true;return;}r.usage=mergeUsage(r.usage,usageOf(obj));}
async function watch(response,r,stream){
 if(!response.ok){finish(r,`HTTP ${response.status}`);return;}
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
    if(isGemini(b.model)&&Array.isArray(b.messages)){
     const k=scope(b),before=previous.get(k),now=snapshot(b.messages);const prefix=sharedPrefix(before,now);
     const mode=addExplicitMarker(b,now,before,{enabled:cfg.explicit,custom:cfg.custom});
     previous.delete(k);previous.set(k,now);while(previous.size>12)previous.delete(previous.keys().next().value);
     if(mode==='marker added locally')options={...init,body:JSON.stringify(b)};
     r={id:++seq,model:String(b.model),time:Date.now(),state:'PENDING',usage:null,prefix,mode};active=r;records.unshift(r);records.splice(30);display();
    }
   }
  }catch{options=init;}
  let response;try{response=await native.call(this,input,options);}catch(e){if(r)finish(r,'FAILED / ABORTED');throw e;}
  if(r){try{void watch(response.clone(),r,Boolean(b.stream));}catch{finish(r,'UNKNOWN');}}
  return response;
 };
}
function mount(){if(document.getElementById('sola-gemini-cache'))return;const host=document.querySelector('#extensions_settings2, #extensions_settings');if(!host)return;
 panel=document.createElement('div');panel.id='sola-gemini-cache';panel.className='inline-drawer';panel.innerHTML=`<div class="inline-drawer-toggle inline-drawer-header"><b>Sola Gemini Cache</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div><div class="inline-drawer-content"><label class="checkbox_label"><input type="checkbox" data-cfg="enabled"> Контроль кеширования Gemini</label><label class="checkbox_label"><input type="checkbox" data-cfg="explicit"> Явный кеш (совместимые Gemini 2.5/3, OpenRouter)</label><label class="checkbox_label"><input type="checkbox" data-cfg="custom"> Разрешить явный кеш в Custom (только если прокси документирует cache_control)</label><small>Явный кеш может стоить денег. Gemini 4 — только автоматический. UNKNOWN ≠ MISS.</small><div class="sgc-result" aria-live="polite"></div><details><summary>Последние запросы</summary><div class="sgc-history"></div></details><button class="menu_button sgc-reset" type="button">Очистить статистику</button></div>`;
 host.append(panel);
 for(const input of panel.querySelectorAll('[data-cfg]')){input.checked=Boolean(cfg[input.dataset.cfg]);input.addEventListener('change',()=>{cfg[input.dataset.cfg]=input.checked;save();if(!cfg.enabled){active=null;previous.clear();}display();});}
 panel.querySelector('.sgc-reset').addEventListener('click',()=>{records.length=0;active=null;previous.clear();display();});display();
}
if(window.jQuery)window.jQuery(mount);else if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
