import assert from 'node:assert/strict';
import {appendFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createEngine,assessDelivery} from '../src/engine.ts';
import {compileCustomRules,emptyRulesStore} from '../src/rules/custom.ts';
import {loadCanon} from '../src/rules/canon.ts';
import type {EntropyCalibration} from '../src/priority.ts';
const workspace=resolve(import.meta.dirname,'../../../..'),out=join(workspace,'施工门禁/priority-engine-integration');mkdirSync(out,{recursive:true});
const semanticVerifierDir=join(workspace,'legal-cn-anonymizer/models/ner/gliner-medium-v21-onnx');
const cases=[
 {id:'phone-contained-in-model-org',text:'🧾被告深圳市13824681357有限公司于昨日提交答辩意见。',structured:{type:'phone',surface:'13824681357'}},
 {id:'id-contained-in-model-org',text:'🧾被告深圳市430102198904230015有限公司于昨日提交答辩意见。',structured:{type:'id_card',surface:'430102198904230015'}},
 {id:'court-full-name',text:'本案由广东省珠海市香洲区人民法院受理，申请人提交了书面材料。',keepWhole:true},
 {id:'law-firm-full-name',text:'委托诉讼代理机构广东望岫律师事务所提交了委托手续。',keepWhole:true},
 {id:'judge-no-colon',text:'审判员皇甫闻臻，书记员南宫序屿。',keepWhole:true},
 {id:'lawyer-suffix',text:'委托诉讼代理人皇甫闻臻，广东望岫律师事务所律师。',keepWhole:true},
 {id:'private-person-and-judge',text:'原告皇甫闻臻到庭，审判员南宫序屿依法组织双方举证。',privateName:'皇甫闻臻',judgeName:'南宫序屿'},
];
const records:unknown[]=[];
const engine=createEngine({mode:'alias',semanticVerifierDir});
try{for(const c of cases){const r=await engine.scrubText(c.text);assert.ok(r.receipt.ner.available,'actual_ner_unavailable');assert.ok(/^[a-f0-9]{64}$/i.test(r.receipt.nerMeta?.modelSha256??''),'actual_worker_model_identity_missing');assert.ok(r.receipt.verify.coverage.heterogeneousNerVerifier,'independent_model_not_used');
 assert.ok(r.receipt.spans.every(s=>s.provenance!=='modelConfirmed'),'unqualified_model_marked_confident');
 for(let i=0;i<r.receipt.spans.length;i++){const s=r.receipt.spans[i];assert.ok(s.sourceSpans?.length,'source_provenance_missing');if(i)assert.ok(r.receipt.spans[i-1].end<=s.start,'output_spans_overlap');assert.ok(!/[\uD800-\uDBFF]/.test(c.text[s.end-1]),'end_splits_surrogate');assert.ok(!/[\uDC00-\uDFFF]/.test(c.text[s.start]),'start_splits_surrogate');if(s.provenance==='defaultMasked'){assert.ok(s.action==='fullMask','alias_hesitation_not_irreversible');assert.ok(!s.reversible,'hesitation_alias_reversible');}}
 if(c.structured){const start=c.text.indexOf(c.structured.surface),end=start+c.structured.surface.length;assert.ok(r.receipt.spans.some(s=>s.type===c.structured!.type&&s.start===start&&s.end===end&&s.provenance==='ruleOverride'),'structured_identifier_not_whole');const covering=r.receipt.spans.filter(s=>s.start<end+4&&s.end>start-3);assert.ok(covering.some(s=>s.end===start)&&covering.some(s=>s.start===end),'semantic_remainders_lost');}
 if(c.keepWhole)assert.ok(r.text===c.text,'owner_keep_track_changed');
 if(c.privateName){assert.ok(!r.text.includes(c.privateName),'private_name_leaked');assert.ok(r.text.includes(c.judgeName!),'judge_name_modified');}
 assert.ok(assessDelivery(r.receipt).status!=='ready','unqualified_verifier_auto_released');const record={id:c.id,receipt:r.receipt,output:r.text,decision:assessDelivery(r.receipt)};records.push(record);appendFileSync(join(out,'completed-case-attempts.jsonl'),JSON.stringify(record)+'\n',{mode:0o600});console.log(JSON.stringify({integrationCase:c.id,passed:true}));}}finally{await engine.dispose();}
