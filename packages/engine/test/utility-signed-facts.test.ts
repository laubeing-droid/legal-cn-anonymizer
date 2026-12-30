import assert from 'node:assert/strict';
import {test} from 'node:test';
import {verifyUtilityConservation} from '../src/verify/verify.ts';

test('pure utility preserves explicit ASCII money signs before and after existing currencies',()=>{
 const forms=[
  {prefix:'',amount:'100元'},
  ...['人民币','￥','¥','RMB'].flatMap(prefix=>[{prefix,amount:'100元'},{prefix,amount:'壹佰元'}]),
  {prefix:'',amount:'壹佰元'},
  ...['USD','EUR','GBP','JPY','CNY','$','€','£'].map(prefix=>({prefix,amount:'100.25'})),
 ];
 for(const {prefix,amount} of forms)for(const sign of ['-','+'])for(const signed of new Set([sign+prefix+amount,prefix+sign+amount,sign+' '+prefix+amount,prefix+' '+sign+' '+amount])){
  const unsigned=prefix+amount;
  assert.equal(verifyUtilityConservation(signed,signed).utility,'pass','unchanged signed fact');
  assert.equal(verifyUtilityConservation(signed,unsigned).moneyInvariantFailures,1,'sign removal changes a fact');
  assert.equal(verifyUtilityConservation(unsigned,signed).moneyInvariantFailures,1,'sign addition changes a fact');
  assert.equal(verifyUtilityConservation(signed,signed.replace(sign,sign==='-'?'+':'-')).moneyInvariantFailures,1,'sign reversal changes a fact');
 }
});

test('pure utility retains signed multiplicity, currencies and existing amount values',()=>{
 for(const [before,after,count] of [
  ['-100元；-100元','-100元',1],['-100元','-100元；-100元',1],
  ['USD-100','EUR-100',1],['-￥100元','-¥100元',1],
  ['人民币-壹佰元','-壹佰元',1],['-人民币壹佰元','-人民币贰佰元',1],
  ['-100元；+100元','100元；100元',2],
 ] as const){assert.equal(verifyUtilityConservation(before,after).moneyInvariantFailures,count);assert.equal(verifyUtilityConservation(after,before).moneyInvariantFailures,count);}
 // Narrative debt/negation words are not inferred to be numeric signs.
 assert.equal(verifyUtilityConservation('负债100元','债务100元').utility,'pass');
 assert.equal(verifyUtilityConservation('不支付100元','支付100元').utility,'pass');
});

test('pure utility ignores matched whitespace without changing date or money values',()=>{
 const equivalent=[
  ['100\n元','100元'],['人民币\t100\r\n万元','人民币100万元'],
  ['USD\n100','USD 100'],['$\t100','$ 100'],['100\u00a0元','100元'],
  ['2025年\n1月\t10日','2025年1月10日'],
  ['March\n3,\t2027','March 3, 2027'],['2025年\u20281月10日','2025年1月10日'],
 ];
 for(const [before,after] of equivalent){assert.equal(verifyUtilityConservation(before,after).utility,'pass');assert.equal(verifyUtilityConservation(after,before).utility,'pass');}
 for(const [before,after] of [
  ['100\n万元','100元'],['100\n元','101元'],['USD\n100','EUR 100'],
  ['2025年\n1月10日','2025年1月11日'],['March\n3,\t2027','March 4, 2027'],
  ['100\n元；100元','100元'],['2025年\n1月10日；2025年1月10日','2025年1月10日'],
 ]){assert.equal(verifyUtilityConservation(before,after).utility,'fail');assert.equal(verifyUtilityConservation(after,before).utility,'fail');}
});

test('pure utility keeps existing birth-date exceptions separate from legal dates across lines',()=>{
 assert.equal(verifyUtilityConservation('出生日期1991年\n4月23日。签署2025年\n1月10日。','出生日期〈已隐去〉。签署2025年1月10日。').utility,'pass');
 assert.equal(verifyUtilityConservation('出生日期2025年\n1月10日。签署2025年\n1月10日。','出生日期〈已隐去〉。签署〈已隐去〉。').legalDateInvariantFailures,1);
});

