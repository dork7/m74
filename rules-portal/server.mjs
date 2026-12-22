import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve, extname } from 'node:path';
import { loadEnvFile,createTammClient,readTammConfig } from '../poc-rules/tamm-client.mjs';
import { createStore } from './store.mjs';
import { createCatalog } from './catalog.mjs';
import { runLookups,issueType,publicRecord } from './lookups.mjs';
import { buildFacts } from './facts.mjs';
import { evaluate } from './engine.mjs';
const root=resolve(import.meta.dirname,'..'),data=join(import.meta.dirname,'.local-data'),publicDir=join(import.meta.dirname,'public');
loadEnvFile(root);const store=createStore(data),catalog=createCatalog(data),client=createTammClient(readTammConfig());
function json(res,status,body){res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(body));}
async function readBody(req){let body='';for await(const chunk of req){body+=chunk;if(body.length>100000)throw new Error('Request too large');}return JSON.parse(body||'{}');}
export async function check(ticket,rules=store.all(),onEvent=()=>{}){
 const read={issueType:issueType(ticket),identifiers:null};
 const lookup=await runLookups(ticket,client,{onEvent});read.identifiers=lookup.identifiers;
 const {facts,sources}=buildFacts({applicationId:lookup.identifiers.applicationId,records:lookup.records});catalog.learn(facts);
 const factSources=Object.fromEntries(Object.entries(sources).map(([fact,source])=>[fact,{source}]));onEvent({type:'facts',facts,sources:factSources});
 const {results,match}=evaluate(rules,read.issueType,facts,sources);onEvent({type:'results',results,match});
 return {read,lookups:lookup.records.map(publicRecord),skipped:lookup.skipped,facts,factSources,results,match};
}
const server=createServer(async(req,res)=>{try{
 const url=new URL(req.url,'http://127.0.0.1:5190'),path=url.pathname;
 if(req.method==='GET'&&path==='/api/rules')return json(res,200,{rules:store.all()});
 if(req.method==='GET'&&path==='/api/facts/catalog')return json(res,200,catalog.all());
 if(req.method==='POST'&&path==='/api/rules'){const {rule}=await readBody(req);if(!rule||typeof rule!=='object')return json(res,400,{error:'Rule required'});return json(res,200,{rule:store.upsert(rule)});}
 if(req.method==='POST'&&path==='/api/rules/order'){const {ids}=await readBody(req);if(!Array.isArray(ids))return json(res,400,{error:'ids required'});store.reorder(ids);return json(res,200,{rules:store.all()});}
 if(req.method==='DELETE'&&path.startsWith('/api/rules/')){store.remove(decodeURIComponent(path.slice('/api/rules/'.length)));return json(res,200,{ok:true});}
 if(req.method==='POST'&&(path==='/api/check'||path==='/api/rules/test')){
  const body=await readBody(req);if(typeof body.ticket!=='string'||!body.ticket.trim())return json(res,400,{error:'Ticket required'});
  const rules=path.endsWith('/test')?[body.rule]:store.all();if(!rules.every(x=>x&&typeof x==='object'))return json(res,400,{error:'Rule required'});
  if(url.searchParams.get('stream')==='1'){res.writeHead(200,{'content-type':'application/x-ndjson; charset=utf-8','cache-control':'no-store'});const emit=x=>res.write(JSON.stringify(x)+'\n');const result=await check(body.ticket,rules,emit);emit({type:'complete',result});res.end();return;}
  return json(res,200,await check(body.ticket,rules));
 }
 if(req.method==='GET'&&!path.startsWith('/api/')){const target=resolve(publicDir,`.${path==='/'?'/index.html':path}`);if(target!==publicDir&&!target.startsWith(publicDir+'/'))return json(res,403,{error:'Forbidden'});try{if(!statSync(target).isFile())throw 0;const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'}[extname(target)]||'application/octet-stream';res.writeHead(200,{'content-type':`${mime}; charset=utf-8`});res.end(readFileSync(target));return;}catch{}}
 return json(res,404,{error:'Not found'});
 }catch(e){return json(res,500,{error:e.message||'Server error'});}});
if(import.meta.url===`file://${process.argv[1]}`)server.listen(5190,'127.0.0.1',()=>console.log('Rules portal: http://127.0.0.1:5190'));
export {server};
