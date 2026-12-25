import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseEnv } from 'node:util';
import { openAuthStore } from './auth-store.mjs';
import { createTammClient, readTammConfig } from './tamm-client.mjs';
import { createEnvironmentClients, startingEnvironment } from '../src/server/tamm-environments.mjs';
import { readTicket } from './extract.mjs';
import { openStore, ollama, mergeIds, triage, normalizeEntry, startingTypes, teams, operators, fields } from './core.mjs';
const root=resolve(import.meta.dirname,'..'),data=join(import.meta.dirname,'.local-data');mkdirSync(data,{recursive:true});
try{for(const [k,v] of Object.entries(parseEnv(readFileSync(join(root,'.env'),'utf8'))))if(!(k in process.env))process.env[k]=v;}catch{}
const auth=openAuthStore(join(data,'users.sqlite'));await auth.ensureDefaultAdmin(process.env.POC_ADMIN_PASSWORD);
const store=openStore(join(data,'playbooks.sqlite')),ai=ollama(),environment=startingEnvironment(process.env.TAMM_ENV);
// TAMM_ENV=production points lookups at production (.env.production); default staging (.env.staging, else .env).
const client=createEnvironmentClients({root,readConfig:readTammConfig,createClient:createTammClient}).clientFor(environment);
const maxTicketLength=10000;
const types=()=>[...new Set([...startingTypes,...store.all().map(e=>e.issueType)])];
const cookie=req=>/(?:^|; )poc_session=([^;]+)/.exec(req.headers.cookie||'')?.[1]||'';
function send(res,status,value,headers={}){if(res.destroyed)return;res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(value));}
async function body(req){let text='';for await(const chunk of req){text+=chunk;if(text.length>100000)throw Error('Request too large')}return JSON.parse(text||'{}')}
const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;
 if(req.method==='GET'&&['/','/app.js'].includes(path)){res.writeHead(200,{'Content-Type':path==='/'?'text/html; charset=utf-8':'text/javascript; charset=utf-8','Cache-Control':'no-store'});res.end(readFileSync(new URL(path==='/'?'./index.html':'./app.js',import.meta.url)));return}
 if(req.method==='POST'&&path==='/api/login'){const x=await body(req),result=await auth.signIn(x.username,x.password);return result.error?send(res,401,{error:'Invalid sign-in'}):send(res,200,{user:result.user},{'Set-Cookie':`poc_session=${result.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`})}
 const token=cookie(req),user=auth.sessionUser(token);if(!user)return send(res,401,{error:'Sign in first'});
 if(req.method==='POST'&&path==='/api/logout'){auth.signOut(token);return send(res,200,{}, {'Set-Cookie':'poc_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'})}
 if(req.method==='GET'&&path==='/api/state')return send(res,200,{user,entries:store.all(),types:types(),teams,operators,fields,users:user.role==='admin'?auth.list():[]});
 if(req.method==='POST'&&path==='/api/users'){if(user.role!=='admin')return send(res,403,{error:'Admin only'});const result=await auth.createUser(await body(req),user.username);return send(res,result.error?400:200,result)}
 if(req.method==='POST'&&path==='/api/breakdown'){const x=await body(req);if(typeof x.text!=='string'||!x.text.trim()||x.text.length>10000)return send(res,400,{error:'Enter a resolution'});return send(res,200,await ai.breakdown(x.text,types()))}
 if(req.method==='POST'&&path==='/api/save'){const entry=normalizeEntry(await body(req),types());return send(res,200,{id:store.save(entry)})}
 if(req.method==='POST'&&path==='/api/reorder'){const x=await body(req);store.reorder(x.issueType,x.ids);return send(res,200,{ok:true})}
 if(req.method==='POST'&&path==='/api/classify'){const x=await body(req);if(typeof x.issue!=='string'||!x.issue.trim()||x.issue.length>10000)return send(res,400,{error:'Enter a ticket'});const [issueType,reading]=await Promise.all([ai.classify(x.issue,types()),readTicket(x.issue,ai.extract)]);return send(res,200,{issueType,ids:reading.ids,reading})}
 if(req.method==='POST'&&path==='/api/triage'){const x=await body(req);if(!types().includes(x.issueType))return send(res,400,{error:'Choose an issue type'});const reading=await readTicket(String(x.issue||'').slice(0,maxTicketLength),ai.extract);const result=await triage({issueType:x.issueType,entries:store.all(),ids:mergeIds(reading.ids,x.ids),client,about:reading.about});return send(res,200,{...result,reading})}
 return send(res,404,{error:'Not found'});
 }catch(e){send(res,400,{error:String(e.message||'Request failed')})}});
const defaultPort=5180,port=Number(process.env.POC_PORT)||defaultPort;
server.listen(port,'127.0.0.1',()=>console.log(`Triage POC listening on http://127.0.0.1:${port} (${environment} TAMM APIs)`));
