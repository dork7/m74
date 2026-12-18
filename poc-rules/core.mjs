import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const fields = JSON.parse(readFileSync(new URL('./fields.json', import.meta.url)));
const names = { landing:'Parking permit landing page', permit:'Permit details', pod:'PoD card details', vehicle:'AD Police vehicle details' };
const allowed = new Map(Object.entries(fields).flatMap(([lookup, entries]) => entries.map(({path}) => [`${lookup}:${path}`, true])));
export const fieldList = fields;
export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE IF NOT EXISTS resolutions (id INTEGER PRIMARY KEY, text TEXT NOT NULL, reply TEXT NOT NULL, tags TEXT NOT NULL, rules TEXT NOT NULL, embedding TEXT NOT NULL);');
  return {
    all: () => db.prepare('SELECT * FROM resolutions ORDER BY id DESC').all().map(row => ({...row, tags:JSON.parse(row.tags),rules:JSON.parse(row.rules),embedding:JSON.parse(row.embedding)})),
    save: ({text,reply,tags,rules,embedding}) => { const id=db.prepare('INSERT INTO resolutions(text,reply,tags,rules,embedding) VALUES (?,?,?,?,?)').run(text,reply,JSON.stringify(tags),JSON.stringify(rules),JSON.stringify(embedding)).lastInsertRowid;return Number(id); },
    close:()=>db.close()
  };
}
export function cleanRules(rules) {
  return (Array.isArray(rules)?rules:[]).slice(0,12).map(r => {
    const rawLookup = String(r.lookup||'').toLowerCase();
    const lookup = rawLookup.includes('vehicle')||rawLookup.includes('police')?'vehicle':rawLookup.includes('pod')||rawLookup.includes('card')?'pod':rawLookup.includes('landing')?'landing':rawLookup.includes('permit')?'permit':rawLookup;
    const candidate = String(r.field||r.path||'');
    const path = allowed.has(`${lookup}:${candidate}`)?candidate:candidate.split('.').pop();
    const mapped=allowed.has(`${lookup}:${path}`);
    return {lookup:mapped?lookup:'',field:mapped?path:'',condition:String(r.condition||'').slice(0,180),noField:!mapped};
  });
}
const trimJson = content => { const s=String(content||'').replace(/^```(?:json)?\s*|\s*```$/g,'');return JSON.parse(s.slice(s.indexOf('{'),s.lastIndexOf('}')+1)); };
export function ollama(fetchImpl=fetch) {
  const call=async (path,body,signal) => { const response=await fetchImpl(`http://127.0.0.1:11434/api/${path}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});if(!response.ok) throw Error(`Local AI unavailable (${response.status})`);return response.json(); };
  return {
    async embed(text,signal) { const r=await call('embed',{model:'bge-m3',input:text},signal);return r.embeddings?.[0]||[]; },
    async extract(text,existingTags=[],signal) {
      const prompt=`Extract checkable rules from this resolution. Return JSON {"rules":[{"lookup":"landing|permit|pod|vehicle","field":"exact field path or empty","condition":"plain English"}],"tags":["tag"],"reply":"brief customer reply"}. Use only listed fields; for unavailable data, return lookup and field empty. Permit expiry means permit expiryDate. Do not invent rules for browser/cache/download errors. Suggest 2-5 short tags, reuse existing tags when same meaning.\nFields: ${JSON.stringify(fields)}\nExisting tags: ${JSON.stringify(existingTags)}\nResolution: ${text}`;
      const r=await call('chat',{model:'qwen2.5:14b',stream:false,format:'json',messages:[{role:'user',content:prompt}]},signal);
      const raw=trimJson(r.message?.content);let rules=cleanRules(raw.rules);if(/permit/i.test(text)&&/expir|renew/i.test(text)&&!rules.some(r=>r.lookup==='permit'&&r.field==='expiryDate'))rules.unshift({lookup:'permit',field:'expiryDate',condition:'is before today',noField:false});const tags=[...new Set((raw.tags||[]).filter(t=>typeof t==='string').map(t=>t.trim().toLowerCase()).filter(Boolean))];if(!tags.length){if(/download|blank page/i.test(text))tags.push('download');if(/permit/i.test(text))tags.push('permit');}return {rules,tags:tags.slice(0,5),reply:String(!rules.some(r=>!r.noField)&&/no extractable|no rule/i.test(raw.reply||'')?text:raw.reply||text).slice(0,2000)};
    },
    async decide(rule,issue,lookup,signal) {
      const tool={type:'function',function:{name:'lookup',description:`Call ${names[lookup]}; the server supplies the issue identifiers.`,parameters:{type:'object',properties:{},additionalProperties:false}}};
      const messages=[{role:'system',content:'You check exactly one rule. First call the provided lookup tool. Then return JSON {"field":"exact named field path","value":"exact value copied from lookup response","holds":true/false,"reason":"short reason"}. If field is missing, use value null. Never guess a value.'},{role:'user',content:`Issue: ${issue}\nRule: ${JSON.stringify(rule)}\nToday: ${new Date().toISOString().slice(0,10)}`}];
      const first=await call('chat',{model:'qwen2.5:14b',stream:false,messages,tools:[tool],tool_choice:'required'},signal);
      if(!first.message?.tool_calls?.some(t=>t.function?.name==='lookup')) return {error:'Agent did not call lookup'};
      const result=await lookup();
      messages.push(first.message,{role:'tool',name:'lookup',content:JSON.stringify(result)});
      const last=await call('chat',{model:'qwen2.5:14b',stream:false,format:'json',messages},signal);
      return {answer:trimJson(last.message?.content),response:result};
    }
  };
}
export function identifiers(issue) {
  const m=issue.match(/\b784[\s-]?\d{4}[\s-]?\d{7}\b|\b784\d{12}\b/);
  const app=issue.match(/\b[A-Z]{2,8}-\d{6,12}\b/i);
  const plate=issue.match(/(?:plate|number)\s*[:#-]?\s*(\d{1,8})(?:[^\d]+(?:source|src)\s*[:#-]?\s*(\d{1,4}))?(?:[^\d]+(?:kind|type)\s*[:#-]?\s*(\d{1,4}))?(?:[^\d]+(?:color|colour)\s*[:#-]?\s*(\d{1,4}))?/i);
  return {emiratesId:m?.[0].replace(/[\s-]/g,'')||'',applicationId:app?.[0].toUpperCase()||'',plateNumber:plate?.[1]||'',plateSourceCode:plate?.[2]||'',plateKindCode:plate?.[3]||'',plateColorCode:plate?.[4]||''};
}
function valuesAt(node,path) {
  const target=path.replace(/\[\]/g,'').split('.');const out=[];
  function visit(value,index,depth){if(depth>12||value==null)return;if(index===target.length){if(typeof value!=='object')out.push(value);return;}if(Array.isArray(value)){value.forEach(v=>visit(v,index,depth+1));return;}if(typeof value==='object'){for(const [key,v] of Object.entries(value)){if(key.toLowerCase()===target[index].toLowerCase())visit(v,index+1,depth+1);if(index===0)visit(v,index,depth+1);}}}
  visit(node,0,0);return out;
}
export function verify(rule,response,answer) {
  if(String(answer?.field||'').split('.').pop()!==rule.field.split('.').pop()) return {status:'couldnt',reason:'Agent cited the wrong field'};
  const actual=valuesAt(response,rule.field);
  if(answer.value===null||!actual.some(v=>String(v)===String(answer.value))) return {status:'couldnt',reason:'Quoted value was not found in lookup response'};
  if(typeof answer.holds!=='boolean') return {status:'couldnt',reason:'Agent gave no verdict'};
  return {status:answer.holds?'passed':'failed',value:String(answer.value),reason:String(answer.reason||'')};
}
const cosine=(a,b)=>{if(!a?.length||a.length!==b?.length)return 0;let dot=0,aa=0,bb=0;for(let i=0;i<a.length;i++){dot+=a[i]*b[i];aa+=a[i]**2;bb+=b[i]**2;}return dot/Math.sqrt(aa*bb)||0;};
export function candidates(rows,embedding,issue){const words=new Set(issue.toLowerCase().match(/[a-z]{4,}/g)||[]);return rows.map(r=>{const tagHits=r.tags.filter(t=>words.has(t.toLowerCase())).length;const overlap=(r.text.toLowerCase().match(/[a-z]{4,}/g)||[]).filter(w=>words.has(w)).length;return {...r,score:cosine(embedding,r.embedding)+tagHits*.08+Math.min(overlap,5)*.015,termHits:tagHits+overlap};}).filter(r=>r.termHits>0||r.score>.8).sort((a,b)=>b.score-a.score).slice(0,5);}
export async function checkIssue({issue,ids,rows,ai,client,signal}) {
  const embedding=await ai.embed(issue,signal);const selected=candidates(rows,embedding,issue).filter(r=>!/blank page|browser cache|clear (?:the )?cache/i.test(issue)||r.rules.length===0);const cache=new Map();let calls=0;
  const lookupFns={landing:()=>client.landingPage(ids.emiratesId),permit:()=>client.permitRequest(ids.applicationId,false),pod:()=>client.podDetails(ids.emiratesId),vehicle:()=>client.vehicleRegistration(ids)};
  const results=[];
  for(const r of selected){if(signal?.aborted)break;const verdicts=[];
    for(const rule of r.rules){if(signal?.aborted)break;const kind=rule.lookup;if(!lookupFns[kind]){verdicts.push({rule,status:'couldnt',reason:'Unknown lookup'});continue;}
      if(!cache.has(kind)&&calls>=8){verdicts.push({rule,status:'couldnt',reason:'Lookup limit reached'});continue;}
      try{const outcome=await ai.decide(rule,issue,()=>{if(!cache.has(kind)){calls++;cache.set(kind,lookupFns[kind]().catch(e=>({__error:e.code||'lookup error'})));}return cache.get(kind).then(response=>{if(response?.__error)throw Error(response.__error);return response;});},signal);verdicts.push({rule,...(outcome.error?{status:'couldnt',reason:outcome.error}:verify(rule,outcome.response,outcome.answer))});}catch(e){verdicts.push({rule,status:'couldnt',reason:String(e.message||'Lookup error')});}
    }
    const failed=verdicts.filter(v=>v.status==='failed').length,unknown=verdicts.some(v=>v.status==='couldnt');const category=!r.rules.length?'Text match only':unknown?"Couldn't check":failed===0?'Matches':failed===1?'Almost':null;
    if(category)results.push({id:r.id,reply:r.reply,tags:r.tags,category,verdicts,score:r.score});
  }
  const order={'Matches':0,'Almost':1,"Couldn't check":2,'Text match only':3};return results.sort((a,b)=>order[a.category]-order[b.category]||b.verdicts.length-a.verdicts.length||b.score-a.score);
}