test('pure utility retains explicit Unicode/fullwidth signs and Chinese numeric sign words literally',()=>{
 for(const [signed,unsigned] of [
  ['−100元','100元'],['－100元','100元'],['负壹佰元','壹佰元'],
  ['＋100元','100元'],['正壹佰元','壹佰元'],
  ['−人民币100元','人民币100元'],['人民币−100元','人民币100元'],
  ['－￥100元','￥100元'],['￥－100元','￥100元'],
  ['－USD100','USD100'],['USD－100','USD100'],
  ['＋人民币壹佰元','人民币壹佰元'],['人民币＋壹佰元','人民币壹佰元'],
  ['负人民币壹佰元','人民币壹佰元'],['人民币负壹佰元','人民币壹佰元'],
  ['正人民币100元','人民币100元'],['人民币正100元','人民币100元'],
 ]){
  assert.equal(verifyUtilityConservation(signed,signed).utility,'pass');
  assert.equal(verifyUtilityConservation(signed,unsigned).moneyInvariantFailures,1);
  assert.equal(verifyUtilityConservation(unsigned,signed).moneyInvariantFailures,1);
  assert.equal(verifyUtilityConservation(signed+'；'+signed,signed).moneyInvariantFailures,1);
 }
});

test('pure utility neither folds sign glyphs nor interprets narrative negation as a numeric sign',()=>{
 for(const [before,after] of [
  ['−100元','-100元'],['－100元','-100元'],['＋100元','+100元'],
  ['负壹佰元','-壹佰元'],['正壹佰元','+壹佰元'],
  ['负壹佰元','正壹佰元'],['－100元','＋100元'],
  ['USD－100','EUR－100'],['人民币负壹佰元','人民币负贰佰元'],
 ]){assert.equal(verifyUtilityConservation(before,after).moneyInvariantFailures,1);assert.equal(verifyUtilityConservation(after,before).moneyInvariantFailures,1);}
 assert.equal(verifyUtilityConservation('负债100元','债务100元').utility,'pass');
 assert.equal(verifyUtilityConservation('不支付100元','支付100元').utility,'pass');
 assert.equal(verifyUtilityConservation('正好100元','恰好100元').utility,'pass');
});

test('pure utility does not capture Chinese sign characters at narrative word endings',()=>{
 for(const [before,after] of [['甲方承担100元','甲方担负100元'],['记载100元','更正100元']]){
  assert.equal(verifyUtilityConservation(before,after).utility,'pass');
  assert.equal(verifyUtilityConservation(after,before).utility,'pass');
 }
});

test('pure utility applies a Han boundary only to Chinese numeric prefixes, keeping currency prefixes and math signs',()=>{
 for(const [signed,unsigned] of [
  ['负100元','100元'],['正壹佰元','壹佰元'],['金额：负100元','金额：100元'],
  ['\n负100元','\n100元'],['人民币负100元','人民币100元'],['USD正100','USD100'],
  ...['-','+','−','－','＋'].map(sign=>['应付'+sign+'100元','应付100元']),
 ]){assert.equal(verifyUtilityConservation(signed,unsigned).moneyInvariantFailures,1);assert.equal(verifyUtilityConservation(unsigned,signed).moneyInvariantFailures,1);}
});

test('pure utility retains Han signs after explicit amount and balance fields without including labels in the multiset',()=>{
 for(const [before,after] of [
  ['余额负100元','余额100元'],['金额为正100元','金额为100元'],
  ['金额为负100元','金额为100元'],['金额：负壹佰元','金额：壹佰元'],
  ['余额 是 正100元','余额 是 100元'],['金额 \t为 \n负100元','金额 \t为 \n100元'],
  ['余额\t：\n负壹佰元','余额\t：\n壹佰元'],
 ]){assert.equal(verifyUtilityConservation(before,after).moneyInvariantFailures,1);assert.equal(verifyUtilityConservation(after,before).moneyInvariantFailures,1);}
 for(const [before,after] of [['余额负100元','金额为负100元'],['余额正壹佰元','金额：正壹佰元']]){
  assert.equal(verifyUtilityConservation(before,after).utility,'pass');assert.equal(verifyUtilityConservation(after,before).utility,'pass');
 }
});

test('known scope boundary: other embedded Han sign prose is not natural-language parsed',()=>{
 // This actual pass remains a recorded coverage limit, not qualification.
 for(const [before,after] of [['𠀀负100元','𠀀100元']]){
  assert.equal(verifyUtilityConservation(before,after).utility,'pass');
  assert.equal(verifyUtilityConservation(after,before).utility,'pass');
 }
});
