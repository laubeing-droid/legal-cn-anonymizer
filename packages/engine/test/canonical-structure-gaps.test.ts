import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runRules,scanCategoryStructural} from '../src/rules/engine.ts';
import {loadCanon,luhnValid} from '../src/rules/canon.ts';

function protectedValue(text:string,value:string,type?:string){
 const start=text.indexOf(value),end=start+value.length;assert.ok(start>=0);
 for(const retainOverlaps of [false,true])assert.ok(runRules(text,undefined,{retainOverlaps}).some(hit=>hit.start===start&&hit.end===end&&hit.track!=='keep'&&!hit.reason&&(!type||hit.type===type)),'complete_protection_with_original_utf16_offsets');
}
function keptValue(text:string,value:string){
 const start=text.indexOf(value),end=start+value.length;assert.ok(start>=0);
 for(const retainOverlaps of [false,true])assert.ok(!runRules(text,undefined,{retainOverlaps}).some(hit=>hit.track!=='keep'&&hit.start<end&&start<hit.end),'keep_value_has_no_protect_overlap');
}

test('long bank accounts require an explicit account label, with adjacent money/date unchanged',()=>{
 const account='908172635409182736450';
 protectedValue('🧾银行账号：'+account+'，金额100元，签约日期2025年4月9日。',account,'bank_account');
 protectedValue('对公账户为'+account+'。',account,'bank_account');
 protectedValue('银行账号：9081726354091827364。','9081726354091827364','bank_account');
 keptValue('赔偿金额：'+account+'元。',account+'元');
 keptValue('附件序列为'+account+'。',account);
 keptValue('银行账号：'+account+'，金额100元，签约日期2025年4月9日。','100元');
 keptValue('银行账号：'+account+'，金额100元，签约日期2025年4月9日。','2025年4月9日');
});

test('legacy org identifiers and private domains are label-guided without claiming new checksums',()=>{
 const code='87654321-X',domain='archive-27.example.invalid';
 protectedValue('🧾组织机构代码：'+code+'。',code,'generic_no');
 protectedValue('组织机构代码证编号：A1234567-x。','A1234567-x','generic_no');
 keptValue('附件文字：'+code+'。',code);
 protectedValue('个人专属域名：'+domain+'。',domain,'url');
 protectedValue('私有域名：'+domain+'。',domain,'url');
 keptValue('公共网站域名：'+domain+'。',domain);
 protectedValue('统一社会信用代码：91330106MA2ABC1236。','91330106MA2ABC1236','uscc');
 assert.ok(!runRules('统一社会信用代码：91330106MA2ABC123X。').some(hit=>hit.type==='uscc'));
});

test('minor individual-age prose and medical-card aliases retain existing scopes',()=>{
 for(const text of ['该未成年人年满13周岁。','该人为未成年人，年满13周岁。','被害人系13周岁的未成年人。'])protectedValue('🧾'+text,'13','age');
 protectedValue('年龄：47。','47','age');
 for(const text of ['法律规定未满18周岁的人员应受保护。','未成年人年满16周岁可以办理。','工期13个月，保证期13年。'])assert.ok(!runRules(text).some(hit=>hit.type==='age'));
 for(const label of ['诊疗卡号','就诊卡号','住院号','门诊号'])protectedValue('🧾'+label+'：TREAT-20481257。','TREAT-20481257','medical_record');
 keptValue('示例模板：TREAT-20481257。','TREAT-20481257');
});

test('ethnicity accepts a delimited 人 suffix while retaining Han-word boundaries and nationality KEEP',()=>{
 for(const text of ['民族：畲族人。','民族：畲族，'])protectedValue('🧾'+text,'畲族','ethnicity');
 assert.ok(!runRules('汉族人民的历史研究。').some(hit=>hit.type==='ethnicity'));
 for(const value of ['中国','外国'])keptValue('国籍：'+value+'。',value);
 protectedValue('国籍：丹麦。','丹麦','nationality');
});

