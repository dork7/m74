import {test} from 'vitest';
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
 const third=evaluate(seedRules,'Renew permit',{'permit.inActiveList':true,'permit.isRenewable':false,'permit.expiryDate':'2027-07-15'},{},now);assert.equal(third.match.ruleId,'r3');assert.match(third.match.reply,/2027\/07\/15/);assert.equal(third.results.find(r=>r.ruleId==='r3').conditions[2].actual,'2027-07-15');
});
test('first matching rule wins and unknown is reported',()=>{
 const rules=[{...seedRules[0],issueType:'any',conditions:[{fact:'x',op:'equals',value:1}]},{...seedRules[1],issueType:'any',conditions:[{fact:'y',op:'equals',value:2}]}];
 const r=evaluate(rules,'any',{x:1,y:2});assert.equal(r.match.ruleId,'r1');assert.deepEqual(r.results.map(x=>x.status),['matched','matched']);
 const u=evaluate(rules,'any',{x:1});assert.equal(u.results[1].status,'could-not-check');
});

// Ordered comparisons: strict > and <, inclusive >= and <=, at the boundaries.
const cmp=(op,actual,value,facts={})=>conditionResult({fact:'x',op,value},{x:actual,...facts},{},now).pass;
test('numbers at the boundary: one below, equal, one above',()=>{
 assert.deepEqual([1,2,3].map(n=>cmp('greaterThan',n,'2')),[false,false,true]);
 assert.deepEqual([1,2,3].map(n=>cmp('atLeast',n,'2')),[false,true,true]);
 assert.deepEqual([1,2,3].map(n=>cmp('lessThan',n,'2')),[true,false,false]);
 assert.deepEqual([1,2,3].map(n=>cmp('atMost',n,'2')),[true,true,false]);
 assert.equal(cmp('greaterThan','3','2'),true);
});
test('dates against a fixed date in any input format',()=>{
 assert.deepEqual(['2027-07-14','2027-07-15','2027-07-16'].map(d=>cmp('greaterThan',d,'2027-07-15')),[false,false,true]);
 assert.deepEqual(['2027-07-14','2027-07-15','2027-07-16'].map(d=>cmp('lessThan',d,'2027/07/15')),[true,false,false]);
 assert.equal(cmp('atLeast','2027/07/15','15/07/2027'),true);
});
test('dates against today plus or minus N days',()=>{
 // now is 2026-12-22, so today + 30 is 2027-01-21 and today - 30 is 2026-11-22
 assert.deepEqual(['2027-01-20','2027-01-21','2027-01-22'].map(d=>cmp('greaterThan',d,'today + 30')),[false,false,true]);
 assert.deepEqual(['2026-11-21','2026-11-22','2026-11-23'].map(d=>cmp('lessThan',d,'today - 30')),[true,false,false]);
 assert.deepEqual(['2026-12-21','2026-12-22','2026-12-23'].map(d=>cmp('greaterThan',d,'today')),[false,false,true]);
 assert.equal(conditionResult({fact:'x',op:'greaterThan',value:'today + 30'},{x:'2027-01-22'},{},now).target,'2027-01-21');
});
test('fact-to-fact comparisons, dates and numbers',()=>{
 const start={'request.permitStartDate':'2026-12-08'};
 assert.deepEqual(['2026-12-07','2026-12-08','2026-12-09'].map(d=>cmp('lessThan',d,'request.permitStartDate',start)),[true,false,false]);
 assert.deepEqual(['2026-12-07','2026-12-08','2026-12-09'].map(d=>cmp('greaterThan',d,'request.permitStartDate',start)),[false,false,true]);
 assert.deepEqual([2,3,4].map(n=>cmp('greaterThan',n,'permit.limit',{'permit.limit':3})),[false,false,true]);
 const r=conditionResult({fact:'x',op:'lessThan',value:'request.permitStartDate'},{x:'2022-07-15',...start},{'request.permitStartDate':'Permit request'},now);
 assert.equal(r.target,'2026-12-08');assert.equal(r.targetFact,'request.permitStartDate');assert.equal(r.targetSource,'Permit request');
});
test('missing or unparseable values are unknown, never a pass',()=>{
 for(const op of ['greaterThan','atLeast','lessThan','atMost']){
  assert.equal(cmp(op,'abc','2'),null);
  assert.equal(cmp(op,5,'abc'),null);
  assert.equal(cmp(op,'2027-01-01','5'),null,'date vs number');
  assert.equal(cmp(op,'2027-01-01','request.missingDate'),null);
  assert.equal(cmp(op,'',''),null);
  assert.equal(conditionResult({fact:'x',op},{}).pass,null);
 }
 assert.equal(conditionResult({fact:'x',op:'greaterThan',value:'y.date'},{x:'2027-01-01','y.date':'2026-01-01'},{'y.date':'failed'},now).pass,null);
 assert.equal(cmp('dateBeforeToday','not a date',''),null);
});
