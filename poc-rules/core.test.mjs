import { test, expect } from 'vitest';
import { cleanRules, verify, checkIssue, identifiers } from './core.mjs';
const expiry={lookup:'permit',field:'expiryDate',condition:'is before today'};
test('expiry field is permitted and unavailable fields are unticked',()=>{
 expect(cleanRules([expiry])[0]).toEqual({...expiry,noField:false});
 expect(cleanRules([{lookup:'permit',field:'downloadError',condition:'clear cache'}])[0].noField).toBe(true);
});
test('quoted proof must match the named response field',()=>{
 const response={data:{expiryDate:'2025-01-01'}};
 expect(verify(expiry,response,{field:'expiryDate',value:'2025-01-01',holds:true}).status).toBe('passed');
 expect(verify(expiry,response,{field:'expiryDate',value:'2020-01-01',holds:true}).status).toBe('couldnt');
 expect(verify(expiry,response,{field:'other',value:'2025-01-01',holds:true}).status).toBe('couldnt');
});
test('fake lookup error is Couldn\'t check and only one call occurs',async()=>{
 let calls=0;const ai={embed:async()=>[1],decide:async(r,i,lookup)=>{await lookup();return {answer:{field:r.field,value:'2025-01-01',holds:true},response:{expiryDate:'2025-01-01'}}}};
 const client={permitRequest:async()=>{calls++;throw Error('fake timeout')}};
 const rows=[{id:1,text:'permit expired',reply:'Renew permit',tags:['permit'],rules:[expiry,expiry],embedding:[1]}];
 const result=await checkIssue({issue:'permit expired',ids:{applicationId:'FAKE-000001'},rows,ai,client});
 expect(result[0].category).toBe("Couldn't check");expect(calls).toBe(1);
});
test('blank page issue stays text match only',async()=>{
 const rows=[{id:1,text:'blank page downloading approved permit; clear browser cache',reply:'Clear cache',tags:['download','permit'],rules:[],embedding:[1,0]},{id:2,text:'vehicle registration expired',reply:'Renew vehicle',tags:['vehicle'],rules:[{lookup:'vehicle',field:'expiryDate',condition:'before today'}],embedding:[0,1]}];
 const ai={embed:async()=>[1,0]};const result=await checkIssue({issue:'blank page when downloading approved permit',ids:{},rows,ai,client:{}});
 expect(result[0].category).toBe('Text match only');expect(result[0].reply).toBe('Clear cache');
});
test('identifiers are picked from made-up issue',()=>{
 expect(identifiers('Application PSMCD-000000001 for 784000000000001').applicationId).toBe('PSMCD-000000001');
});

test('verified fake permit lookup produces Matches',async()=>{
 let calls=0;const response={data:{expiryDate:'2025-03-01'}};const ai={embed:async()=>[1],decide:async(r,i,lookup)=>({answer:{field:'data.expiryDate',value:'2025-03-01',holds:true},response:await lookup()})};const client={permitRequest:async()=>{calls++;return response}};const rows=[{id:1,text:'expired parking permit',reply:'Renew permit',tags:['permit'],rules:[expiry],embedding:[1]}];const result=await checkIssue({issue:'expired permit',ids:{applicationId:'FAKE-000001'},rows,ai,client});expect(result[0].category).toBe('Matches');expect(result[0].verdicts[0].value).toBe('2025-03-01');expect(calls).toBe(1);
});
