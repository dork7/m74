import {test} from 'vitest';
import assert from 'node:assert/strict';
import {runLookups,identifiers} from './lookups.mjs';
import {buildFacts} from './facts.mjs';
import {evaluate} from './engine.mjs';

test('application fans out once to requester, beneficiary, PoD, and vehicle',async()=>{
 const calls=[];const client={permitRequest:async id=>{calls.push('request');return {data:{zhoApplicationId:id,requestorEmiratesId:'784000000000001',beneficiaryEmiratesId:'784000000000002',vehicleDetails:[{plateNumber:'12345',plateSourceCode:'1',plateColorCode:'49',plateKindCode:'1'}]}}},landingPage:async id=>{calls.push(`landing ${id}`);return {data:[{zhoApplicationId:'TEST-123456789',isRenewable:false,expiryDate:'2027/07/15'}]}},podDetails:async()=>{calls.push('pod');return {data:{expiryDate:'15/07/2027'}}},vehicleRegistration:async()=>{calls.push('vehicle');return {data:{vehicleLicenseEndDate:'15-DEC-27'}}}};
 const x=await runLookups('TEST-123456789',client);assert.deepEqual(calls,['request','landing 784000000000001','landing 784000000000002','pod','vehicle']);
 const {facts,sources}=buildFacts({applicationId:'TEST-123456789',records:x.records});assert.equal(facts['permit.inActiveList'],true);assert.equal(facts['permit.expiryDate'],'2027-07-15');assert.equal(facts['pod.expiryDate'],'2027-07-15');assert.equal(facts['vehicle.vehicleLicenseEndDate'],'2027-12-15');assert.equal(sources['permit.expiryDate'],'Permit list (requester)');
});
test('412 probes other categories and records failures separately',async()=>{
 const colors=[];const client={vehicleRegistration:async q=>{colors.push(q.plateColorCode);if(q.plateColorCode==='1')return {success:false,code:412,descEn:'Vehicle not found'};if(q.plateColorCode==='49')return {data:{plateNumber:q.plateNumber}};throw Object.assign(Error('down'),{code:'timeout'});}};
 const ticket='ADPolice/vehicle/platecombination?plateNumber=12345&plateSourceCode=1&plateColorCode=1&plateKindCode=1';
 const events=[];const x=await runLookups(ticket,client,{onEvent:e=>events.push(e.type)});assert.deepEqual(colors,['1','49','51','53','58','66']);assert.equal(x.records[0].errorCode,412);assert.equal(x.records[0].status,'not-found');assert.equal(x.records[2].status,'failed');assert.equal(buildFacts({records:x.records}).facts['vehicle.foundUnderOtherCategory'],true);assert.equal(events.filter(x=>x==='lookup-start').length,6);assert.equal(events.filter(x=>x==='lookup-end').length,6);
});
test('failed call is not mistaken for absence, and missing IDs are explained',async()=>{
 const x=await runLookups('TEST-123456789',{permitRequest:async()=>{throw Object.assign(Error('timeout'),{code:'timeout'});}});assert.equal(x.records[0].status,'failed');assert.equal(buildFacts({applicationId:'TEST-123456789',records:x.records}).facts['permit.inActiveList'],undefined);assert.ok(x.skipped.some(s=>s.name==='Permit list'));
 const empty=await runLookups('no identifiers',{});assert.equal(empty.records.length,0);assert.ok(empty.skipped.length>=4);
});
test('ticket parser finds application, EID and plate',()=>{const x=identifiers('TEST-123456789 784000000000001 plateNumber: 12345 plateSourceCode: 1 plateColorCode: 49 plateKindCode: 1');assert.equal(x.applicationId,'TEST-123456789');assert.equal(x.emiratesIds.length,1);assert.equal(x.plate.plateColorCode,'49');});
test('HTTP 412 also triggers category probes',async()=>{const x=await runLookups('plateNumber=12345&plateSourceCode=1&plateColorCode=1&plateKindCode=1',{vehicleRegistration:async q=>{if(q.plateColorCode==='1')throw Object.assign(Error('upstream'),{status:412,code:'upstream-error'});return {success:false,code:412};}});assert.equal(x.records[0].status,'not-found');assert.equal(x.records[0].errorCode,412);assert.equal(x.records.length,6);});

