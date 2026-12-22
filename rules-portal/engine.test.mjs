import test from 'node:test';
import assert from 'node:assert/strict';
import {conditionResult,evaluate} from './engine.mjs';
import {seedRules} from './store.mjs';

const now=new Date('2026-12-22T00:00:00Z');
const cases=[
 ['equals','abc','ABC',true],['notEquals','abc','def',true],['oneOf','b','a, b, c',true],
 ['isEmpty','',undefined,true],['isNotEmpty','x',undefined,true],['isTrue',true,undefined,true],['isFalse',false,undefined,true],
 ['atLeast',5,'4',true],['atMost',5,'6',true],['contains','Some TEXT','text',true],
 ['dateBeforeToday','2026-12-21',undefined,true],['dateOnOrAfterToday','2026-12-22',undefined,true],
 ['exists','x',undefined,true],['missing','',undefined,true],
 ['dateBeforeToday','2026-12-23',undefined,false],['dateOnOrAfterToday','2026-12-21',undefined,false],
];
for(const [op,actual,value,expected] of cases)test(`operator ${op}: ${JSON.stringify(actual)}`,()=>{assert.equal(conditionResult({fact:'x',op,value},{x:actual},{x:'Permit request'},now).pass,expected)});
test('missing and failed facts are unknown, including missing operator',()=>{
 assert.equal(conditionResult({fact:'x',op:'missing'},{}).pass,null);
 assert.equal(conditionResult({fact:'x',op:'isFalse'},{x:false},{x:'failed'}).pass,null);
});
test('seed rules match in order with filled replies',()=>{
 const first=evaluate(seedRules,'View or download the document',{'permit.inActiveList':false,'request.itcReferenceNumber':'REF'},{},now);assert.equal(first.match.ruleId,'r1');assert.match(first.match.reply,/REF/);
 const second=evaluate(seedRules,'Add or verify a vehicle',{'vehicle.errorCode':412,'vehicle.foundUnderOtherCategory':true},{},now);assert.equal(second.match.ruleId,'r2');
 const third=evaluate(seedRules,'Renew permit',{'permit.inActiveList':true,'permit.isRenewable':false,'permit.expiryDate':'2027-07-15'},{},now);assert.equal(third.match.ruleId,'r3');assert.match(third.match.reply,/2027\/07\/15/);assert.equal(third.results[2].conditions[2].actual,'2027-07-15');
});
test('first matching rule wins and unknown is reported',()=>{
 const rules=[{...seedRules[0],issueType:'any',conditions:[{fact:'x',op:'equals',value:1}]},{...seedRules[1],issueType:'any',conditions:[{fact:'y',op:'equals',value:2}]}];
 const r=evaluate(rules,'any',{x:1,y:2});assert.equal(r.match.ruleId,'r1');assert.deepEqual(r.results.map(x=>x.status),['matched','matched']);
 const u=evaluate(rules,'any',{x:1});assert.equal(u.results[1].status,'could-not-check');
});
