import { findPermits, findVehicles, field } from '../poc-rules/tamm-client.mjs';

const months={JAN:0,FEB:1,MAR:2,APR:3,MAY:4,JUN:5,JUL:6,AUG:7,SEP:8,OCT:9,NOV:10,DEC:11};
export function normalizeDate(value){
 if(typeof value!=='string')return value;
 let m=/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(value); if(m)return `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;
 m=/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value);if(m)return `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`;
 m=/^(\d{1,2})-([A-Za-z]{3})-(\d{2,4})$/.exec(value);if(m&&months[m[2].toUpperCase()]!==undefined){const year=Number(m[3]);return `${m[3].length===2?(year>=70?1900:2000)+year:year}-${String(months[m[2].toUpperCase()]+1).padStart(2,'0')}-${m[1].padStart(2,'0')}`;}
 return value;
}
export function unwrap(body){if(body==null)return null; if(body.success===false)return null;return body.data??body.result??body;}
export function flatten(value,prefix,out,source,sources){
 if(value==null)return;
 if(Array.isArray(value)){value.forEach((x,i)=>flatten(x,`${prefix}.${i}`,out,source,sources));return;}
 if(typeof value==='object'){for(const [key,x] of Object.entries(value))flatten(x,`${prefix}.${key}`,out,source,sources);return;}
 out[prefix]=normalizeDate(value);sources[prefix]=source;
}
export function buildFacts({applicationId,records}){
 const facts={},sources={};const add=(key,value,source)=>{facts[key]=normalizeDate(value);sources[key]=source;};
 for(const r of records)add(`lookup.${r.name}.status`,r.status,r.name);
 const requestCall=records.find(r=>r.kind==='request'&&r.status==='ok');
 const request=requestCall&&findPermits(unwrap(requestCall.raw))[0];
 if(request)flatten(request,'request',facts,requestCall.name,sources);
 const lists=records.filter(r=>r.kind==='landing');
 // How many permits the fetched permit lists hold in total (0 = no permit linked to the Emirates IDs); unknown if a list failed.
 if(lists.length&&lists.every(r=>r.status==='ok'||r.status==='not-found'))add('permit.count',new Set(lists.flatMap(r=>r.status==='ok'?findPermits(unwrap(r.raw)).map(x=>String(field(x,'zhoApplicationId'))):[])).size,lists[0].name);
 if(applicationId&&lists.length&&lists.every(r=>r.status==='ok'||r.status==='not-found')){
  const found=lists.flatMap(r=>r.status==='ok'?findPermits(unwrap(r.raw)).map(x=>({entry:x,source:r.name})):[]).find(x=>String(field(x.entry,'zhoApplicationId')).toUpperCase()===applicationId);
  add('permit.inActiveList',Boolean(found),found?.source??lists[0].name);
  if(found){flatten(found.entry,'permit',facts,found.source,sources);add('permit.inActiveList',true,found.source);}
 }
 const pod=records.find(r=>r.kind==='pod'&&r.status==='ok');if(pod)flatten(unwrap(pod.raw),'pod',facts,pod.name,sources);
 const vehicle=records.find(r=>r.kind==='vehicle');if(vehicle){
  if(vehicle.status==='ok'){add('vehicle.found',true,vehicle.name);flatten(unwrap(vehicle.raw),'vehicle',facts,vehicle.name,sources);}
  else if(vehicle.status==='not-found'){add('vehicle.found',false,vehicle.name);}
  if(vehicle.errorCode!=null)add('vehicle.errorCode',vehicle.errorCode,vehicle.name);
  const probes=records.filter(r=>r.kind==='probe');if(probes.length)add('vehicle.foundUnderOtherCategory',probes.some(r=>r.status==='ok'),probes.find(r=>r.status==='ok')?.name??probes[0].name);
 }
 return {facts,sources};
}
export function requestVehicles(body){return findVehicles(body);}