const noRecord={success:false,code:412},categoryRule=op=>[{id:'t',order:1,issueType:'any',conditions:[{fact:'vehicle.foundUnderOtherCategory',op}],team:'T',reply:''}];
const plate=(plateNumber,plateColorCode='1')=>({plateNumber,plateSourceCode:'1',plateColorCode,plateKindCode:'1'});
/** Looks up the plates of one permit request; `answer(plate)` returns a response or throws. */
async function categoryFacts(plates,answer){
 const client={permitRequest:async id=>({data:{zhoApplicationId:id,vehicleDetails:plates}}),vehicleRegistration:async q=>answer(q)};
 return buildFacts({records:(await runLookups('TEST-123456789',client)).records});
}
const timeout=()=>{throw Object.assign(Error('down'),{code:'timeout'});};
const ruleStatus=(op,{facts,sources})=>evaluate(categoryRule(op),'any',facts,sources).results[0].status;

test('a failed category probe leaves the category unknown, so an isFalse rule could not be checked',async()=>{
 const oneFailed=await categoryFacts([plate('11111')],q=>q.plateColorCode==='53'?timeout():noRecord);
 assert.equal(oneFailed.facts['vehicle.errorCode'],412);assert.equal(oneFailed.facts['vehicle.foundUnderOtherCategory'],undefined);
 assert.equal(ruleStatus('isFalse',oneFailed),'could-not-check');assert.equal(ruleStatus('isTrue',oneFailed),'could-not-check');
 const allFailed=await categoryFacts([plate('11111')],q=>q.plateColorCode==='1'?noRecord:timeout());
 assert.equal(ruleStatus('isFalse',allFailed),'could-not-check');
});
test('category is false only when every probe returns no record',async()=>{
 const result=await categoryFacts([plate('11111')],()=>noRecord);
 assert.equal(result.facts['vehicle.foundUnderOtherCategory'],false);assert.equal(ruleStatus('isFalse',result),'matched');
});
test("another plate's probes do not decide the first vehicle's category",async()=>{
 const plates=[plate('11111'),plate('22222')],found={data:{plateNumber:'x'}};
 const secondFound=await categoryFacts(plates,q=>q.plateNumber==='22222'&&q.plateColorCode==='49'?found:noRecord);
 assert.equal(secondFound.facts['vehicle.foundUnderOtherCategory'],false);
 const secondFailed=await categoryFacts(plates,q=>q.plateNumber==='22222'&&q.plateColorCode!=='1'?timeout():noRecord);
 assert.equal(secondFailed.facts['vehicle.foundUnderOtherCategory'],false);
 const firstOk=await categoryFacts(plates,q=>q.plateNumber==='11111'?found:noRecord);
 assert.equal(firstOk.facts['vehicle.found'],true);assert.equal(firstOk.facts['vehicle.foundUnderOtherCategory'],undefined);
});
test('plates that differ only by category keep their own probes',async()=>{
 const plates=[plate('11111','49'),plate('11111','1')];
 const firstOk=await categoryFacts(plates,q=>q.plateColorCode==='49'?{data:{plateNumber:'x'}}:noRecord);
 assert.equal(firstOk.facts['vehicle.foundUnderOtherCategory'],undefined);
 // The second plate probes 49, the first plate's own category; that failure is not evidence about the first plate.
 let calls49=0;const first412=await categoryFacts(plates,q=>q.plateColorCode==='49'&&++calls49>1?timeout():noRecord);
 assert.equal(calls49,2);assert.equal(first412.facts['vehicle.foundUnderOtherCategory'],false);
});
