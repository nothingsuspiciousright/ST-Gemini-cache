const number = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
export function isGemini(model) { return /(?:^|[/_-])(?:gemini(?:[-_]|$)|(?:carbon|neon|argon|hydrogen)(?:[-_]|$))/i.test(String(model)); }
export function isExplicitModel(model) { return /^(?:google\/|models\/)?gemini-(?:2\.5|3(?:\.\d+)?)-(?:pro|flash)(?:[-.]|$)/i.test(String(model)) && !/image|tts|live|audio/i.test(model); }
export function usageOf(o) {
  const g = o?.usageMetadata ?? o?.usage_metadata;
  const u = o?.usage;
  if (g && typeof g === 'object') {
    const total = number(g.promptTokenCount ?? g.prompt_token_count);
    const cached = number(g.cachedContentTokenCount ?? g.cached_content_token_count);
    if (total !== null || cached !== null) return {total,cached,write:null,source:'Google usageMetadata'};
  }
  if (u && typeof u === 'object') {
    const total = number(u.prompt_tokens ?? u.input_tokens);
    const d = u.prompt_tokens_details ?? u.input_tokens_details;
    const cached = number(d?.cached_tokens ?? u.cached_tokens ?? u.prompt_cache_hit_tokens);
    const write = number(d?.cache_write_tokens ?? u.cache_write_tokens);
    if (total !== null || cached !== null || write !== null) return {total,cached,write,source:'Provider usage'};
  }
  return null;
}
export function mergeUsage(a,b) {
  if (!b) return a;
  if (!a) return b;
  return {total:b.total??a.total,cached:b.cached??a.cached,write:b.write??a.write,source:b.cached!==null?b.source:a.source};
}
export function statusOf(u) {
  if (!u || u.cached === null || (u.total !== null && u.cached > u.total)) return 'UNKNOWN';
  return u.cached > 0 ? 'HIT' : 'MISS';
}
// Only transient fingerprints; no prompt text in history/storage. Two independent 32-bit accumulators.
export function fingerprint(s) {
  let a=2166136261,b=0x9e3779b9;
  for(let i=0;i<s.length;i++){const c=s.charCodeAt(i); a=Math.imul(a^c,16777619);b=Math.imul(b^c,2246822519);}
  return `${s.length}:${a>>>0}:${b>>>0}`;
}
function normalized(m) {
  if (!m || typeof m !== 'object') return m;
  // Ignore only cache metadata on text content; preserve other fields, signatures, roles and boundaries.
  const out={...m};
  if (Array.isArray(m.content)) out.content=m.content.map(p=>{if(!p||typeof p!=='object')return p; const q={...p};delete q.cache_control;return q;});
  return out;
}
export function snapshot(messages) {
  const entries=[];let systemCount=0, systemChars=0, leading=true;
  for(const m of messages??[]) {
    const n=normalized(m);const s=JSON.stringify(n)??'';
    entries.push({hash:fingerprint(s),chars:s.length});
    if(leading && (m?.role==='system'||m?.role==='developer')) {
      const chars=typeof m.content==='string'?m.content.length:Array.isArray(m.content)?m.content.reduce((a,p)=>a+(p?.type==='text'&&typeof p.text==='string'?p.text.length:0),0):0;
      systemCount++;systemChars+=chars;
    } else leading=false;
  }
  return {entries,systemCount,systemChars};
}
export function sharedPrefix(a,b) {
  let count=0,chars=0;
  if(a&&b) for(let i=0;i<Math.min(a.entries.length,b.entries.length);i++) {
    if(a.entries[i].hash!==b.entries[i].hash)break;count++;chars+=b.entries[i].chars;
  }
  return {count,chars};
}
export function addExplicitMarker(body,current,previous,{enabled=false,custom=false}={}) {
  if(!enabled)return 'auto';
  const source=String(body.chat_completion_source??'');
  if(source!=='openrouter' && !(source==='custom'&&custom))return 'unsupported route';
  if(!isExplicitModel(body.model))return 'implicit only / not allowlisted';
  if(!Array.isArray(body.messages)||!current.systemCount)return 'no leading system';
  if(body.messages.some(m=>m?.cache_control||Array.isArray(m?.content)&&m.content.some(p=>p?.cache_control)))return 'existing marker';
  const shared=sharedPrefix(previous,current);
  if(!previous||previous.systemCount!==current.systemCount||shared.count<current.systemCount)return 'waiting for stable system';
  // Conservative character guard, not a token count or an eligibility guarantee.
  if(current.systemChars<16000)return 'system below 16k chars guard';
  // Google normalization treats the system instruction as one immutable field.
  // Avoid tool/media/system messages with special fields; do not rearrange any content.
  const system=body.messages.slice(0,current.systemCount);
  if(system.some(m=>m.role!=='system'||(typeof m.content!=='string'&&(!Array.isArray(m.content)||!m.content.every(p=>p?.type==='text'&&typeof p.text==='string')))))return 'complex system skipped';
  // Later system/developer injections may also be folded into systemInstruction by a provider.
  if(body.messages.slice(current.systemCount).some(m=>m?.role==='system'||m?.role==='developer'))return 'dynamic system injection skipped';
  const m=system.at(-1);
  const parts=typeof m.content==='string'?[{type:'text',text:m.content}]:m.content.map(p=>({...p}));
  if(!parts.length||!parts.at(-1).text)return 'empty final system block';
  parts[parts.length-1]={...parts.at(-1),cache_control:{type:'ephemeral'}};
  m.content=parts;
  return 'marker added locally';
}
export function createSSEParser(onObject) {
  let line='',data=[],size=0,skip=false;
  function dispatch(){if(!skip&&data.length){try{const s=data.join('\n');if(s!=='[DONE]')onObject(JSON.parse(s));}catch{}}data=[];size=0;skip=false;}
  function consume(l){if(l.endsWith('\r'))l=l.slice(0,-1);if(!l){dispatch();return;}if(l.startsWith('data:')){const v=l.slice(5).replace(/^ /,'');size+=v.length;if(size>2_000_000){skip=true;data=[];}else if(!skip)data.push(v);}}
  return {push(s){for(const part of s.split('\n').entries()){const [i,v]=part;if(i){consume(line);line='';}if(line.length+v.length>2_000_000){skip=true;line='[oversize]';}else line+=v;}},finish(){if(line)consume(line);dispatch();line='';}};
}
