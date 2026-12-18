import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
export const fields = JSON.parse(readFileSync(new URL('./fields.json', import.meta.url)));
export const startingTypes = ['Renew permit','Apply for a new permit','Amend permit / replace vehicle','Add or verify a vehicle','View or download the document','PoD card: apply or renew','Application status or payment','Form rejected: details incomplete'];
export const teams = ['Zayed Authority customer service','Q-Mobility','TAMM / API technical team','Reply to the customer directly'];
export const operators = ['found','not found','equals','not equals','one of','missing or empty','number at least','number at most','date before today','date after today','count at least'];
const field = (lookup,path) => fields[lookup]?.find(f => f.path===path);
const trimJson = text => {const s=String(text||'').replace(/^```(?:json)?\s*|\s*```$/g,'');return JSON.parse(s.slice(s.indexOf('{'),s.lastIndexOf('}')+1));};
export function openStore(path) {
 const db=new DatabaseSync(path);
 db.exec(`CREATE TABLE IF NOT EXISTS playbooks (id INTEGER PRIMARY KEY, issue_type TEXT NOT NULL, position INTEGER NOT NULL, resolution TEXT NOT NULL, technical INTEGER NOT NULL, lookup_name TEXT NOT NULL, field_path TEXT NOT NULL, operator TEXT NOT NULL, expected TEXT NOT NULL, team TEXT NOT NULL, guidance TEXT NOT NULL);`);
 const all=()=>db.prepare('SELECT id, issue_type AS issueType, position, resolution, technical, lookup_name AS lookup, field_path AS field, operator, expected, team, guidance FROM playbooks ORDER BY issue_type, position, id').all().map(r=>({...r,technical:Boolean(r.technical)}));
 return {all,save(entry){const position=(db.prepare('SELECT COALESCE(MAX(position),0)+1 AS n FROM playbooks WHERE issue_type=?').get(entry.issueType)).n;const id=db.prepare('INSERT INTO playbooks(issue_type,position,resolution,technical,lookup_name,field_path,operator,expected,team,guidance) VALUES(?,?,?,?,?,?,?,?,?,?)').run(entry.issueType,position,entry.resolution,entry.technical?1:0,entry.lookup,entry.field,entry.operator,entry.expected,entry.team,entry.guidance).lastInsertRowid;return Number(id)},reorder(issueType,ids){const existing=all().filter(r=>r.issueType===issueType).map(r=>r.id);if(ids.length!==existing.length||new Set(ids).size!==ids.length||ids.some(id=>!existing.includes(id)))throw Error('Invalid playbook order');const update=db.prepare('UPDATE playbooks SET position=? WHERE id=?');db.exec('BEGIN');try{ids.forEach((id,i)=>update.run(i+1,id));db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}},close:()=>db.close()};
}
export function normalizeEntry(raw,types=startingTypes){
 const issueType=String(raw.issueType||'').trim().slice(0,80);if(!issueType)throw Error('Choose an issue type');
 const technical=Boolean(raw.technical);const lookup=String(raw.lookup||'');const path=String(raw.field||'');const operator=String(raw.operator||'');
 if(!technical&&(!field(lookup,path)||!operators.includes(operator)))throw Error('Choose a listed lookup, field and comparison');
 const team=String(raw.team||'');if(!teams.includes(team))throw Error('Choose a listed team');
 const guidance=String(raw.guidance||'').trim().slice(0,2000);if(!guidance)throw Error('Enter guidance');
 return {issueType,resolution:String(raw.resolution||'').slice(0,10000),technical,lookup:technical?'':lookup,field:technical?'':path,operator:technical?'':operator,expected:technical?'':String(raw.expected||'').slice(0,150),team,guidance};
}
export function identifiers(issue){const m=issue.match(/\b784[\s-]?\d{4}[\s-]?\d{7}\b|\b784\d{12}\b/);const app=issue.match(/\b[A-Z]{2,8}-\d{6,12}\b/i);const plate=issue.match(/(?:plate|number)\s*[:#-]?\s*(\d{1,8})(?:[^\d]+(?:source|src)\s*[:#-]?\s*(\d{1,4}))?(?:[^\d]+(?:kind|type)\s*[:#-]?\s*(\d{1,4}))?(?:[^\d]+(?:color|colour)\s*[:#-]?\s*(\d{1,4}))?/i);return {emiratesId:m?.[0].replace(/[\s-]/g,'')||'',applicationId:app?.[0].toUpperCase()||'',plateNumber:plate?.[1]||'',plateSourceCode:plate?.[2]||'',plateKindCode:plate?.[3]||'',plateColorCode:plate?.[4]||''};}
function valuesAt(node,path){const segments=path.replace(/\[\]/g,'').split('.');const out=[];function visit(v,i,d){if(v==null||d>12)return;if(i===segments.length){if(typeof v!=='object')out.push(v);return}if(Array.isArray(v)){v.forEach(x=>visit(x,i,d+1));return}if(typeof v==='object')for(const [k,x] of Object.entries(v)){if(k.toLowerCase()===segments[i].toLowerCase())visit(x,i+1,d+1);if(i===0)visit(x,i,d+1)}}visit(node,0,0);return out}
const parseDate=x=>{const d=new Date(String(x).replaceAll('/','-'));return Number.isNaN(d.getTime())?null:d.getTime()};
export function evaluate(entry,response,now=new Date()){
 const meta=field(entry.lookup,entry.field);if(!meta)return {status:'?',reason:'Unknown field'};
 if(meta.unconfirmed)return {status:'?',reason:'Field shape is unconfirmed'};
 const values=valuesAt(response,entry.field);const first=values[0];const value=first==null?'':String(first);
 const op=entry.operator;let holds;
 if(op==='found')holds=values.length>0;
 else if(op==='not found')holds=values.length===0;
 else if(op==='missing or empty')holds=values.length===0||values.every(v=>String(v).trim()==='');
 else if(!values.length)return {status:'?',reason:'Field missing from lookup response'};
 else if(op==='equals')holds=values.some(v=>String(v).toLowerCase()===entry.expected.toLowerCase());
 else if(op==='not equals')holds=values.every(v=>String(v).toLowerCase()!==entry.expected.toLowerCase());
 else if(op==='one of')holds=values.some(v=>entry.expected.split(',').map(s=>s.trim().toLowerCase()).includes(String(v).toLowerCase()));
 else if(op==='number at least'||op==='number at most'||op==='count at least'){const n=op==='count at least'?values.length:Number(first),limit=Number(entry.expected);if(!Number.isFinite(n)||!Number.isFinite(limit))return {status:'?',reason:'Invalid number'};holds=op==='number at most'?n<=limit:n>=limit;}
 else if(op==='date before today'||op==='date after today'){const date=parseDate(first);if(date===null)return {status:'?',reason:'Invalid date'};const today=new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime();holds=op==='date before today'?date<today:date>today;}
 else return {status:'?',reason:'Unknown comparison'};
 return {status:holds?'✔':'✘',value:op==='count at least'?String(values.length):value,reason:holds?'Cause found':'Cause not found'};
}
export function fillGuidance(guidance,responses){return guidance.replace(/\{(landing|permit|pod|vehicle)\.([^}]+)\}/g,(match,lookup,path)=>{const value=valuesAt(responses[lookup],path)[0];return value==null?match:String(value)});}
export async function triage({issueType,entries,ids,client,now=new Date()}){
 const playbook=entries.filter(e=>e.issueType===issueType).sort((a,b)=>a.position-b.position);const checks=playbook.filter(e=>!e.technical),technical=playbook.filter(e=>e.technical);const cache=new Map(),trace=[];
 const lookup={landing:()=>client.landingPage(ids.emiratesId),permit:()=>client.permitRequest(ids.applicationId,false),pod:()=>client.podDetails(ids.emiratesId),vehicle:()=>client.vehicleRegistration(ids)};
 for(const entry of checks){const meta=field(entry.lookup,entry.field);if(meta?.unconfirmed){trace.push({entry,status:'?',reason:'Field shape is unconfirmed'});continue}
   if(!cache.has(entry.lookup))cache.set(entry.lookup,lookup[entry.lookup]().then(data=>({data}),error=>error.code==='not-found'?{data:{}}:{error:error.code||error.message||'Lookup failed'}));
   const result=await cache.get(entry.lookup);const verdict=result.error?{status:'?',reason:`Lookup failed: ${result.error}`} : evaluate(entry,result.data,now);trace.push({entry,...verdict});
   if(verdict.status==='✔'){const responses=Object.fromEntries([...cache].map(([name,promise])=>[name,name===entry.lookup?result.data:null]));return {issueType,outcome:'cause',cause:`${meta.label}: ${verdict.value||'found'}`,team:entry.team,guidance:fillGuidance(entry.guidance,responses),trace,technical:[]};}
 }
 return {issueType,outcome:'technical',cause:'No data cause found',team:'TAMM / API technical team',guidance:'Technical issue: escalate to TAMM / API technical team',trace,technical:technical.map(e=>({resolution:e.resolution,guidance:e.guidance,team:e.team}))};
}
function typeHint(text){
 const s=text.toLowerCase();
 if(/q-mobility/.test(s)&&/document|locker|card.*pushed/.test(s))return 'View or download the document';
 if(/blank page|download/.test(s))return 'View or download the document';
 if(/replac|amend|modify/.test(s))return 'Amend permit / replace vehicle';
 if(/address|contact details|mobile number|email/.test(s)&&/incomplete|missing|could not submit/.test(s))return 'Form rejected: details incomplete';
 if(/senior emirati parking permit service/.test(s))return 'Apply for a new permit';
 if(/vehicle|plate|traffic profile/.test(s))return 'Add or verify a vehicle';
 if(/pod card|people of determination|podc-|appointment/.test(s))return 'PoD card: apply or renew';
 if(/payment|submitted|application status|status is rejected/.test(s))return 'Application status or payment';
 if(/\bpod\b|card/.test(s))return 'PoD card: apply or renew';
 if(/renew|expiry|expire|not eligible/.test(s))return 'Renew permit';
 return 'Apply for a new permit';
}
function causeHints(text){
 const s=text.toLowerCase();
 if(/blank page|clear.*cache|api response|api.*error|cannot reach|can't reach|connectivity/.test(s))return {technical:true};
 if(/replac/.test(s)&&/(?:maximum|limit|exceed|\b3\b|three)/.test(s))return {issueType:'Amend permit / replace vehicle',lookup:'permit',field:'editCount',operator:'number at least',expected:'3'};
 if(/no.*(?:parking |pod )?permit.*link|no permit|don't have any pod parking permit/.test(s))return {lookup:'landing',field:'zhoApplicationId',operator:'not found',expected:''};
 if(/q-mobility/.test(s)&&/pushed|handed|reference/.test(s))return {lookup:'permit',field:'itcReferenceNumber',operator:'found',expected:''};
 if(/mobile|email|contact details/.test(s)&&/incomplete|missing/.test(s))return {lookup:'pod',field:'mobile',operator:'missing or empty',expected:''};
 if(/address/.test(s)&&/incomplete|missing/.test(s))return {lookup:'pod',field:'address',operator:'missing or empty',expected:''};
 if(/vehicle details/.test(s)&&/not able to find|not found/.test(s))return {lookup:'vehicle',field:'plateNumber',operator:'not found',expected:''};
 if(/no vehicle registered/.test(s))return {lookup:'vehicle',field:'plateNumber',operator:'not found',expected:''};
 if(/incorrect plate category/.test(s))return {lookup:'vehicle',field:'plateKindCode',operator:'not equals',expected:'',};
 if(/incorrect traffic (?:profile )?number/.test(s))return {lookup:'vehicle',field:'trafficNumber',operator:'not found',expected:''};
 if(/more than four/.test(s)&&/rejected/.test(s))return {lookup:'pod',field:'rejectedCount',operator:'number at least',expected:'5'};
 if(/appointment booked/.test(s))return {lookup:'pod',field:'appointment',operator:'found',expected:''};
 if(/pod card/.test(s)&&/already have|already exists/.test(s))return {lookup:'pod',field:'podCardNo',operator:'found',expected:''};
 if(/special medical case/.test(s))return {lookup:'permit',field:'serviceNameEn',operator:'equals',expected:'Special Medical Case Parking Permit'};
 if(/not from zayed authority/.test(s))return {lookup:'permit',field:'issuer',operator:'not equals',expected:'Zayed Authority'};
 if(/pending payment/.test(s))return {lookup:'permit',field:'applicationStatus',operator:'equals',expected:'Pending payment'};
 if(/status is rejected|current status is rejected/.test(s))return {lookup:'permit',field:'applicationStatus',operator:'equals',expected:'Rejected'};
 if(/already.*submitted|application.*submitted/.test(s))return {lookup:'permit',field:'applicationStatus',operator:'equals',expected:'Submitted'};
 if(/active permit/.test(s))return {lookup:'permit',field:'permitStatus',operator:'equals',expected:'Active'};
 if(/not expired|auto renewed|expiry of the parking permit|permit expiry/.test(s)&&/renew|eligible/.test(s))return {lookup:'permit',field:'expiryDate',operator:'date after today',expected:''};
 if(/expiry of the pod card/.test(s))return {lookup:'pod',field:'expiryDate',operator:'date after today',expected:''};
 if(/senior emirati parking permit service/.test(s))return {lookup:'permit',field:'serviceNameEn',operator:'not equals',expected:'Senior Emirati Parking Permit'};
 if(/modify.*parking permit|amend.*parking permit/.test(s))return {lookup:'permit',field:'permitStatus',operator:'equals',expected:'Active'};
 return null;
}
function normalizeGuidance(text,entry){
 let g=String(entry.guidance||text);
 g=g.replace(/\{lookup\.\{([^}]+)\}\}/g,'{$1}').replace(/\{lookup\.([A-Za-z0-9.]+)\}/g,(_,p)=>`{${entry.lookup}.${p}}`);
 g=g.replace(/https?:\/\/[^\s)]+/gi,'{permit.paymentLink}');
 g=g.replace(/(?:PPOD|PODC|PSMCD)-X+/gi,'{permit.zhoApplicationId}');
 if(entry.field==='itcReferenceNumber')g=g.replace(/(?:2-)?X{4,}|\b\d+-X{4,}\b/gi,'{permit.itcReferenceNumber}').replace(/\b(?:ITC |Q-Mobility )?reference(?: number)?\s*[:#-]?\s*(?:\d[\w-]*|REF-[A-Z0-9-]+)/gi,'{permit.itcReferenceNumber}').replace(/(?:ITC|Q-Mobility) reference(?: number)?/gi,'{permit.itcReferenceNumber}');
 if(entry.field==='editCount')g=g.replace(/\b(?:3|three) times\b/gi,'{permit.editCount} times');
 if(entry.field==='address'&&entry.operator==='missing or empty')g=g.replace(/\{(?:pod\.)?address\}/gi,'address');
 const datePath=entry.field==='editCount'?'permit.nextEligibleDate':entry.field==='rejectedCount'?'pod.lastRejectionDate':entry.field==='appointment'?'pod.appointment':entry.lookup&&entry.field==='expiryDate'?`${entry.lookup}.expiryDate`:entry.lookup==='pod'?'pod.expiryDate':entry.lookup==='permit'?'permit.expiryDate':null;
 if(entry.field==='editCount'&&/\b\d{4}[/-]\d{1,2}[/-]\d{1,2}\b/.test(text)&&!/\{permit\.nextEligibleDate\}/.test(g)&&!/\b\d{4}[/-]\d{1,2}[/-]\d{1,2}\b/.test(g))g+=' Eligible again on {permit.nextEligibleDate}.';
 if(datePath)g=g.replace(/\b(?:\d{4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}[/-]\d{1,2}[/-]\d{4})\b/g,`{${datePath}}`);
 if(entry.field==='expiryDate')g=g.replace(/\{(?:lookup|permit|pod)\.expiryDate\}/g,`{${entry.lookup}.expiryDate}`);
 return g.slice(0,2000);
}
export function proposal(text,raw={},types=startingTypes){
 const s=text.toLowerCase(),hint=typeHint(text),cause=causeHints(text);
 const explicitZA=/assign[^.]{0,120}(?:zayed authority )?customer service|guide the customer[^.]{0,100}zayed authority/i.test(text);
 const explicitQ=/assign[^.]{0,100}q-mobility|route[^.]{0,100}q-mobility|pushed to q-mobility|handed to q-mobility/i.test(text);
 const explicitTech=/assign[^.]{0,100}tamm \/ api technical team|issue with the api response|api.*error|connectivity/i.test(text);
 let technical=cause?.technical===true;
 if(/there(?:'| i)s no technical issue/i.test(text))technical=false;
 const team=explicitTech?'TAMM / API technical team':explicitQ?'Q-Mobility':explicitZA?'Zayed Authority customer service':technical?'TAMM / API technical team':'Reply to the customer directly';
 let issueType=hint;
 if(!cause&&types.includes(raw.issueType)&&raw.issueType!=='Application status or payment')issueType=raw.issueType;
 if(/renewal of their permit|renewal service/.test(s))issueType='Renew permit';
 if(/q-mobility/.test(s)&&/document|locker/.test(s))issueType='View or download the document';
 let entry={resolution:text,issueType,technical,lookup:String(cause?.lookup||raw.lookup||''),field:String(cause?.field||raw.field||''),operator:String(cause?.operator||raw.operator||''),expected:String(cause?.expected??raw.expected??''),team,guidance:String(raw.guidance||text)};
 if(cause?.technical)entry={...entry,technical:true,lookup:'',field:'',operator:'',expected:''};
 if(!entry.technical&&!field(entry.lookup,entry.field)){
   // The model found no confirmed mapping. Keep the draft editable and visible as an unknown check.
   entry={...entry,lookup:'permit',field:'issuer',operator:'found',expected:''};
 }
 if(['found','not found','missing or empty','date before today','date after today'].includes(entry.operator))entry.expected='';
 if(entry.operator==='one of'&&/https?:|X{4,}|\d{4}[/-]\d/.test(entry.expected))entry.expected='';
 entry.guidance=normalizeGuidance(text,entry);
 return entry;
}
export function ollama(fetchImpl=fetch){const call=async(body,signal)=>{const response=await fetchImpl('http://127.0.0.1:11434/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:'qwen2.5:14b',stream:false,format:'json',messages:body}),signal});if(!response.ok)throw Error(`Local AI unavailable (${response.status})`);return trimJson((await response.json()).message?.content)};return {async breakdown(text,types,signal){const prompt=`Break down this resolution as JSON: {"issueType":"one type","technical":false,"lookup":"landing|permit|pod|vehicle","field":"exact field path","operator":"one listed comparison","expected":"comparison value or empty","team":"one fixed team","guidance":"customer guidance with {lookup.field} placeholders"}. Use an existing issue type before proposing a new one. If no lookup cause exists, technical=true. The resolution's dates/references are placeholders, not constants. Worked examples (invented): "Permit expires 2028/02/01; not eligible for renewal; assign to Zayed Authority customer service" => Renew permit, permit.expiryDate, date after today, ZA customer service, guidance "Expires {permit.expiryDate}". "Three vehicle changes already; assign to ZA customer service; try after 2028/05/01" => Amend permit / replace vehicle, permit.editCount, number at least 3, guidance "Eligible again on {permit.nextEligibleDate}". "Card sent to Q-Mobility for the document" => View or download the document, permit.itcReferenceNumber, found, Q-Mobility. "Application could not proceed; address missing" => Form rejected: details incomplete, pod.address, missing or empty, Reply to the customer directly. "Approved document opens blank page" => technical, View or download the document. Issue types: ${JSON.stringify(types)}. Teams: ${JSON.stringify(teams)}. Comparisons: ${JSON.stringify(operators)}. Field names and labels only: ${JSON.stringify(fields)}. Resolution: ${text}`;return proposal(text,await call([{role:'user',content:prompt}],signal),types)},async classify(issue,types,signal){const prompt=`Pick the single issue type for this ticket or "none". JSON {"issueType":"exact existing type or none"}. Existing types: ${JSON.stringify(types)}. Ticket: ${issue}`;const raw=await call([{role:'user',content:prompt}],signal);if(/blank page|download|cannot renew|can't renew/i.test(issue))return typeHint(issue);return types.includes(raw.issueType)?raw.issueType:raw.issueType==='none'?'none':typeHint(issue)}}}
