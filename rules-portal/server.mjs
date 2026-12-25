import { createServer } from 'node:http';
import { readFileSync, statSync, mkdirSync } from 'node:fs';
import { join, resolve, extname } from 'node:path';
import { loadEnvFile,createTammClient,readTammConfig } from '../poc-rules/tamm-client.mjs';
import { createStore } from './store.mjs';
import { createCatalog } from './catalog.mjs';
import { runApi,publicRecord } from './lookups.mjs';
import { checkTicket } from './check.mjs';
import { apis,apiById,runFacts,responseTree } from './apis.mjs';
import { loadResolutions,promptFields,buildPrompt,askModel,validateSuggestions,suggestErrorMessages,defaultIssueTypes } from './suggest.mjs';
import { seedRules } from './store.mjs';
import { checkDescription,knownFactList,buildDescribePrompt,validateDescribed,plainOutput } from './describe.mjs';
import { evaluate,builtInRules,isBuiltInRuleId } from './engine.mjs';
import { createMockClient, scenarioList } from './mock-data.mjs';
import { addSampleRules } from './sample-rules.mjs';
// RULES_PORTAL_PORT and RULES_PORTAL_DATA_DIR let the Playwright run use its own server and a throwaway rules store.
const defaultPort=5190,port=Number(process.env.RULES_PORTAL_PORT)||defaultPort;
const root=resolve(import.meta.dirname,'..'),data=process.env.RULES_PORTAL_DATA_DIR||join(import.meta.dirname,'.local-data'),publicDir=join(import.meta.dirname,'public');
loadEnvFile(root);const store=createStore(data),realCatalog=createCatalog(data),realClient=createTammClient(readTammConfig());
// Mock data mode answers lookups from invented customers (mock-data.mjs); its learned fields are kept apart from real ones.
const mockDir=join(data,'mock');mkdirSync(mockDir,{recursive:true});
const mockClient=createMockClient(),mockCatalog=createCatalog(mockDir);
let mockMode=process.env.RULES_PORTAL_MOCK==='1';
const client=()=>mockMode?mockClient:realClient,catalog=()=>mockMode?mockCatalog:realCatalog,mode=()=>mockMode?'mock':'real';
function json(res,status,body){res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(body));}
async function readBody(req){let body='';for await(const chunk of req){body+=chunk;if(body.length>100000)throw new Error('Request too large');}return JSON.parse(body||'{}');}
/** Checks a ticket against the given rules (default: every saved rule) with the current mode's client. */
export function check(ticket,rules=store.all(),onEvent=()=>{}){return checkTicket(ticket,{rules,client:client(),catalog:catalog(),mode:mode(),onEvent});}
class InputError extends Error{}
const builtInLocked='This rule is built in and cannot be changed or deleted.';
async function runOne(apiId,input){
 const api=apiById.get(apiId);if(!api)throw new InputError('Choose an API.');
 let run;try{run=await runApi(apiId,input,client());}catch(e){throw new InputError(e.message);}
 const {facts,sources}=runFacts(apiId,run.records,input);catalog().learn(facts);
 const factSources=Object.fromEntries(Object.entries(sources).map(([fact,source])=>[fact,{source}]));
 const main=run.records[0];
 return {mode:mode(),api:apiId,calls:run.records.map(publicRecord),skipped:run.skipped,tree:main?responseTree(main):null,derived:api.derived.filter(f=>f in facts).map(fact=>({fact,value:facts[fact],source:sources[fact]})),facts,factSources};
}
function issueTypes(resolutions){return [...new Set([...defaultIssueTypes,...store.all().map(r=>r.issueType),...resolutions.map(r=>r.issueType)].filter(t=>t&&t!=='any'))];}
async function suggest({api:apiId,fields}){
 const api=apiById.get(apiId);if(!api)throw new InputError('Choose an API.');
 const sent=promptFields(fields);if(!sent.length)throw new InputError('Run the API first so there are fields to suggest from.');
 const resolutions=await loadResolutions(root),types=issueTypes(resolutions),rules=store.all();
 const prompt=buildPrompt({api,fields:sent,issueTypes:types,resolutions,seedRules:rules.length?rules:seedRules});
 const started=performance.now();let output;
 try{output=await askModel(prompt);}catch(e){throw new InputError(suggestErrorMessages[e.message]??'The local model could not be reached.');}
 const knownFacts=new Set([...catalog().all().map(f=>f.fact),...sent.map(f=>f.fact),...rules.flatMap(r=>(r.conditions||[]).map(c=>c.fact))]);
 return {...validateSuggestions(output,{knownFacts,issueTypes:types}),ms:Math.round(performance.now()-started),library:resolutions.length?`${resolutions.length} saved resolutions`:'seed rules (no resolutions database found)'};
}
async function describe({description,api:apiId,facts}){
 let text;try{text=checkDescription(description);}catch(e){throw new InputError(e.message);}
 const api=apiById.get(apiId)??null,known=knownFactList(facts&&typeof facts==='object'?facts:{},catalog().all());
 const resolutions=await loadResolutions(root),types=issueTypes(resolutions);
 const started=performance.now();let output;
 try{output=await askModel(buildDescribePrompt({description:text,api,facts:known,issueTypes:types}));}catch(e){throw new InputError(suggestErrorMessages[e.message]??'The local model could not be reached.');}
 const plain=plainOutput(output);
 return {...validateDescribed(plain,{description:text,facts:known,issueTypes:types}),output:plain,ms:Math.round(performance.now()-started)};
}
/** Re-validates a described rule after the owner answered questions; no model call. */
function recheckDescribed({description,output,facts,confirmed}){
 let text;try{text=checkDescription(description);}catch(e){throw new InputError(e.message);}
 const known=knownFactList(facts&&typeof facts==='object'?facts:{},catalog().all());
 return validateDescribed(output&&typeof output==='object'?output:{},{description:text,facts:known,issueTypes:issueTypes([]),confirmed:confirmed&&typeof confirmed==='object'?confirmed:{}});
}
/**
 * Saves a described rule only after the server itself re-fetches the ticket, re-checks the interpretation and
 * previews it: open clarifications or missing evidence block the save, so no guessed mapping is stored.
 */
