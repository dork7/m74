import { findPermits, field, normalizeEmiratesId, plateQuery, TammError } from '../poc-rules/tamm-client.mjs';
import { requestVehicles, unwrap } from './facts.mjs';

export const endpoints={request:'getParkingPermitRequest',landing:'parkingPermitLandingPage',pod:'getPODDetails',vehicle:'ADPolice/vehicle/platecombination',probe:'ADPolice/vehicle/platecombination'};
export function identifiers(ticket){
 const text=String(ticket||'');const applicationId=text.match(/\b[A-Z]{4,7}-\d{9}\b/i)?.[0].toUpperCase()??null;
 const emiratesIds=[...new Set((text.match(/\b784\d{12}\b/g)||[]))];
 const get=(key)=>new RegExp(`${key}\\s*[:=]\\s*(\\d+)`,'i').exec(text)?.[1];
 const plate=plateQuery({plateNumber:get('plateNumber'),plateSourceCode:get('plateSourceCode'),plateColorCode:get('plateColorCode'),plateKindCode:get('plateKindCode')});
 return {applicationId,emiratesIds,plate};
}
export function issueType(ticket){const x=String(ticket).toLowerCase();if(/renew|renwal|parkign permit/.test(x)&&/renew|renwal/.test(x))return 'Renew permit';if(/vehicle|plate|police|platecombination/.test(x))return 'Add or verify a vehicle';if(/download|document|blank|white page|locker/.test(x))return 'View or download the document';return 'any';}
// Keys whose values identify a person or their vehicle. Only text sent to the local model is masked with these;
// the screen shows full values (owner's decision, 2026-12-24). Service names, dates, flags and business references stay readable.
const personalKey=/emirates|plateNumber|^applicationId$|zhoApplicationId|mobile|phone|email|address|traffic|licen[sc]e(No|Number)|owner|chassis|engine|policy|insurance|moi|national|birth|passport|identity|cardNo|vehicleInfo|(full|first|last|middle|person|beneficiary|requester|requestor|applicant|customer|holder)Name|^name(En|Ar)?$/i;
const eidKey=/^eid$|Eid$|EID$/;
export function isPersonalKey(key){return personalKey.test(key)||eidKey.test(key);}
export function mask(value,key=''){
 if(value==null)return value;
 if(Array.isArray(value))return value.map(x=>mask(x,key));
 if(typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,mask(v,k)]));
 const s=String(value);
 if(isPersonalKey(key))return s.length>4?`••••${s.slice(-4)}`:'••••';
 if(/\b784\d{12}\b/.test(s))return s.replace(/784\d{12}/g,x=>`••••${x.slice(-4)}`);
 return value;
}
function outcome(raw,error){
 if(error){return {status:error.code==='not-found'||error.status===412?'not-found':'failed',httpStatus:error.status??null,success:false,errorCode:error.status===412?412:error.code??'upstream-error'};}
 const success=raw?.success;
 const code=raw?.code??raw?.errorCode??raw?.error?.code??raw?.data?.code??null;
 const numeric=Number(code);
 if(success===false)return {status:numeric===412||/not.?found/i.test(String(raw?.descEn??raw?.message??''))?'not-found':'failed',httpStatus:200,success:false,errorCode:Number.isFinite(numeric)?numeric:code};
 return {status:raw==null?'not-found':'ok',httpStatus:200,success:success??true,errorCode:null};
}
export async function runLookups(ticket,client,{onEvent=()=>{}}={}){
 const ids=identifiers(ticket),records=[],skipped=[];
 const call=createCaller(records,onEvent);
 let request=null;
 if(ids.applicationId)request=await call('request','Permit request',ids.applicationId,'application number in ticket',()=>client.permitRequest(ids.applicationId,false));else skipped.push({name:'Permit request',reason:'no application number in ticket'});
 const requestData=request?.status==='ok'?findPermits(unwrap(request.raw))[0]:null;
 const requester=normalizeEmiratesId(String(field(requestData,'requestorEmiratesId')??field(requestData,'requesterEmiratesId')??''));
 const beneficiary=normalizeEmiratesId(String(field(requestData,'beneficiaryEmiratesId')??''));
 const eids=[...new Set([...ids.emiratesIds,requester,beneficiary].filter(Boolean))];
 if(eids.length){for(const eid of eids){const role=eid===requester?'requester':eid===beneficiary?'beneficiary':'ticket EID';await call('landing',`Permit list (${role})`,eid,eid===requester?'requester EID from permit request':eid===beneficiary?'beneficiary EID from permit request':'Emirates ID in ticket',()=>client.landingPage(eid));}}
 else skipped.push({name:'Permit list',reason:request?.status==='failed'?'permit request failed; no EID available':'no Emirates ID in ticket or permit request'});
 const podIds=[...new Set([...ids.emiratesIds,beneficiary].filter(Boolean))];if(podIds.length){for(const eid of podIds)await call('pod','PoD details',eid,eid===beneficiary?'beneficiary EID from permit request':'Emirates ID in ticket',()=>client.podDetails(eid));}else skipped.push({name:'PoD details',reason:'no beneficiary or ticket Emirates ID'});
 const plates=[ids.plate,...(requestData?requestVehicles(request.raw).map(plateQuery):[])].filter(Boolean);
 if(!plates.length)skipped.push({name:'AD Police vehicle',reason:'no complete plate in ticket or permit request'});
 for(const plate of plates){const v=await call('vehicle','AD Police vehicle',plate,ids.plate&&JSON.stringify(plate)===JSON.stringify(ids.plate)?'plate in ticket':'vehicle from permit request',()=>client.vehicleRegistration(plate));await probeCategories(call,client,plate,v,skipped);}
 return {identifiers:{applicationId:ids.applicationId,emiratesIds:ids.emiratesIds,plate:ids.plate},records,skipped};
}
// Abu Dhabi plate colour/category codes tried when AD Police answers 412 for the entered one.
const knownCategories={'1':['49','51','53','58','66']};
async function probeCategories(call,client,plate,vehicle,skipped){
 if(Number(vehicle.errorCode)!==412){skipped.push({name:'AD Police category probe',reason:'original plate did not return code 412'});return;}
 const colors=knownCategories[plate.plateSourceCode]??[];
 if(!colors.length)skipped.push({name:'AD Police category probe',reason:'no known categories for this plate source'});
 for(const color of colors.filter(x=>x!==plate.plateColorCode)){const probe={...plate,plateColorCode:color};await call('probe',`AD Police category probe (${color})`,probe,'original plate returned code 412',()=>client.vehicleRegistration(probe));}
}
function createCaller(records,onEvent){
 const seen=new Set();
 return async function call(kind,name,input,reason,method){
  const key=`${kind}:${JSON.stringify(input)}`;if(seen.has(key))return records.find(r=>r.key===key);seen.add(key);
  const base={name,endpoint:endpoints[kind],reason,input,kind,key};onEvent({type:'lookup-start',lookup:base});
  const start=performance.now();let raw=null,error=null;try{raw=await method();}catch(e){error=e;}
  const result={...base,...outcome(raw,error),ms:Math.round(performance.now()-start),response:raw??(error?{error:error.code??'upstream-error'}:null),raw};
  records.push(result);onEvent({type:'lookup-end',lookup:publicRecord(result)});return result;
 };
}
/** Runs one API chosen on the Rules tab (plus AD Police category probes after a 412). Throws a user-facing message on bad input. */
export async function runApi(apiId,input,client,{onEvent=()=>{}}={}){
 const records=[],skipped=[],call=createCaller(records,onEvent),reason='entered on the Rules tab';
 if(apiId==='request'){const appNo=applicationNumber(input?.applicationNumber);await call('request','Permit request',appNo,reason,()=>client.permitRequest(appNo,false));}
 else if(apiId==='landing'||apiId==='pod'){const eid=normalizeEmiratesId(String(input?.emiratesId??''));if(!eid)throw new Error('Enter a 15-digit Emirates ID that starts with 784.');
  if(apiId==='landing')await call('landing','Permit list',eid,reason,()=>client.landingPage(eid));else await call('pod','PoD details',eid,reason,()=>client.podDetails(eid));}
 else if(apiId==='vehicle'){const plate=plateQuery(input??{});if(!plate)throw new Error('Enter the plate number, source, colour and kind codes.');const v=await call('vehicle','AD Police vehicle',plate,reason,()=>client.vehicleRegistration(plate));await probeCategories(call,client,plate,v,skipped);}
 else throw new Error('Choose an API.');
 return {records,skipped};
}
function applicationNumber(value){const x=String(value??'').trim().toUpperCase();if(!/^[A-Z]{4,7}-\d{9}$/.test(x))throw new Error('Enter an application number such as PPSED-123456789.');return x;}
export function publicRecord({raw,key,kind,...rest}){return rest;}
