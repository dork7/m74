export const operators=['equals','notEquals','oneOf','isEmpty','isNotEmpty','isTrue','isFalse','atLeast','atMost','contains','dateBeforeToday','dateOnOrAfterToday','exists','missing'];
const empty=x=>x===null||x===undefined||x==='';
const string=x=>typeof x==='object'?JSON.stringify(x):String(x);
export function conditionResult(condition,facts,sources={},now=new Date()) {
  const {fact,op,value}=condition, actual=facts[fact], source=sources[fact]??null;
  const unknown=actual===undefined||sources[fact]==='failed';
  if(unknown)return {...condition,actual:null,pass:null,source};
  const a=string(actual),v=string(value),date=new Date(`${String(actual).slice(0,10)}T00:00:00Z`),offset=Number(value||0),today=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+offset));
  const checks={equals:()=>a.toLowerCase()===v.toLowerCase(),notEquals:()=>a.toLowerCase()!==v.toLowerCase(),oneOf:()=>String(value).split(',').map(x=>x.trim().toLowerCase()).includes(a.toLowerCase()),isEmpty:()=>empty(actual),isNotEmpty:()=>!empty(actual),isTrue:()=>actual===true||a.toLowerCase()==='true',isFalse:()=>actual===false||a.toLowerCase()==='false',atLeast:()=>Number(actual)>=Number(value),atMost:()=>Number(actual)<=Number(value),contains:()=>a.toLowerCase().includes(v.toLowerCase()),dateBeforeToday:()=>!Number.isNaN(+date)&&date<today,dateOnOrAfterToday:()=>!Number.isNaN(+date)&&date>=today,exists:()=>!empty(actual),missing:()=>empty(actual)};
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
