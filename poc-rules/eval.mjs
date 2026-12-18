// The masked source and its annotations stay in ignored .local-data; output belongs outside this repo.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ollama, startingTypes } from './core.mjs';
const root=join(import.meta.dirname,'.local-data');
const source=readFileSync(join(root,'eval-resolutions.txt'),'utf8');
const real=source.split(/^---\s*$/m).map(block=>block.split('\n').filter(line=>!line.trim().startsWith('#')).join(' ').trim()).filter(Boolean);
let realExpected=[];try{realExpected=JSON.parse(readFileSync(join(root,'eval-expectations.json'),'utf8'))}catch{}
const heldout=JSON.parse(readFileSync(new URL('./heldout.json',import.meta.url),'utf8'));
const clean=s=>s.replace(/\[([^\]]+)\]\s*$/,'').trim();
const bracket=s=>s.match(/\[([^\]]+)\]\s*$/)?.[1]||'';
const safe=s=>String(s).replaceAll('|','\\|').replaceAll('\n',' ');
function bracketedExpectation(label){const e={};if(/Q-Mobility/.test(label))e.team='Q-Mobility';else if(/TAMM \/ API technical team/.test(label))e.team='TAMM / API technical team';else if(/Reply to the customer/.test(label))e.team='Reply to the customer directly';if(/(?:^|;)\s*technical(?:;|$)/i.test(label))e.technical=true;for(const type of startingTypes)if(label.includes(type))e.issueType=type;if(/permit ITC reference found/i.test(label))e.check='permit.itcReferenceNumber';else if(/AD Police vehicle not found/i.test(label))e.check='vehicle.plateNumber';else if(/address missing/i.test(label))e.check='pod.address';else if(/contact missing/i.test(label))e.check='pod.mobile';return e}
const fresh=()=>({team:0,technical:0,issueType:0,check:0});
async function runSet(title,items,expected,{masked=false,brackets=false}={}){
 const scores=fresh(),totals=fresh(),explicitScores=fresh(),explicitTotals=fresh();
 console.log(`\n## ${title}\n`);
 console.log('| # | Resolution | Issue type | Team | Technical | Cause check | Expected match |');
 console.log('|---:|---|---|---|---|---|---|');
 for(let i=0;i<items.length;i++){
  const sourceText=masked?items[i]:items[i].text,text=masked?clean(sourceText):sourceText,expectation=expected[i]||{};
  let p,error='';try{p=await ollama().breakdown(text,startingTypes)}catch(e){error=String(e.message);p={issueType:'ERROR',team:'ERROR',technical:true,lookup:'',field:'',operator:''}}
  const actual={...p,check:p.lookup&&p.field?`${p.lookup}.${p.field}`:null},checks=[];
  for(const key of Object.keys(scores))if(Object.hasOwn(expectation,key)){totals[key]++;const ok=Array.isArray(expectation[key])?expectation[key].includes(actual[key]):actual[key]===expectation[key];if(ok)scores[key]++;checks.push(`${key} ${ok?'✔':'✘'}`)}
  if(brackets){const label=bracketedExpectation(bracket(sourceText));for(const [key,value] of Object.entries(label)){explicitTotals[key]++;if(actual[key]===value)explicitScores[key]++}}
  const cause=p.technical?'technical':actual.check?`${actual.check} ${p.operator}${p.expected?' '+p.expected:''}`:'Needs field review';
  console.log(`| ${i+1} | ${safe(text)} | ${safe(p.issueType)} | ${safe(p.team)} | ${p.technical?'yes':'no'} | ${safe(cause)} | ${checks.join(', ')}${error?' ERROR '+safe(error):''} |`);
 }
 console.log('\n### Scores\n');for(const key of Object.keys(scores))if(totals[key])console.log(`- ${key}: ${scores[key]}/${totals[key]}`);
 if(brackets){console.log('\n### Explicit bracket scores\n');for(const key of Object.keys(explicitScores))if(explicitTotals[key])console.log(`- ${key}: ${explicitScores[key]}/${explicitTotals[key]}`)}
}
console.log(`# Local triage breakdown evaluation\n\nDate: ${new Date().toISOString().slice(0,10)}. Model: qwen2.5:14b on 127.0.0.1. Real source is masked and stays in ignored local data.\n`);
if(!process.argv.includes('--heldout-only'))await runSet('Masked local set',real,realExpected,{masked:true,brackets:true});
if(!process.argv.includes('--local-only'))await runSet('Invented held-out set',heldout,heldout.map(({text,...expected})=>expected));
