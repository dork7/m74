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
  const entries=lists.flatMap(r=>r.status==='ok'?findPermits(unwrap(r.raw)).map(x=>({entry:x,source:r.name})):[]);
  const {found,replaced,others}=activePermit(applicationId,request,entries);
  add('permit.inActiveList',Boolean(found),found?.source??lists[0].name);
  if(found){
   flatten(found.entry,'permit',facts,found.source,sources);add('permit.inActiveList',true,found.source);
   add('permit.activeApplicationId',applicationIdOf(found.entry),found.source);add('permit.replacesTicketApplication',replaced,found.source);
   if(others.length)add('permit.otherActiveApplications',others.map(x=>applicationIdOf(x.entry)).join(', '),found.source);
  }
 }
 const pod=records.find(r=>r.kind==='pod'&&r.status==='ok');if(pod)flatten(unwrap(pod.raw),'pod',facts,pod.name,sources);
 const vehicle=records.find(r=>r.kind==='vehicle');if(vehicle){
  if(vehicle.status==='ok'){add('vehicle.found',true,vehicle.name);flatten(unwrap(vehicle.raw),'vehicle',facts,vehicle.name,sources);}
  else if(vehicle.status==='not-found'){add('vehicle.found',false,vehicle.name);}
  if(vehicle.errorCode!=null)add('vehicle.errorCode',vehicle.errorCode,vehicle.name);
  const category=otherCategory(vehicle,records);if(category)add('vehicle.foundUnderOtherCategory',category.found,category.source);
 }
 return {facts,sources};
}
/** The probe tried this vehicle's own plate (same number, source and kind) under a different category. */
const probesPlate=(probe,plate)=>['plateNumber','plateSourceCode','plateKindCode'].every(key=>probe[key]===plate[key])&&probe.plateColorCode!==plate.plateColorCode;
/**
 * Whether the vehicle's plate exists under another category: true once one of its probes finds it, false only when
 * every probe returned no record, and null (unknown) when a probe failed or the plate was not probed.
 */
function otherCategory(vehicle,records){
 if(Number(vehicle.errorCode)!==412)return null;
 const probes=records.filter(r=>r.kind==='probe'&&probesPlate(r.input,vehicle.input)),hit=probes.find(r=>r.status==='ok');
 if(hit)return {found:true,source:hit.name};
 return probes.length&&probes.every(r=>r.status==='not-found')?{found:false,source:probes[0].name}:null;
}
const applicationIdOf=(entry)=>String(field(entry,'zhoApplicationId')??'').toUpperCase();
const sameText=(a,b)=>a!=null&&b!=null&&String(a).trim().toLowerCase()===String(b).trim().toLowerCase();
/** Same service: by service id when both have one, else by English service name. */
function sameService(entry,request){
 const a=field(entry,'serviceId'),b=field(request,'serviceId');
 return a!=null&&b!=null&&a!==''&&b!==''?String(a)===String(b):sameText(field(entry,'serviceNameEn'),field(request,'serviceNameEn'));
}
/** The permit list entry is for the request's beneficiary (or names no beneficiary; the list was fetched for the customer). */
function sameCustomer(entry,request){
 const eid=field(entry,'beneficiaryEmiratesId'),wanted=[field(request,'beneficiaryEmiratesId'),field(request,'requestorEmiratesId')??field(request,'requesterEmiratesId')].filter(Boolean).map(String);
 return eid==null||eid===''||!wanted.length||wanted.includes(String(eid));
}
const latestFirst=(x,y)=>{const key=(e)=>`${normalizeDate(String(field(e.entry,'approvalEndDate')??''))}|${normalizeDate(String(field(e.entry,'expiryDate')??''))}`;return key(y).localeCompare(key(x));};
/**
 * The ticket application's active permit. An exact application number match wins. Otherwise a permit in the
 * customer's lists for the same service replaces it (a renewal or amendment gets a new application number);
 * with several, the latest approval/expiry is used and the others are listed.
 */
export function activePermit(applicationId,request,entries){
 const exact=entries.find(x=>applicationIdOf(x.entry)===applicationId);
 if(exact)return {found:exact,replaced:false,others:[]};
 if(!request)return {found:null,replaced:false,others:[]};
 const seen=new Set(),candidates=entries.filter(x=>sameService(x.entry,request)&&sameCustomer(x.entry,request)).filter(x=>!seen.has(applicationIdOf(x.entry))&&seen.add(applicationIdOf(x.entry))).sort(latestFirst);
 return {found:candidates[0]??null,replaced:Boolean(candidates[0]),others:candidates.slice(1)};
}
export function requestVehicles(body){return findVehicles(body);}
