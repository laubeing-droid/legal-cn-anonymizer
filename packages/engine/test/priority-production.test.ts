import assert from 'node:assert/strict';
import {test} from 'node:test';
import {arbitratePrioritySpans,calibratedTier,ruleSignal,type PrioritySpan,type EntropyCalibration} from '../src/priority.ts';
import {runRules} from '../src/rules/engine.ts';
const model=(start:number,end:number,confident=false):PrioritySpan=>({start,end,type:'name',track:'replace',codeLabel:'姓名',provenance:confident?'modelConfirmed':'defaultMasked',signal:confident?'model-confident':'model-hesitant'});

test('PC1/9 actual structured scan survives containing semantic span without losing remaining protection',()=>{
 const text='联系人身份证号：430102198904230015，其他姓名';
 const rule=runRules(text).find(s=>s.type==='id_card')!;
 const result=arbitratePrioritySpans([{...rule,provenance:'ruleOverride',signal:ruleSignal(rule)},model(0,text.length)]);
 assert.deepEqual(result.map(s=>[s.start,s.end,s.signal]),[[0,rule.start,'model-hesitant'],[rule.start,rule.end,'structured-rule'],[rule.end,text.length,'model-hesitant']]);
 assert.equal(result[1].ruleId,'id.card.18');
 assert.deepEqual(result[1].sourceSpans,[{start:rule.start,end:rule.end,type:rule.type,ruleId:rule.ruleId}]);
});

test('PC2/4 confident semantic model wins semantic rule; hesitant model leaves rule disposition',()=>{
 const rule:PrioritySpan={start:0,end:10,type:'address_label',track:'mask',codeLabel:'住址',provenance:'ruleOverride',signal:'semantic-rule'};
 assert.equal(arbitratePrioritySpans([rule,model(2,7,true)])[1].provenance,'modelConfirmed');
 assert.deepEqual(arbitratePrioritySpans([rule,model(2,7)]).map(s=>[s.start,s.end,s.provenance]),[[0,10,'ruleOverride']]);
});

test('PC3/5/6 universe miss is absence, strict hesitation actually carries review required',()=>{
 assert.equal(arbitratePrioritySpans([model(0,2,true)])[0].provenance,'modelConfirmed');
 assert.equal(arbitratePrioritySpans([model(0,2)])[0].reviewRequired,false);
 assert.equal(arbitratePrioritySpans([model(0,2)],true)[0].reviewRequired,true);
});

test('PC8/9 crossing structure remains wholly protected and honestly requires classification review',()=>{
 const a:PrioritySpan={...model(0,8),signal:'structured-rule',provenance:'ruleOverride',type:'id_card'};
 const b:PrioritySpan={...a,start:5,end:12,type:'bank_account'};
 const result=arbitratePrioritySpans([a,b,model(1,11,true)]);
 assert.deepEqual(result.map(s=>[s.start,s.end]),[[0,12]]);
 assert.equal(result[0].sourceSpans.length,2);
 assert.equal(result[0].reviewRequired,true);
});

test('PC7 missing, unqualified, identity mismatch and score boundary cannot pretend confident',()=>{
 const identity={modelSha256:'a'.repeat(64),rulesSha256:'b'.repeat(64)};
 const good:EntropyCalibration={schema:'ner-entropy-calibration-v1',...identity,qualified:true,thresholds:{PER:{maxEntropy:.2,heldoutConfirmed:300,heldoutErrors:0,precisionLower95:.99006}}};
 assert.equal(calibratedTier('PER',.1,good,identity),'modelConfirmed');
 for(const value of [.2,.3,Number.NaN,undefined,-.1])assert.equal(calibratedTier('PER',value,good,identity),'defaultMasked');
 assert.equal(calibratedTier('PER',.1,undefined,identity),'defaultMasked');
 assert.equal(calibratedTier('PER',.1,{...good,qualified:false},identity),'defaultMasked');
 assert.equal(calibratedTier('PER',.1,good,{...identity,modelSha256:'different'}),'defaultMasked');
 assert.equal(calibratedTier('PER',.1,{...good,modelSha256:'',rulesSha256:''},{modelSha256:'',rulesSha256:''}),'defaultMasked');
});

test('PC10 explicit fact KEEP beats even confident semantic model',()=>{
 const keep:PrioritySpan={...model(0,3),signal:'keep-rule',provenance:'ruleOverride',track:'keep',type:'court_actor'};
 assert.equal(arbitratePrioritySpans([keep,model(0,3,true)])[0].track,'keep');
});
