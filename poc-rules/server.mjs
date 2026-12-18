import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseEnv } from 'node:util';
import { openAuthStore } from './auth-store.mjs';
import { createTammClient, readTammConfig } from './tamm-client.mjs';
import { openStore, ollama, identifiers, checkIssue, cleanRules } from './core.mjs';
const root=resolve(import.meta.dirname,'..');const data=join(import.meta.dirname,'.local-data');mkdirSync(data,{recursive:true});
const envFile=join(root,'.env');try{for(const [k,v] of Object.entries(parseEnv(readFileSync(envFile,'utf8'))))if(!(k in process.env))process.env[k]=v;}catch{}
const auth=openAuthStore(join(data,'users.sqlite'));await auth.ensureDefaultAdmin(process.env.POC_ADMIN_PASSWORD);
const store=openStore(join(data,'rules.sqlite'));const ai=ollama();const client=createTammClient(readTammConfig());
const sessions=new Map();
function cookie(req){return /(?:^|; )poc_session=([^;]+)/.exec(req.headers.cookie||'')?.[1]||'';}
function send(res,status,data,headers={}){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(data));}
async function body(req){let text='';for await(const chunk of req){text+=chunk;if(text.length>100000)throw Error('Request too large');}return JSON.parse(text||'{}');}
const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;
  if(req.method==='GET'&&path==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end(readFileSync(new URL('./index.html',import.meta.url)));return;}
  if(req.method==='GET'&&path==='/app.js'){res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});res.end(readFileSync(new URL('./app.js',import.meta.url)));return;}
  if(req.method==='POST'&&path==='/api/login'){const x=await body(req);const result=await auth.signIn(x.username,x.password);if(result.error)return send(res,401,{error:'Invalid sign-in'});return send(res,200,{user:result.user},{'Set-Cookie':`poc_session=${result.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`});}
  const token=cookie(req),user=auth.sessionUser(token);if(!user)return send(res,401,{error:'Sign in first'});
  if(req.method==='POST'&&path==='/api/logout'){auth.signOut(token);return send(res,200,{}, {'Set-Cookie':'poc_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});}
  if(req.method==='GET'&&path==='/api/state')return send(res,200,{user,resolutions:store.all().map(({embedding,...r})=>r),users:user.role==='admin'?auth.list():[]});
  if(req.method==='POST'&&path==='/api/users'){if(user.role!=='admin')return send(res,403,{error:'Admin only'});const x=await body(req);const result=await auth.createUser(x,user.username);return send(res,result.error?400:200,result);}
  if(req.method==='POST'&&path==='/api/extract'){const x=await body(req);if(typeof x.text!=='string'||!x.text.trim()||x.text.length>10000)return send(res,400,{error:'Enter a resolution'});const tags=[...new Set(store.all().flatMap(r=>r.tags))];return send(res,200,await ai.extract(x.text,tags));}
  if(req.method==='POST'&&path==='/api/save'){const x=await body(req);if(typeof x.text!=='string'||!x.text.trim()||x.text.length>10000)return send(res,400,{error:'Enter a resolution'});const rules=cleanRules(x.rules).filter(r=>!r.noField);const tags=[...new Set((x.tags||[]).filter(t=>typeof t==='string').map(t=>t.slice(0,40)))].slice(0,5);const id=store.save({text:x.text,reply:String(x.reply||x.text).slice(0,2000),tags,rules,embedding:await ai.embed(x.text)});return send(res,200,{id,checkable:rules.length>0});}
  if(req.method==='POST'&&path==='/api/check'){const x=await body(req);if(typeof x.issue!=='string'||!x.issue.trim()||x.issue.length>10000)return send(res,400,{error:'Enter an issue'});const ids={...identifiers(x.issue),...x.ids};const stop=new AbortController();const timeout=setTimeout(()=>stop.abort(),120000);res.on('close',()=>stop.abort());try{return send(res,200,{results:await checkIssue({issue:x.issue,ids,rows:store.all(),ai,client,signal:stop.signal})});}finally{clearTimeout(timeout);}}
  return send(res,404,{error:'Not found'});
}catch(e){send(res,500,{error:String(e.message||'Request failed')});}});
server.listen(5180,'127.0.0.1',()=>console.log('Rules POC listening on http://127.0.0.1:5180'));
