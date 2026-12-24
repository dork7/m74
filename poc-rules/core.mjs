import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { findPlate, missingPlateParts, plateParts, plateLabels } from './plate.mjs';
import { plateQuery } from './tamm-client.mjs';
import { extractionPrompt, extractionSchema } from './extract.mjs';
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
/** Identifiers written in a ticket. Plate parts come from findPlate; partial plates are kept so the agent can complete them. */
export function identifiers(issue){const text=String(issue||'');const m=text.match(/\b784[\s-]?\d{4}[\s-]?\d{7}\b|\b784\d{12}\b/);const app=text.match(/\b[A-Z]{2,8}-\d{6,12}\b/i);const plate=findPlate(text);return {emiratesId:m?.[0].replace(/[\s-]/g,'')||'',applicationId:app?.[0].toUpperCase()||'',...Object.fromEntries(plateParts.map(part=>[part,plate.values[part]||'']))};}
// Values typed in the form win over those found in the ticket; empty form fields keep the ticket's values.
export const mergeIds=(fromTicket,typed)=>({...fromTicket,...Object.fromEntries(Object.entries(typed&&typeof typed==='object'?typed:{}).filter(([key,value])=>key in fromTicket&&typeof value==='string'&&value.trim()).map(([key,value])=>[key,value.trim()]))});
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
const lookupLabels={landing:'TAMM permit landing page',permit:'TAMM permit request',pod:'TAMM PoD details',vehicle:'AD Police vehicle lookup'};
// Lookup errors that show the upstream service failed, as opposed to this machine's setup or network.
const upstreamFailures=['upstream-error','timeout'];
// The permit service can answer HTTP 200 with {success:false, error:{code, descEn}}. Only codes are used;
// the upstream message text is never shown or logged.
const notFoundCodes=[404,412];
const notFoundText=/not (?:found|registered)/i;
function answered(data){
 if(data?.success!==false)return {data};
 const error=data.error&&typeof data.error==='object'?data.error:{};
 const notFound=notFoundCodes.includes(Number(error.code))||notFoundText.test(String(error.descEn??''));
 return notFound?{data:{},notFound:true}:{error:'upstream-error'};
}
async function settleLookup(name,ids,call){
 if(name==='vehicle'&&!plateQuery(ids))return {skipped:`no complete plate in the ticket (missing or invalid: ${missingPlateParts(ids).map(part=>plateLabels[part]).join(', ')})`};
 try{return answered(await call())}catch(error){return error?.code==='not-found'?{data:{},notFound:true}:{error:error?.code||'lookup-failed'}}
}
/** Runs each lookup at most once per ticket and remembers every result for the UI. */
function lookupRunner(client,ids){
 const calls={landing:()=>client.landingPage(ids.emiratesId),permit:()=>client.permitRequest(ids.applicationId,false),pod:()=>client.podDetails(ids.emiratesId),vehicle:()=>client.vehicleRegistration(plateQuery(ids))};
 const results=new Map();
 const run=name=>{if(!results.has(name))results.set(name,settleLookup(name,ids,calls[name]));return results.get(name)};
 const summary=plan=>Promise.all([...plan].map(async([name,why])=>({lookup:name,label:lookupLabels[name],why,...(results.has(name)?describeLookup(name,await results.get(name)):{ran:false,outcome:'Not run: an earlier check confirmed the cause'})})));
 return {run,summary};
}
function vehicleFacts(data){const plate=valuesAt(data,'plateNumber'),status=valuesAt(data,'registrationStatus');return {found:plate.length>0||status.length>0,status:status[0]==null?'':String(status[0]),expiry:valuesAt(data,'expiryDate')[0]??''}}
function describeLookup(name,result){
 if(result.skipped)return {ran:false,outcome:`Not run: ${result.skipped}`};
 if(result.error)return {ran:true,outcome:`Failed: ${result.error}`};
 if(result.notFound)return {ran:true,outcome:'Answered: no record found'};
 if(name!=='vehicle')return {ran:true,outcome:'Answered'};
 const v=vehicleFacts(result.data);
 return {ran:true,outcome:v.found?`Answered: vehicle found${v.status?`, registration status ${v.status}`:''}`:'Answered without vehicle details'};
}
/** Whether the AD Police lookup confirms a connection/service failure: ✔ confirmed, ✘ not reproduced, ? cannot tell. */
export function vehicleVerification(result){
 if(result.skipped)return {status:'?',text:`Cannot confirm: AD Police vehicle lookup not run, ${result.skipped}.`};
 if(result.error)return upstreamFailures.includes(result.error)
  ?{status:'✔',text:`Confirmed: the AD Police vehicle lookup failed (${result.error}), so the service error the customer reports is reproduced.`}
  :{status:'?',text:`Cannot confirm: the AD Police vehicle lookup failed on this side (${result.error}).`};
 if(result.notFound)return {status:'✘',text:'Not a connection error: AD Police answered and has no vehicle for this plate. Check the plate details with the customer.'};
 const v=vehicleFacts(result.data);
 if(!v.found)return {status:'?',text:'Cannot confirm: AD Police answered without vehicle details.'};
 return {status:'✘',text:`Not reproduced: AD Police answered and the vehicle was found${v.status?` (registration status ${v.status}${v.expiry?`, expires ${v.expiry}`:''})`:''}. The connection error did not occur now.`};
}
function checkVerdict(entry,result,now){
 if(result.skipped)return {status:'?',reason:`Lookup not run: ${result.skipped}`};
 if(result.error)return {status:'?',reason:`Lookup failed: ${result.error}`};
 return evaluate(entry,result.data,now);
}
/** Why each lookup is needed: the playbook's cause checks, and a plate (or a plate question) in the ticket for AD Police. Code decides; the model never calls a lookup. */
export function planLookups({checks,ids,about=[]}){
 const plan=new Map(),add=(name,why)=>plan.set(name,[...(plan.get(name)||[]),why]);
 for(const e of checks)if(!field(e.lookup,e.field)?.unconfirmed)add(e.lookup,`playbook check ${e.lookup}.${e.field}`);
 if(ids.plateNumber)add('vehicle','the ticket gives a plate number');
 else if(plateParts.some(part=>ids[part]||about.includes(part)))add('vehicle','the ticket is about a vehicle plate');
 return new Map([...plan].map(([name,why])=>[name,[...new Set(why)].join('; ')]));
}
export async function triage({issueType,entries,ids,client,about=[],now=new Date()}){
 const playbook=entries.filter(e=>e.issueType===issueType).sort((a,b)=>a.position-b.position);const checks=playbook.filter(e=>!e.technical),technical=playbook.filter(e=>e.technical);
 const plan=planLookups({checks,ids,about}),runner=lookupRunner(client,ids),trace=[];let matched=null;
 for(const entry of checks){
   const meta=field(entry.lookup,entry.field);if(meta?.unconfirmed){trace.push({entry,status:'?',reason:'Field shape is unconfirmed'});continue}
   const result=await runner.run(entry.lookup);const verdict=checkVerdict(entry,result,now);trace.push({entry,...verdict});
   if(verdict.status==='✔'){matched={entry,meta,verdict,result};break}
 }
 const verification=plan.has('vehicle')?vehicleVerification(await runner.run('vehicle')):null;const lookups=await runner.summary(plan);
 if(matched){const {entry,meta,verdict,result}=matched;return {issueType,outcome:'cause',cause:`${meta.label}: ${verdict.value||entry.operator}`,team:entry.team,guidance:fillGuidance(entry.guidance,{[entry.lookup]:result.data}),trace,technical:[],verification,lookups};}
 return {issueType,outcome:'technical',cause:'No data cause found',team:'TAMM / API technical team',guidance:'Technical issue: escalate to TAMM / API technical team',trace,technical:technical.map(e=>({resolution:e.resolution,guidance:e.guidance,team:e.team})),verification,lookups};
}
// A field must measure the stated cause. These are field meanings, not resolution templates.
const fieldMeaning = {
 'landing.zhoApplicationId': /\blink(?:ed)?\b|\b(?:no|missing|absent|without|lack)\b.{0,45}\bpermit\b|don't have.{0,45}permit|do not have.{0,45}permit|permit record|application number/i,
 'permit.expiryDate': /expir|valid|renew|window|ends? (?:on|in)|due date|in force/i,
 'pod.expiryDate': /expir|valid|renew|window|in force|due date|premature/i,
 'vehicle.expiryDate': /expir|valid|registration date/i,
 'permit.editCount': /replac|swap|chang|modif|edit|quota|limit/i,
 'permit.permitStatus': /status|active|approved|issued|live permit/i,
 'permit.applicationStatus': /status|state|payment|fee|settlement|submitted|declined|rejected|awaiting/i,
 'permit.itcReferenceNumber': /reference|handoff|transfer|pushed|sent to q.mobility|digital locker/i,
 'permit.issuer': /issu(?:ed|er)|authority|belongs to|originat/i,
 'permit.paymentLink': /(?:payment|checkout) (?:link|url|page)|https?:\/\//i,
 'permit.serviceNameEn': /service|special medical|senior emirati/i,
 'pod.podCardNo': /card|credential|card number|document/i,
 'pod.cardStatus': /card status|active card|card approved|card valid/i,
 'pod.podType': /card type|disability type/i,
 'pod.applicationReference': /reference|application number/i,
 'pod.lastRejectionDate': /last rejection|last declined|reapply date|six months/i,
 'permit.isRenewable': /renew|eligible/i,
 'permit.isRequestOpen': /open request|in progress/i,
 'vehicle.registrationStatus': /registration status|registered|active registration/i,
 'pod.rejectedCount': /reject|declin|attempt|request count/i,
 'pod.appointment': /appointment|booking|slot/i,
 'pod.address': /address|location|residen/i,
 'pod.mobile': /mobile|phone|contact|telephone/i,
 'pod.email': /email|contact/i,
 'vehicle.plateNumber': /plate|registration|vehicle|car/i,
 'vehicle.plateKindCode': /plate|category|registration type/i,
 'vehicle.trafficNumber': /traffic|profile number/i,
};
function relatedField(lookup,path,text){
 const known=field(lookup,path);if(!known)return false;
 const meaning=fieldMeaning[`${lookup}.${path}`];
 if(meaning&&!meaning.test(text))return false;
 if(path==='issuer'&&!/issu(?:ed|er)|authority|belongs to|originat/i.test(text))return false;
 if(path==='paymentLink'&&!/(?:link|url|page|checkout)|https?:\/\//i.test(text))return false;
 if(lookup==='pod'&&path==='expiryDate'&&!/pod|card|credential|disability/i.test(text))return false;
 if(lookup==='permit'&&path==='expiryDate'&&/pod|card|credential/i.test(text)&&!/permit|parking/i.test(text))return false;
 return true;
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
 const namedZA=/\b(?:za|zayed authority)\b.{0,65}\b(?:customer (?:service|care)|care)\b|\b(?:customer (?:service|care)|care)\b.{0,65}\b(?:za|zayed authority)\b/i.test(text);
 const namedQ=/q[ -]?mobility/i.test(text);
 const namedTech=/\b(?:tamm|api)\b.{0,45}\b(?:team|technical|support)\b|\b(?:team|technical|support)\b.{0,45}\b(?:tamm|api)\b/i.test(text);
 const explicitNoTech=/no technical issue|no problem on the system side|no system (?:issue|problem)/i.test(text);
 let lookup=String(raw.lookup||'').toLowerCase().trim();
 let path=String(raw.field||raw.path||'').trim();
 if(!lookup&&/^(landing|permit|pod|vehicle)\./.test(path))lookup=path.split('.')[0];
 if(path.startsWith(`${lookup}.`))path=path.slice(lookup.length+1);
 let operator=String(raw.operator||'').toLowerCase().trim();
 let technical=Boolean(raw.technical);
 if(explicitNoTech)technical=false;
 if(!explicitNoTech&&/blank (?:white )?page|never (?:finishes? )?load|loading forever|api response|connectivity|server error/i.test(text)&&!relatedField(lookup,path,text))technical=true;
 if(!technical&&!relatedField(lookup,path,text)){lookup='';path='';operator='';}
 if(!technical&&!operators.includes(operator))operator='';
 if(namedTech&&!lookup)technical=true;
 if(technical){lookup='';path='';operator='';}
 const team=namedZA?'Zayed Authority customer service':namedQ?'Q-Mobility':namedTech||technical?'TAMM / API technical team':'Reply to the customer directly';
 const issueType=types.includes(raw.issueType)?raw.issueType:String(raw.issueType||'').trim().slice(0,80);
 let entry={resolution:text,issueType,technical,lookup,field:path,operator,expected:String(raw.expected||''),team,guidance:String(raw.guidance||text)};
 if(technical||['found','not found','missing or empty','date before today','date after today'].includes(operator))entry.expected='';
 if(/https?:|X{4,}|\d{4}[/-]\d/.test(entry.expected)&&!['number at least','number at most','count at least'].includes(operator))entry.expected='';
 entry.guidance=normalizeGuidance(text,entry);
 return entry;
}
export function ollama(fetchImpl=fetch){
 const call=async(body,signal,format='json')=>{let last;for(let attempt=0;attempt<2;attempt++){const response=await fetchImpl('http://127.0.0.1:11434/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:'qwen2.5:14b',stream:false,format,options:{temperature:0,num_predict:1200},messages:body}),signal});if(!response.ok)throw Error(`Local AI unavailable (${response.status})`);try{return trimJson((await response.json()).message?.content)}catch(error){last=error}}throw last};
 const examples=[
  {resolution:'The permit stays valid through next summer, so renewal is too early. Send to ZA customer care.',issueType:'Renew permit',lookup:'permit',field:'expiryDate',operator:'date after today',team:'Zayed Authority customer service'},
  {resolution:'All three vehicle swaps for this year have been used. Ask ZA customer service to explain.',issueType:'Amend permit / replace vehicle',lookup:'permit',field:'editCount',operator:'number at least',expected:'3'},
  {resolution:'There is no linked parking permit for this ID; assist with a new application.',issueType:'Apply for a new permit',lookup:'landing',field:'zhoApplicationId',operator:'not found'},
  {resolution:'The PoD card remains current, so a replacement card is premature.',issueType:'PoD card: apply or renew',lookup:'pod',field:'expiryDate',operator:'date after today'},
  {resolution:'The request is awaiting its fee; ask the applicant to complete payment.',issueType:'Application status or payment',lookup:'permit',field:'applicationStatus',operator:'equals',expected:'Pending payment'},
  {resolution:'A handoff reference exists for the document sent to Q-Mobility.',issueType:'View or download the document',lookup:'permit',field:'itcReferenceNumber',operator:'found',team:'Q-Mobility'},
  {resolution:'The police registration has no matching plate; request the registration card.',issueType:'Add or verify a vehicle',lookup:'vehicle',field:'plateNumber',operator:'not found'},
  {resolution:'The form has no address, so ask the applicant to add it.',issueType:'Form rejected: details incomplete',lookup:'pod',field:'address',operator:'missing or empty'},
  {resolution:'Five disability card requests were rejected; another application must wait.',issueType:'PoD card: apply or renew',lookup:'pod',field:'rejectedCount',operator:'number at least',expected:'5'},
  {resolution:'A disability card already exists and can be viewed in My Documents.',issueType:'PoD card: apply or renew',lookup:'pod',field:'podCardNo',operator:'found'},
  {resolution:'Their disability parking permit is not linked to this identity; use the beneficiary identity.',issueType:'Amend permit / replace vehicle',lookup:'landing',field:'zhoApplicationId',operator:'not found'},
  {resolution:'This is the wrong permit service; choose the senior parking service instead.',issueType:'Apply for a new permit',lookup:'permit',field:'serviceNameEn',operator:'not equals',expected:'Senior parking service'},
  {resolution:'The disability application has already been submitted with a reference.',issueType:'PoD card: apply or renew',lookup:'permit',field:'applicationStatus',operator:'equals',expected:'Submitted'},
  {resolution:'The document page never finishes loading; send to the TAMM technical team.',issueType:'View or download the document',technical:true,team:'TAMM / API technical team'}
 ];
 return {
  async breakdown(text,types,signal){
   const prompt=`You are classifying ONE customer-service resolution. Read its causal statement and action. Return one JSON object with keys issueType, technical (boolean), lookup, field, operator, expected, team, guidance, causeText (copy an exact short excerpt that states the data cause). Use exactly one existing issue type and one field from the catalogue when a data cause exists. A check must measure the cause, not merely be a field in the same service: permit expiry uses expiryDate, a vehicle-change quota uses editCount, a payment state uses applicationStatus, issuer only means who issued a permit, and paymentLink only means a URL. If the cause has no available field, return lookup, field, operator empty and technical false for human review. Technical is true only for an actual page, API, or connectivity failure without a data cause; saying there is NO technical issue means false. Keep number thresholds in expected; leave expected empty for found/not found and date comparisons. Dates, references and URLs in guidance become {lookup.field} placeholders. Team is one of the fixed options; explicit named team wins, otherwise reply directly.\nIssue types: ${JSON.stringify(types)}\nTeams: ${JSON.stringify(teams)}\nComparisons: ${JSON.stringify(operators)}\nField catalogue (names and labels only): ${JSON.stringify(fields)}\nInvented examples: ${JSON.stringify(examples)}\nResolution: ${text}`;
   const first=await call([{role:'user',content:prompt}],signal);
   const preliminary=proposal(text,first,types);
   if(preliminary.technical)return preliminary;
   const menu=Object.entries(fields).flatMap(([lookup,items])=>items.map(({path,label,type})=>`${lookup}.${path} — ${label} (${type})`));
   const focus=`Choose the ONE field that directly proves the causal fact in this resolution. Ignore references, dates and URLs that are merely examples or reply details. A rejected or pending application needs applicationStatus, not its reference; a count of rejected requests needs rejectedCount, not the last rejection date. Return JSON {"lookup":"landing|permit|pod|vehicle or empty","field":"exact path or empty","operator":"listed comparison or empty","expected":"threshold/status only, otherwise empty"}. If no field measures the cause, return empty strings.\nResolution: ${text}\nCausal phrase from first read (must be an exact excerpt): ${String(first.causeText||'')}\nFirst candidate: ${first.lookup}.${first.field}\nField choices: ${JSON.stringify(menu)}\nComparisons: ${JSON.stringify(operators)}`;
   const chosen=await call([{role:'user',content:focus}],signal);
   const normalize=x=>{let lookup=String(x.lookup||'').toLowerCase(),path=String(x.field||'');if(!lookup&&/^(landing|permit|pod|vehicle)\./.test(path))lookup=path.split('.')[0];if(path.startsWith(`${lookup}.`))path=path.slice(lookup.length+1);return {...x,lookup,field:path}};
   const options=[normalize(first),normalize(chosen)];
   const quotedCause=String(first.causeText||'').trim();
   const cause=quotedCause&&text.toLowerCase().includes(quotedCause.toLowerCase())?quotedCause:'';
   let selected;
   if(!/no (?:specific )?data cause/i.test(quotedCause)){
     selected=options.find(x=>relatedField(x.lookup,x.field,cause||text));
     if(!selected&&cause){const plausible=Object.entries(fields).flatMap(([lookup,items])=>items.map(item=>({lookup,field:item.path}))).filter(x=>relatedField(x.lookup,x.field,cause));if(plausible.length===1)selected={...plausible[0],operator:chosen.operator||first.operator,expected:chosen.expected||first.expected};}
     if(!selected){selected=options.find(x=>relatedField(x.lookup,x.field,text));}
   }
   return proposal(text,{...first,lookup:selected?.lookup||'',field:selected?.field||'',operator:selected?.operator||'',expected:selected?.expected||''},types);
  },
  /** Identifiers the ticket states, in the strict extraction schema; readTicket grounds them in the text. */
  extract:(issue,signal)=>call([{role:'user',content:extractionPrompt(issue)}],signal,extractionSchema),
  async classify(issue,types,signal){const raw=await call([{role:'user',content:`Choose one existing issue type or none. Return JSON {"issueType":"exact type or none"}. Types: ${JSON.stringify(types)}. Ticket: ${issue}`}],signal);return types.includes(raw.issueType)?raw.issueType:'none'}
 };
}
