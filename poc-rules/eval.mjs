// Local-only evaluator: input and output stay outside Git. It sends masked text only to Ollama on loopback.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ollama, startingTypes } from './core.mjs';
const root=join(import.meta.dirname,'.local-data');
const source=readFileSync(join(root,'eval-resolutions.txt'),'utf8');
const blocks=source.split(/^---\s*$/m).map(block=>block.split('\n').filter(line=>!line.trim().startsWith('#')).join(' ').trim()).filter(Boolean);
let expected=[];try{expected=JSON.parse(readFileSync(join(root,'eval-expectations.json'),'utf8'))}catch{}
const scores={team:0,technical:0,issueType:0,check:0},totals={team:0,technical:0,issueType:0,check:0};
const bracketScores={team:0,technical:0,issueType:0,check:0},bracketTotals={team:0,technical:0,issueType:0,check:0};
const clean=s=>s.replace(/\[([^\]]+)\]\s*$/,'').trim();
const bracket=s=>s.match(/\[([^\]]+)\]\s*$/)?.[1]||'';
function bracketedExpectation(label){const e={};if(/Q-Mobility/.test(label))e.team='Q-Mobility';else if(/TAMM \/ API technical team/.test(label))e.team='TAMM / API technical team';else if(/Reply to the customer/.test(label))e.team='Reply to the customer directly';if(/(?:^|;)\s*technical(?:;|$)/i.test(label))e.technical=true;for(const type of startingTypes)if(label.includes(type))e.issueType=type;if(/permit ITC reference found/i.test(label))e.check='permit.itcReferenceNumber';else if(/AD Police vehicle not found/i.test(label))e.check='vehicle.plateNumber';else if(/address missing/i.test(label))e.check='pod.address';else if(/contact missing/i.test(label))e.check='pod.mobile';return e}
const safe=s=>String(s).replaceAll('|','\\|').replaceAll('\n',' ');
console.log('# Local masked resolution evaluation\n');
console.log(`Date: ${new Date().toISOString().slice(0,10)}. Model: qwen2.5:14b on 127.0.0.1. Cases: ${blocks.length}. All text below is masked and remains in this vault report.\n`);
console.log('| # | Masked resolution | Issue type | Team | Technical | Cause check | Expected match |');
console.log('|---:|---|---|---|---|---|---|');
for(let i=0;i<blocks.length;i++){
 const text=clean(blocks[i]),expectation=expected[i]||{};let p,error='';
 try{p=await ollama().breakdown(text,startingTypes)}catch(e){error=String(e.message);p={issueType:'ERROR',team:'ERROR',technical:true,lookup:'',field:'',operator:''}}
 const checks=[];for(const key of ['team','technical','issueType'])if(expectation[key]!==undefined){totals[key]++;const ok=p[key]===expectation[key];if(ok)scores[key]++;checks.push(`${key} ${ok?'✔':'✘'}`)}
 if(expectation.check!==undefined){totals.check++;const actual=`${p.lookup}.${p.field}`;const ok=actual===expectation.check;if(ok)scores.check++;checks.push(`check ${ok?'✔':'✘'}`)}
 const explicit=bracketedExpectation(bracket(blocks[i]));for(const key of Object.keys(explicit)){bracketTotals[key]++;if((key==='check'?`${p.lookup}.${p.field}`:p[key])===explicit[key])bracketScores[key]++}
 const cause=p.technical?'technical':`${p.lookup}.${p.field} ${p.operator}${p.expected?' '+p.expected:''}`;
 console.log(`| ${i+1} | ${safe(text)} | ${safe(p.issueType)} | ${safe(p.team)} | ${p.technical?'yes':'no'} | ${safe(cause)} | ${checks.join(', ')}${error?' ERROR '+safe(error):''} |`);
}
console.log('\n## Scores\n');for(const key of Object.keys(scores))console.log(`- ${key}: ${scores[key]}/${totals[key]}`);
console.log('\n## Explicit bracket scores\n');for(const key of Object.keys(bracketScores))if(bracketTotals[key])console.log(`- ${key}: ${bracketScores[key]}/${bracketTotals[key]}`);
console.log('\nBracketed expectations in the source were transcribed into the ignored local expectations file, along with local annotations for the remaining cases. The annotations and masked source are not committed.');