test('only fullwidth digits are mapped, and folded cards still pass real Luhn with original offsets',()=>{
 const fullwidth=(value:string)=>value.replace(/[0-9]/g,digit=>String.fromCharCode(digit.charCodeAt(0)+0xff10-0x30));
 protectedValue('🧾😀手机号：'+fullwidth('13912345678')+'。',fullwidth('13912345678'),'phone');
 for(const label of ['电话','联系电话'])protectedValue('🧾'+label+'：139 7654 2086。','139 7654 2086','phone');
 const card='4111111111111111';assert.ok(luhnValid(card));
 for(const value of [card,'4111 1111 1111 1111','4111\n1111 1111 1111',fullwidth('4111 1111 1111 1111')])protectedValue('🧾借记卡号：'+value+'。',value,'bank_card');
 assert.ok(!runRules('借记卡号：4111 1111 1111 1112。').some(hit=>hit.type==='bank_card'));
 assert.ok(!runRules('4111 1111 1111 1111').some(hit=>hit.type==='bank_card'));
 assert.equal(runRules('13824\n681357').length,0);
 const id=fullwidth('110105199003074210');protectedValue('🧾身份证号：'+id+'。',id,'id_card');
 const birthday=fullwidth('2000年2月29日');protectedValue('🧾出生日期：'+birthday+'。',birthday,'birth_date');
 keptValue('🧾签约日期：'+birthday+'。',birthday);
 const text='🧾'+fullwidth('13912345678'),hits=scanCategoryStructural(text,loadCanon(),'phone');assert.ok(hits.some(hit=>hit.start===2&&hit.end===13));
});

test('address clipping stops at a next monetary/date field and keeps English address commas',()=>{
 const address='海陵市春岚区澄明路18号';
 for(const tail of [',签约日期2025年4月9日。',';赔偿金额：100元。']){
  const text='🧾住址：'+address+tail;protectedValue(text,address,'address_label');
  keptValue(text,tail.includes('日期')?'2025年4月9日':'100元');
 }
 const english='12 Cedar Road, Unit 4, Lake Town';protectedValue('🧾住所：'+english+'。',english,'address_label');
});

test('empty address labels never consume the next OCR line or a purely blank value',()=>{
 for(const lineBreak of ['\n','\r\n','\r','\f','\v','\u0085','\u2028','\u2029']){
  for(const padding of ['','    ','\t\u3000']){
   const text='🧾原告送达地址：'+padding+lineBreak+'请求支付合成合同欠款1063.00元';
   assert.ok(!runRules(text,undefined,{retainOverlaps:true}).some(hit=>hit.type==='address_label'),'blank_address_does_not_capture_next_line');
   keptValue(text,'1063.00元');
   assert.ok(!runRules('被告住在'+padding+lineBreak+'请求确定开庭日期2025年4月9日。').some(hit=>hit.type==='address_label'));
  }
 }
 const address='海陵市春岚区澄明路18号';
 for(const space of [' ','\t','\u00a0','\u3000'])protectedValue('🧾送达地址'+space+'：'+space+address+'。',address,'address_label');
 // A genuine address on another line must use a separate structural/NER path;
 // this colon-only rule cannot distinguish it from a blank OCR value.
 assert.ok(!runRules('送达地址：\n'+address).some(hit=>hit.ruleId==='addr.label.colon'));
 protectedValue('🧾住在 '+address+'。',address,'address_label');
});

test('explicit next legal-fact labels do not depend on an ASCII digit value prefix',()=>{
 const address='云浦市清杉区望川路26号';
 for(const [label,value] of [['合同金额','叁仟元'],['赔偿金额','-450.00元'],['开庭日期','October 13, 2028'],['签约日期','二〇二八年十月十三日']]){
  const text='🧾住所：'+address+';'+label+'：'+value+'。';
  protectedValue(text,address,'address_label');keptValue(text,value);
 }
 const blank='住所：;合同金额：叁仟元。';keptValue(blank,'叁仟元');assert.ok(!runRules(blank).some(hit=>hit.type==='address_label'));
 const stillAddress='云浦市望川路26号,日期村12号';protectedValue('住所：'+stillAddress+'。',stillAddress,'address_label');
});