async function saveDescribed({description,output,confirmed,ticket,id}){
 let text;try{text=checkDescription(description);}catch(e){throw new InputError(e.message);}
 const example=String(ticket??'').trim();if(!example)throw new InputError('Fetch a ticket before saving this rule.');
 const existing=id?store.all().find(rule=>rule.id===id):null;if(id&&!existing)throw new InputError('The rule to edit could not be found.');
 const live=await check(example),known=knownFactList(live.facts,catalog().all());
 const review=validateDescribed(plainOutput(output,{keepConfirmed:true}),{description:text,facts:known,issueTypes:issueTypes([]),confirmed:confirmed&&typeof confirmed==='object'?confirmed:{}});
 if(review.questions.length||!review.rule.conditions.length||!review.rule.team)throw new InputError('Answer every clarification and review the interpretation before saving.');
 const sources=Object.fromEntries(Object.entries(live.factSources).map(([key,value])=>[key,value.source]));
 const preview=evaluate([{...review.rule,id:'preview',order:1}],live.read.issueType,live.facts,sources).results[0];
 if(!preview||preview.status==='could-not-check')throw new InputError('The live preview is missing evidence for part of this rule. Preview it on a ticket that has that data.');
 const rule=store.upsert({...review.rule,id:existing?.id,order:existing?.order??Math.max(0,...store.all().map(r=>Number(r.order)||0))+1,enabled:existing?.enabled??true});
 return {rule,preview};
}
const server=createServer(async(req,res)=>{try{
 const url=new URL(req.url,`http://127.0.0.1:${port}`),path=url.pathname;
 if(req.method==='GET'&&path==='/api/rules')return json(res,200,{rules:store.all(),builtIn:builtInRules});
 if(req.method==='GET'&&path==='/api/mode')return json(res,200,{mode:mode()});
 if(req.method==='POST'&&path==='/api/mode'){const {mode:next}=await readBody(req);if(next!=='mock'&&next!=='real')return json(res,400,{error:'Mode must be mock or real'});mockMode=next==='mock';return json(res,200,{mode:mode()});}
 if(req.method==='GET'&&path==='/api/mock/scenarios')return json(res,200,{scenarios:scenarioList()});
 if(req.method==='POST'&&path==='/api/rules/samples'){const {added,skipped}=addSampleRules(store);return json(res,200,{added:added.map(r=>r.name),skipped,rules:store.all()});}
 if(req.method==='GET'&&path==='/api/facts/catalog')return json(res,200,catalog().all());
 if(req.method==='POST'&&path==='/api/rules'){const {rule}=await readBody(req);if(!rule||typeof rule!=='object')return json(res,400,{error:'Rule required'});if(isBuiltInRuleId(rule.id))return json(res,400,{error:builtInLocked});return json(res,200,{rule:store.upsert(rule)});}
 if(req.method==='POST'&&path==='/api/rules/order'){const {ids}=await readBody(req);if(!Array.isArray(ids))return json(res,400,{error:'ids required'});store.reorder(ids);return json(res,200,{rules:store.all()});}
 if(req.method==='DELETE'&&path.startsWith('/api/rules/')){if(isBuiltInRuleId(decodeURIComponent(path.slice('/api/rules/'.length))))return json(res,400,{error:builtInLocked});store.remove(decodeURIComponent(path.slice('/api/rules/'.length)));return json(res,200,{ok:true});}
 if(req.method==='GET'&&path==='/api/apis')return json(res,200,{apis:apis.map(a=>({...a,facts:catalog().all().filter(f=>f.fact.startsWith(`${a.prefix}.`))}))});
 if(req.method==='POST'&&path==='/api/apis/run'){const body=await readBody(req);return json(res,200,await runOne(body.api,body.input));}
 if(req.method==='POST'&&path==='/api/describe/check'){const body=await readBody(req);return json(res,200,recheckDescribed(body));}
 if(req.method==='POST'&&path==='/api/describe'){const body=await readBody(req);return json(res,200,await describe(body));}
 if(req.method==='POST'&&path==='/api/describe/save'){const body=await readBody(req);return json(res,200,await saveDescribed(body));}
 if(req.method==='POST'&&path==='/api/suggest'){const body=await readBody(req);return json(res,200,await suggest(body));}
 if(req.method==='POST'&&path==='/api/rules/evaluate'){const {rule,facts,issueType:actualIssueType}=await readBody(req);if(!rule||typeof rule!=='object'||!facts||typeof facts!=='object')return json(res,400,{error:'Rule and facts required'});const sources=Object.fromEntries(Object.keys(facts).map(k=>[k,null]));return json(res,200,evaluate([{...rule,enabled:true,order:1}],actualIssueType??rule.issueType,facts,sources));}
 if(req.method==='POST'&&(path==='/api/check'||path==='/api/rules/test')){
  const body=await readBody(req);if(typeof body.ticket!=='string'||!body.ticket.trim())return json(res,400,{error:'Ticket required'});
  const rules=path.endsWith('/test')?[body.rule]:store.all();if(!rules.every(x=>x&&typeof x==='object'))return json(res,400,{error:'Rule required'});
  if(url.searchParams.get('stream')==='1'){res.writeHead(200,{'content-type':'application/x-ndjson; charset=utf-8','cache-control':'no-store'});const emit=x=>res.write(JSON.stringify(x)+'\n');const result=await check(body.ticket,rules,emit);emit({type:'complete',result});res.end();return;}
  return json(res,200,await check(body.ticket,rules));
 }
 if(req.method==='GET'&&!path.startsWith('/api/')){const target=resolve(publicDir,`.${path==='/'?'/index.html':path}`);if(target!==publicDir&&!target.startsWith(publicDir+'/'))return json(res,403,{error:'Forbidden'});try{if(!statSync(target).isFile())throw 0;const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'}[extname(target)]||'application/octet-stream';res.writeHead(200,{'content-type':`${mime}; charset=utf-8`});res.end(readFileSync(target));return;}catch{}}
 return json(res,404,{error:'Not found'});
 }catch(e){return json(res,e instanceof InputError?400:500,{error:e instanceof InputError?e.message:'Server error'});}});
if(import.meta.url===`file://${process.argv[1]}`)server.listen(port,'127.0.0.1',()=>console.log(`Rules portal: http://127.0.0.1:${port} (${mockMode?'MOCK DATA':'real TAMM dev APIs'})`));
export {server};
