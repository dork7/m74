import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const seedRules = [
  { id:'r1', name:'Permit not active, document with Q-Mobility', enabled:true, order:1, issueType:'View or download the document', conditions:[{fact:'permit.inActiveList',op:'isFalse'},{fact:'request.itcReferenceNumber',op:'isNotEmpty'}], team:'Q-Mobility', reply:'Please assign the ticket to Q-Mobility as from ZA backend the parking permit has been pushed to Q-Mobility with reference number {request.itcReferenceNumber} and they are pushing the document to the TAMM AD-locker.' },
  { id:'r2', name:'Wrong plate category', enabled:true, order:2, issueType:'Add or verify a vehicle', conditions:[{fact:'vehicle.errorCode',op:'equals',value:'412'},{fact:'vehicle.foundUnderOtherCategory',op:'isTrue'}], team:'Zayed Authority customer service', reply:"There's no technical issue, kindly assign the ticket to Zayed Authority customer service, so they can assist the user as they are entering an incorrect plate category to validate the vehicle. Guide the user to enter the correct plate category as shown on the vehicle registration card." },
  // From saved resolution guidance: this service cannot be renewed, so it must sit before the generic renewal rule.
  { id:'r4', name:'Special Medical Case requires a new application', enabled:true, order:3, issueType:'Renew permit', conditions:[{fact:'request.serviceNameEn',op:'equals',value:'Special Medical Case Parking Permit'}], team:'Zayed Authority customer service', reply:"There's no technical issue, kindly assign the ticket to Zayed Authority customer service, so they can guide the customer as they have special medical case parking permit, which is not eligible for renewal. They can only apply for new special medical parking permit." },
  { id:'r3', name:'Renewal too early', enabled:true, order:4, issueType:'Renew permit', conditions:[{fact:'permit.inActiveList',op:'isTrue'},{fact:'permit.isRenewable',op:'equals',value:'false'},{fact:'permit.expiryDate',op:'dateOnOrAfterToday'}], team:'Zayed Authority customer service', reply:"There's no technical issue, kindly assign the ticket to Zayed Authority customer service, so they can guide the customer as the expiry of the parking permit is {permit.expiryDate}, hence they are not eligible to apply for the renewal at this moment." },
];

/** Adds starter rules missing from an existing store, leaving every stored rule untouched. */
function restoreMissingSeeds(file) {
  const existing=JSON.parse(readFileSync(file,'utf8'));
  const missing=seedRules.filter(seed=>!existing.some(rule=>rule.id===seed.id));
  if(!missing.length)return;
  const generic=existing.find(rule=>rule.id==='r3');
  // The specific service is checked before the generic renewal rule, or the generic rule would win.
  const placed=missing.map(seed=>seed.id==='r4'&&generic?{...seed,order:generic.order-0.5}:seed);
  writeFileSync(file,JSON.stringify([...existing,...placed],null,2));
}

export function createStore(dir) {
  mkdirSync(dir,{recursive:true});
  const file=join(dir,'rules.json');
  if(!existsSync(file)) writeFileSync(file,JSON.stringify(seedRules,null,2));
  else restoreMissingSeeds(file);
  const all=()=>JSON.parse(readFileSync(file,'utf8')).sort((a,b)=>a.order-b.order);
  const save=(rules)=>writeFileSync(file,JSON.stringify(rules,null,2));
  return { all, upsert(rule) { const rules=all(); const id=rule.id||`r${Date.now()}`; const index=rules.findIndex(x=>x.id===id); const next={...rule,id,order:Number(rule.order)||rules.length+1}; if(index<0)rules.push(next);else rules[index]=next;save(rules);return next; }, remove(id){save(all().filter(x=>x.id!==id));}, reorder(ids){const rules=all();const order=new Map(ids.map((id,i)=>[id,i+1]));for(const r of rules)r.order=order.get(r.id)??ids.length+r.order;save(rules);} };
}