test('zero-width blank addresses are not values but a real value after formatting remains protected',()=>{
 for(const value of ['\u200b   ',' \u200b\t '])assert.ok(!runRules('住所：'+value+'。').some(hit=>hit.type==='address_label'));
 const value='\u200b云浦市清杉区望川路26号';protectedValue('🧾住所：'+value+'。',value,'address_label');
});

test('lawyer KEEP ends before a real private identifier without guessing a name length',()=>{
 const phone='13876543210',id='110105199003074210';
 for(const text of ['代理律师：顾雨笙 '+phone+'。','律师：顾雨笙('+phone+')。','代理律师：顾雨笙,电话'+phone+'。']){
  protectedValue('🧾'+text,phone,'phone');
  const start=('🧾'+text).indexOf(phone),end=start+phone.length;
  assert.ok(!runRules('🧾'+text,undefined,{retainOverlaps:true}).some(hit=>hit.type==='court_actor'&&hit.start<end&&start<hit.end));
 }
 protectedValue('代理律师：宇文澄岚 身份证号：'+id+'。',id,'id_card');
 const suspect='110105199003074216',text='代理律师：宇文澄岚 身份证号：'+suspect+'。';
 assert.ok(runRules(text,undefined,{checksumCandidates:true}).some(hit=>hit.reason==='id_checksum_mismatch'));
});

test('representative clauses trim proven money/date boundaries rather than arbitrary name lengths',()=>{
 for(const value of ['阿史那清禾','许万元'])protectedValue('🧾法定代表人：'+value+'。',value,'org_rep');
 for(const text of ['🧾法定代表人：阿史那清禾向法院说明欠款100元。','🧾法定代表人：阿史那清禾于2025年4月9日签约。']){
  const nameStart=text.indexOf('阿史那清禾');assert.ok(runRules(text).some(hit=>hit.type==='org_rep'&&hit.start===nameStart&&hit.end>=nameStart+5));
  keptValue(text,text.includes('100元')?'100元':'2025年4月9日');
 }
});

test('the same complete name stays KEEP for a lawyer and protected for a representative',()=>{
 const name='阿史那清禾',text='🧾代理律师：'+name+',法定代表人：'+name+'。';
 const hits=runRules(text);assert.ok(hits.some(hit=>hit.type==='court_actor'&&hit.track==='keep'&&text.slice(hit.start,hit.end)===name));
 const second=text.lastIndexOf(name);assert.ok(hits.some(hit=>hit.type==='org_rep'&&hit.track!=='keep'&&hit.start===second&&hit.end===second+name.length));
 for(const label of ['代理律师','律师','审判员','书记员']){const roleText=label+'：'+name+'。';assert.ok(runRules(roleText).some(hit=>hit.type==='court_actor'&&hit.track==='keep'&&roleText.slice(hit.start,hit.end)===name));}
});

test('empty role cells after masking do not swallow the next field or exempt its value',()=>{
 for(const gap of ['\n',' \r\n  ','\t','\n\n']){
  for(const role of ['法定代表人','现场负责人','代理律师','审判长']){
   for(const field of ['手机号码：','验收日期：2026年7月12日','待付尾款：28650元','联系方式：13876543210']){
    const text=role+'：'+gap+field;
    for(const retainOverlaps of [false,true]){
     const hits=runRules(text,undefined,{retainOverlaps});
     assert.ok(!hits.some(h=>h.type==='org_rep'||h.type==='court_actor'));
     if(field.startsWith('联系方式'))assert.ok(hits.some(h=>h.type==='phone'&&h.track!=='keep'&&text.slice(h.start,h.end)==='13876543210'));
    }
   }
  }
  protectedValue('负责人：'+gap+'阿史那清禾。','阿史那清禾','org_rep');
  protectedValue('负责人：'+gap+'法定代表人：顾雨笙。','顾雨笙','org_rep');
 }
});
