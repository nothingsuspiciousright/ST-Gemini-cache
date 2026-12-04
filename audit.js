// Numeric-only diagnostics. Never store the prompt, completion, headers or keys.
const n=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const first=(...a)=>a.map(n).find(v=>v!==null)??null;
const fields=['input','cached','write','output','reasoning','reportedTotal','toolInput'];
export function readAudit(obj){
 const g=obj?.usageMetadata??obj?.usage_metadata,u=obj?.usage;
 const google=g&&typeof g==='object'?{
  schema:'google',input:first(g.promptTokenCount,g.prompt_token_count),cached:first(g.cachedContentTokenCount,g.cached_content_token_count),
  write:null,output:first(g.candidatesTokenCount,g.candidates_token_count),reasoning:first(g.thoughtsTokenCount,g.thoughts_token_count),
  reportedTotal:first(g.totalTokenCount,g.total_token_count),toolInput:first(g.toolUsePromptTokenCount,g.tool_use_prompt_token_count)
 }:null;
 const compat=u&&typeof u==='object'?{
  schema:'compatible',input:first(u.prompt_tokens,u.input_tokens),cached:first(u.prompt_tokens_details?.cached_tokens,u.input_tokens_details?.cached_tokens,u.cached_tokens,u.prompt_cache_hit_tokens,u.cache_read_input_tokens),
  write:first(u.prompt_tokens_details?.cache_write_tokens,u.input_tokens_details?.cache_write_tokens,u.cache_write_tokens,u.cache_creation_input_tokens),
  output:first(u.completion_tokens,u.output_tokens),reasoning:first(u.completion_tokens_details?.reasoning_tokens,u.output_tokens_details?.reasoning_tokens,u.reasoning_tokens),
  reportedTotal:first(u.total_tokens),toolInput:null
 }:null;
 // Anthropic-style usage input can exclude cache reads/writes. Don't label it as total prompt.
 if(compat&&n(u.prompt_tokens)===null&&(n(u.cache_read_input_tokens)!==null||n(u.cache_creation_input_tokens)!==null)){compat.schema='compatible-separate-cache';}
 const valid=a=>a&&fields.some(k=>a[k]!==null);
 return valid(google)?google:valid(compat)?compat:null;
}
export function mergeAudit(a,b){
 if(!b)return a;
 if(!a||a.schema!==b.schema)return b;
 const out={schema:b.schema};for(const k of fields)out[k]=b[k]??a[k]??null;return out;
}
export function auditFacts(a){
 const input=a?.input??null,cached=a?.cached??null,output=a?.output??null,reasoning=a?.reasoning??null;
 const separate=a?.schema==='compatible-separate-cache';
 return {uncached:!separate&&input!==null&&cached!==null&&cached<=input?input-cached:null,
  visible:a?.schema==='google'?output:null,
  outputWithReasoning:a?.schema==='google'?(output!==null&&reasoning!==null?output+reasoning:null):output,
  reportedTotal:a?.reportedTotal??null,
  invalidCache:!separate&&input!==null&&cached!==null&&cached>input,
  separate};
}
export function newLedger(){
 return {requests:0,pending:0,success:0,errors:0,incomplete:0,known:Object.fromEntries(fields.map(k=>[k,{sum:0,count:0}]))};
}
export function startLedger(l){l.requests++;l.pending++;}
export function settleLedger(l,a,state){
 l.pending=Math.max(0,l.pending-1);
 if(state==='done')l.success++;else if(state==='INCOMPLETE'||state==='UNKNOWN')l.incomplete++;else l.errors++;
 for(const k of fields){const v=n(a?.[k]);if(v!==null){l.known[k].sum+=v;l.known[k].count++;}}
}
export function compareDebit(l,debit){
 const amount=n(debit),t=l.known.reportedTotal;
 if(amount===null||!l.requests||l.pending||t.count!==l.requests||l.errors||l.incomplete||t.sum===0)return null;
 return {difference:amount-t.sum,ratio:amount/t.sum};
}
