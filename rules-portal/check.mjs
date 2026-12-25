import { runLookups,issueType,publicRecord } from './lookups.mjs';
import { buildFacts } from './facts.mjs';
import { evaluate,noDetailsFallback } from './engine.mjs';

/**
 * Checks one ticket: reads its identifiers and issue type, runs the lookups, evaluates the rules in order, then the
 * built-in fallback (engine.mjs noDetailsRule). Used by the Check tab and the rule test, in mock and real mode.
 */
export async function checkTicket(ticket,{rules,client,catalog,mode,onEvent=()=>{}}){
 const read={issueType:issueType(ticket),identifiers:null};
 const lookup=await runLookups(ticket,client,{onEvent});read.identifiers=lookup.identifiers;
 const {facts,sources}=buildFacts({applicationId:lookup.identifiers.applicationId,records:lookup.records});catalog.learn(facts);
 const factSources=Object.fromEntries(Object.entries(sources).map(([fact,source])=>[fact,{source}]));onEvent({type:'facts',facts,sources:factSources});
 const {results,match}=evaluate(rules,read.issueType,facts,sources);
 const fallback=noDetailsFallback({identifiers:lookup.identifiers,issueType:read.issueType,match});
 onEvent({type:'results',results,match,fallback});
 return {mode,read,lookups:lookup.records.map(publicRecord),skipped:lookup.skipped,facts,factSources,results,match,fallback};
}
