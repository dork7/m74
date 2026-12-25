import { normalizeDate } from './facts.mjs';

export const operators=['equals','notEquals','oneOf','isEmpty','isNotEmpty','isTrue','isFalse','greaterThan','atLeast','lessThan','atMost','contains','dateBeforeToday','dateOnOrAfterToday','exists','missing'];
/** Ordered comparisons. The value is a number, a date, "today", "today + N" / "today - N" (days), or another fact path. */
export const comparisonOps={greaterThan:(d)=>d>0,atLeast:(d)=>d>=0,lessThan:(d)=>d<0,atMost:(d)=>d<=0};
const dayMs=86_400_000;
const todayPattern=/^today\s*(?:([+-])\s*(\d+)\s*(?:days?)?)?$/i;
const factPathPattern=/^[a-z]+(\.[\w-]+)+$/i;

/** A comparable value: {kind:'number'|'date', n, text} or null when it can't be read as either. */
export function comparable(raw){
  if(raw===null||raw===undefined||raw===''||typeof raw==='boolean')return null;
  if(typeof raw==='number')return Number.isFinite(raw)?{kind:'number',n:raw,text:String(raw)}:null;
  const text=String(raw).trim();
  const date=normalizeDate(text);
  if(typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date.slice(0,10))){const n=Date.parse(`${date.slice(0,10)}T00:00:00Z`);if(!Number.isNaN(n))return {kind:'date',n,text:date.slice(0,10)};}
  if(/^[+-]?\d+(\.\d+)?$/.test(text))return {kind:'number',n:Number(text),text};
  return null;
}

/** Resolves the right-hand side of a comparison: today ± N days, another fact, or a literal. */
export function comparisonTarget(value,facts,now=new Date()){
  const text=String(value??'').trim();
  const today=todayPattern.exec(text);
  if(today){const days=(today[1]==='-'?-1:1)*Number(today[2]??0);const n=Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate())+days*dayMs;return {kind:'date',n,text:new Date(n).toISOString().slice(0,10),label:text};}
  if(factPathPattern.test(text)&&!comparable(text)){const target=comparable(facts[text]);return target?{...target,label:text,fact:text}:{missing:true,fact:text,label:text};}
  return comparable(text);
}

/** pass true/false for a comparison, or null (unknown) when either side is missing or the kinds differ. */
function compare(op,actual,value,facts,now,sources){
  const left=comparable(actual),right=comparisonTarget(value,facts,now);
  const target=right?.missing?null:right?.text??null;
  if(!left||!right||right.missing||left.kind!==right.kind||(right.fact&&sources?.[right.fact]==='failed'))return {pass:null,target,targetFact:right?.fact};
  return {pass:comparisonOps[op](left.n-right.n),target,targetFact:right.fact};
}

const empty=x=>x===null||x===undefined||x==='';
const string=x=>typeof x==='object'?JSON.stringify(x):String(x);
export function conditionResult(condition,facts,sources={},now=new Date()) {
  const {fact,op,value}=condition, actual=facts[fact], source=sources[fact]??null;
  const unknown=actual===undefined||sources[fact]==='failed';
  if(unknown)return {...condition,actual:null,pass:null,source};
  const a=string(actual),v=string(value),date=new Date(`${String(actual).slice(0,10)}T00:00:00Z`),offset=Number(value||0),today=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+offset));
  if((op==='dateBeforeToday'||op==='dateOnOrAfterToday')&&Number.isNaN(+date))return {...condition,actual,pass:null,source};
  if(op in comparisonOps){const {pass,target,targetFact}=compare(op,actual,value,facts,now,sources);return {...condition,actual,pass,source,target,targetFact,targetSource:targetFact?sources[targetFact]??null:undefined};}
  const checks={equals:()=>a.toLowerCase()===v.toLowerCase(),notEquals:()=>a.toLowerCase()!==v.toLowerCase(),oneOf:()=>String(value).split(',').map(x=>x.trim().toLowerCase()).includes(a.toLowerCase()),isEmpty:()=>empty(actual),isNotEmpty:()=>!empty(actual),isTrue:()=>actual===true||a.toLowerCase()==='true',isFalse:()=>actual===false||a.toLowerCase()==='false',contains:()=>a.toLowerCase().includes(v.toLowerCase()),dateBeforeToday:()=>!Number.isNaN(+date)&&date<today,dateOnOrAfterToday:()=>!Number.isNaN(+date)&&date>=today,exists:()=>!empty(actual),missing:()=>empty(actual)};
  return {...condition,actual,pass:checks[op]?.()??false,source};
}
export function evaluate(rules,issueType,facts,sources={},now=new Date()) {
  let match=null;
  const results=[...rules].sort((a,b)=>a.order-b.order).filter(r=>r.enabled!==false).map(rule=>{
    const conditions=(rule.conditions||[]).map(c=>conditionResult(c,facts,sources,now));
    const applicable=rule.issueType==='any'||rule.issueType===issueType;
    const status=!applicable||conditions.some(c=>c.pass===false)?'not-matched':conditions.some(c=>c.pass===null)?'could-not-check':'matched';
    if(!match&&status==='matched')match={ruleId:rule.id,team:rule.team,reply:String(rule.reply||'').replace(/\{([^}]+)\}/g,(_,key)=>{const value=facts[key];if(value===undefined)return '';const text=String(value);return /date$/i.test(key)&&/^\d{4}-\d{2}-\d{2}$/.test(text)?text.replaceAll('-','/'):text;})};
    return {ruleId:rule.id,name:rule.name,status,conditions};
  });
  return {results,match};
}

/** What issueType() returns when the ticket's problem is not one the portal recognises. */
export const unrecognisedIssueType='any';
/**
 * Built-in last rule (owner request, 2026-12-25): when the ticket gives nothing to look up, its problem is not
 * recognised and no saved rule matched, ask for the permit information or Emirates ID. It is never stored, so it
 * cannot be edited, turned off, moved or deleted.
 */
export const noDetailsRule=Object.freeze({
  id:'built-in-no-details',name:'No details to look up',builtIn:true,
  description:'When the ticket has no application number, Emirates ID or vehicle plate, its problem is not one the portal recognises, and no other rule matched, ask the customer for the permit information or Emirates ID.',
  reply:'Please provide permit information or Emirates ID to perform the complete analysis.',
});
export const builtInRules=Object.freeze([noDetailsRule]);
export const isBuiltInRuleId=id=>builtInRules.some(rule=>rule.id===id);
/** True when the ticket's identifiers (lookups.mjs identifiers()) give at least one lookup to run. */
export function hasLookupInput(ids){return Boolean(ids?.applicationId||ids?.emiratesIds?.length||ids?.plate);}
/** The built-in fallback for a checked ticket, or null when the ticket had an identifier, a recognised issue or a match. */
export function noDetailsFallback({identifiers,issueType,match}){
  if(match||hasLookupInput(identifiers)||(issueType&&issueType!==unrecognisedIssueType))return null;
  return {ruleId:noDetailsRule.id,name:noDetailsRule.name,message:noDetailsRule.reply};
}
