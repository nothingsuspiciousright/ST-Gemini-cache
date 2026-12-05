// Prefix Guardian: local, bounded fingerprint diagnostics. No raw prompt is retained.
const WIDTH=16, CAP=1000000;
const kinds=["system","developer","user","assistant","tool","other","anima","dynamic-recall","panorama","archive","recap","prose","world-info","summary","persona"], reasons=["baseline","identical","appended","truncated","inserted","removed","role","metadata","content","complex"];
function digest(s){let a=2166136261,b=0x9e3779b9;for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);a=Math.imul(a^c,16777619);b=Math.imul(b^c,2246822519);}return [a>>>0,b>>>0];}
function safeRole(role){return ["system","developer","user","assistant","tool"].includes(role)?role:"other";}
function blockKind(s,role){const t=s.trimStart().slice(0,450);
 if(/^\[SOLA CHRONICLE\s*\|\s*DYNAMIC RECALL\]/i.test(t))return "dynamic-recall";
 if(/^\[(?:SOLA CHRONICLE\s*\|\s*)?ANIMA\b|^<anima\b/i.test(t))return "anima";
 if(/^\[(?:SOLA CHRONICLE\s*\|\s*)?PANORAMA\b|^<panorama\b/i.test(t))return "panorama";
 if(/^\[HC\d+|^\[SOLA CHRONICLE\b|^<chronicle\b/i.test(t))return "archive";
 if(/^<(?:recap|en)\b/i.test(t))return "recap";
 if(/^<mobile_header\b|^<ru\b/i.test(t))return "prose";
 if(/^<(?:world_info|worldinfo|lorebook)\b|^\[(?:WORLD INFO|LOREBOOK)\]/i.test(t))return "world-info";
 if(/^<(?:summary|chat_summary)\b|^\[SUMMARY\]/i.test(t))return "summary";
 if(/^<(?:persona|user_persona)\b/i.test(t))return "persona";
 return safeRole(role);
}
export function prefixSnapshot(messages,base){let remaining=CAP;const entries=(messages??[]).map((m,i)=>{
 const role=safeRole(m?.role),s=typeof m?.content==="string"?m.content:null;
 const textChars=s!==null?s.length:Array.isArray(m?.content)?m.content.reduce((a,p)=>a+(p?.type==="text"&&typeof p.text==="string"?p.text.length:0),0):0;
 const n=s===null?0:Math.min(Math.floor(s.length/WIDTH),Math.floor(remaining/WIDTH));remaining-=n*WIDTH;
 const hashes=new Uint32Array(n*2);for(let j=0;j<n;j++){const [a,b]=digest(s.slice(j*WIDTH,(j+1)*WIDTH));hashes[j*2]=a;hashes[j*2+1]=b;}
 const meta={...m};delete meta.content;const [a,b]=digest(JSON.stringify(meta)??"");
 return {hash:base.entries[i].hash,role,kind:blockKind(s??"",role),textChars,plain:s!==null,meta:a+":"+b,hashes};
 });return {entries,totalTextChars:entries.reduce((a,e)=>a+e.textChars,0)};}
export function diagnosePrefix(previous,current,shared){
 const a=previous?.entries??[],b=current.entries,idx=shared.count;
 const result={reason:"baseline",index:null,block:null,previousBlock:null,role:null,count:idx,chars:shared.chars,textChars:0,partialChars:0,totalTextChars:current.totalTextChars,oldLength:null,newLength:null,limited:false};
 if(!previous)return result;
 result.textChars=b.slice(0,idx).reduce((n,e)=>n+e.textChars,0);
 if(idx===a.length&&idx===b.length){result.reason="identical";return result;}
 if(idx===a.length){result.reason="appended";result.index=idx+1;result.block=b[idx]?.kind??null;result.role=b[idx]?.role??null;return result;}
 if(idx===b.length){result.reason="truncated";result.index=idx+1;result.previousBlock=a[idx]?.kind??null;return result;}
 const x=a[idx],y=b[idx];Object.assign(result,{index:idx+1,block:y.kind,previousBlock:x.kind,role:y.role,oldLength:x.textChars,newLength:y.textChars});
 // Only call it a probable insertion/removal if the displaced message matches exactly and uniquely in the lookahead.
 const forward=b.slice(idx+1,idx+7).filter(z=>z.hash===x.hash).length;
 const backward=a.slice(idx+1,idx+7).filter(z=>z.hash===y.hash).length;
 if(forward===1&&backward===0){result.reason="inserted";return result;}
 if(backward===1&&forward===0){result.reason="removed";return result;}
 if(x.role!==y.role){result.reason="role";return result;}
 if(x.meta!==y.meta){result.reason="metadata";return result;}
 if(!x.plain||!y.plain){result.reason="complex";return result;}
 result.reason="content";const n=Math.min(x.hashes.length,y.hashes.length);
 let j=0;while(j<n&&x.hashes[j]===y.hashes[j]&&x.hashes[j+1]===y.hashes[j+1])j+=2;
 result.partialChars=j/2*WIDTH;
 result.limited=j===n&&result.partialChars+WIDTH<=Math.min(x.textChars,y.textChars);
 result.textChars+=result.partialChars;
 return result;
}
export function cleanPrefix(p){if(!p||!reasons.includes(p.reason))return null;
 const num=v=>Number.isSafeInteger(v)&&v>=0?v:null;
 const out={reason:p.reason,block:kinds.includes(p.block)?p.block:null,previousBlock:kinds.includes(p.previousBlock)?p.previousBlock:null,role:["system","developer","user","assistant","tool","other"].includes(p.role)?p.role:null,limited:p.limited===true};
 for(const k of ["index","count","chars","textChars","partialChars","totalTextChars","oldLength","newLength"])out[k]=num(p[k]);
 return out;
}
