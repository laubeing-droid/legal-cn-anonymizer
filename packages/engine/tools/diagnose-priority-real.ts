import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {NerWorkerClient} from '../src/ner/client.ts';
import {resolveNerModelSource} from '../src/ner/model-source.ts';
import {runRules} from '../src/rules/engine.ts';
import {loadCanon} from '../src/rules/canon.ts';
import {mergeRuleAndNerSpans} from '../src/engine.ts';
import {arbitratePrioritySpans,ruleSignal,type PrioritySpan} from '../src/priority.ts';
const workspace=resolve(import.meta.dirname,'../../../..'),out=join(workspace,'施工门禁/priority-real-diagnostics');mkdirSync(out,{recursive:true});
const docs=[
 {id:'structured-phone-in-model-org',text:'被告深圳市13824681357有限公司于昨日提交答辩意见。'},
 {id:'structured-id-in-model-org',text:'被告深圳市430102198904230015有限公司于昨日提交答辩意见。'},
 {id:'court-full-name',text:'本案由广东省珠海市香洲区人民法院受理，申请人提交了书面材料。'},
 {id:'law-firm-full-name',text:'委托诉讼代理机构广东望岫律师事务所提交了委托手续。'},
 {id:'judge-no-colon',text:'审判员皇甫闻臻，书记员南宫序屿。'},
 {id:'lawyer-no-colon',text:'委托诉讼代理人皇甫闻臻，广东望岫律师事务所律师。'},
 {id:'private-person-vs-judge',text:'原告皇甫闻臻到庭，审判员南宫序屿依法组织双方举证。'},
];
const model=await resolveNerModelSource(),client=new NerWorkerClient({modelDir:model.dir,vaultRoot:join(out,'empty-vault')});
const canon=loadCanon();const results=[];
try{for(const doc of docs){const ner=await client.infer(doc.text);if(!ner.ok)throw Error('actual_ner_'+ner.code);const rules=runRules(doc.text,undefined,{checksumCandidates:true,personSpans:ner.spans.filter(s=>s.type==='PER'),organizationSpans:ner.spans.filter(s=>s.type==='ORG')});const candidate:PrioritySpan[]=[...rules.map(s=>({...s,codeLabel:s.codeLabel,provenance:s.reason?'checksumCandidate' as const:'ruleOverride' as const,signal:ruleSignal(s)})),...ner.spans.map(s=>({...s,type:({PER:'name',ORG:'org_suffix',address:'address_label'} as Record<string,string>)[s.type]??s.type,track:s.type==='address'?'mask' as const:'replace' as const,codeLabel:s.type,provenance:'defaultMasked' as const,signal:'model-hesitant' as const}))];results.push({...doc,actualNer:ner.spans,rules,legacyMerge:mergeRuleAndNerSpans(rules,ner.spans,canon),newPriority:arbitratePrioritySpans(candidate),nerMeta:ner.meta});console.log(JSON.stringify({diagnosticCompleted:results.length,total:docs.length,id:doc.id,modelSpans:ner.spans.length}));}}finally{await client.dispose();}
writeFileSync(join(out,'actual-traces.json'),JSON.stringify({status:'ACTUAL_NER_DEVELOPMENT_DIAGNOSTIC',qualification:false,mocked:false,blindDataRead:false,results},null,2)+'\n',{mode:0o600});
for(const row of results){
 if(row.id.startsWith('structured-')){
  const type=row.id.includes('phone')?'phone':'id_card',rule=row.rules.find(r=>r.type===type)!;
  assert.ok(rule);assert.ok(row.newPriority.some(s=>s.type===type&&s.start===rule.start&&s.end===rule.end));
  assert.ok(row.actualNer.some(s=>s.type==='ORG'&&s.start<rule.start&&s.end>rule.end));
 }else if(row.id==='private-person-vs-judge'){
  const people=row.actualNer.filter(s=>s.type==='PER');assert.equal(people.length,2);
  assert.ok(row.newPriority.some(s=>s.start===people[0].start&&s.end===people[0].end&&s.track!=='keep'));
  assert.ok(row.newPriority.some(s=>s.start===people[1].start&&s.end===people[1].end&&s.track==='keep'));
 }else for(const n of row.actualNer)assert.ok(row.newPriority.some(s=>s.start===n.start&&s.end===n.end&&s.track==='keep'),row.id);
}
writeFileSync(join(out,'assertions.json'),JSON.stringify({actualNerCases:results.length,passed:true,fullProductionRenderingTest:false,modelQualityQualified:false},null,2)+'\n',{mode:0o600});
console.log(JSON.stringify({actualNerAssertions:results.length,passed:true}));