// Negative identity test: the deliberately false qualification claim must not permit confidence.
const bad:EntropyCalibration={schema:'ner-entropy-calibration-v1',qualified:true,modelSha256:'0'.repeat(64),rulesSha256:loadCanon().sourceSha256,thresholds:Object.fromEntries(['PER','ORG','address'].map(type=>[type,{maxEntropy:1,heldoutConfirmed:1000,heldoutErrors:0,precisionLower95:.997}]))};
const strict=createEngine({mode:'alias',strictReview:true,calibration:bad,semanticVerifierDir});
try{const r=await strict.scrubText(cases[6].text);assert.ok(r.receipt.ner.available);assert.ok(r.receipt.spans.some(s=>s.provenance==='defaultMasked'&&s.reviewRequired&&s.action==='fullMask'),'strict_mode_not_held');assert.ok(r.receipt.spans.every(s=>s.provenance!=='modelConfirmed'),'identity_mismatch_confident');assert.ok(assessDelivery(r.receipt).status!=='ready');records.push({id:'strict-and-mismatched-calibration',receipt:r.receipt,decision:assessDelivery(r.receipt),calibrationTestType:'deliberately invalid identity negative control, not actual qualified calibration'});}finally{await strict.dispose();}
const store=emptyRulesStore();store.blacklist=['皇甫闻臻'];const blacklist=createEngine({mode:'full',customRules:compileCustomRules(store),semanticVerifierDir});
try{const r=await blacklist.scrubText('原告皇甫闻臻到庭，货款金额为128640元，签订于2025年7月16日。');assert.ok(r.receipt.ner.available);assert.ok(!r.text.includes('皇甫闻臻'));assert.ok(r.text.includes('128640元')&&r.text.includes('2025年7月16日'),'keep_facts_changed');assert.ok(r.receipt.spans.some(s=>s.ruleId?.startsWith('blacklist')),'blacklist_provenance_absent');records.push({id:'deterministic-protection-monotonicity',receipt:r.receipt,decision:assessDelivery(r.receipt)});}finally{await blacklist.dispose();}
writeFileSync(join(out,'actual-receipts.json'),JSON.stringify(records,null,2)+'\n',{mode:0o600});
writeFileSync(join(out,'summary.json'),JSON.stringify({status:'MECHANISM_CHECKS_PASSED_KNOWN_MODEL_MISS_RETAINED',actualCases:records.length,knownModelMiss:{primarySpans:0,semanticResidual:0,source:'strict-failed-receipt.json',description:'A separate short synthetic plaintiff sentence produced no primary span and no semantic residual; not a zero-leak success, delivery still review_required.'},modelQualityQualified:false,mocked:false,PC1:'actual whole identifiers preserved',PC2:'confident branch NOT_RUN until actual calibration qualified; no forged confidence',PC3:'miss plus actual model retained as protected hesitant when actually detected',PC4:'actual deterministic hits beat hesitant models',PC5:'alias hesitation fullMask irreversible, delivery still subject to actual verifier qualification',PC6:'strict actual hesitation requires review and not ready',PC7:'actual worker SHA plus actual canon SHA; deliberate mismatched artifact never confident',PC8:'actual blacklist preserves protection',PC9:'actual nested model/identifier, semantic remainders, Unicode and disjoint offsets',PC10:'actual judge/lawyer/public-name KEEP and mixed private person protected',blindDataRead:false},null,2)+'\n',{mode:0o600});
console.log(JSON.stringify({integrationCases:records.length,passed:true,actualModelQualified:false}));
