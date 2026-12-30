import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runRules } from '../src/rules/engine.ts';
import { birthDateValid } from '../src/rules/canon.ts';

test('folded identity and telephone values retain original offsets and confirmed protection',()=>{
 for(const text of ['身份证号：430102198\n904230015','联系电话：13824\n681357','手机号：13824\u200b681357']){
  const hits=runRules(text,undefined,{checksumCandidates:true});
  assert.equal(hits.length,1);
  assert.equal(hits[0].track,'mask');
  assert.equal(text.slice(hits[0].start,hits[0].end),text.slice(text.indexOf('：')+1));
 }
 const suspect=runRules('身份证号：430102198\n904230018',undefined,{checksumCandidates:true});
 assert.equal(suspect[0].reason,'id_checksum_mismatch');
 assert.equal(suspect[0].track,'keep');
 // Unlabelled arbitrary columns are never concatenated into a folded number.
 assert.equal(runRules('13824\n681357').length,0);
});

test('owner O5 binary nationality stays unchanged and complete ethnicity is protected',()=>{
 for(const value of ['中国','外国'])assert.equal(runRules('国籍：'+value).length,0);
 const specific=runRules('国籍：加拿大。');
 assert.equal(specific[0].type,'nationality');
 const text='民族：土家族，';const hit=runRules(text).find(h=>h.type==='ethnicity')!;
 assert.equal(text.slice(hit.start,hit.end),'土家族');
});

test('permit number-label suffix and compressed IPv6 are detected with syntax guard',()=>{
 for(const label of ['往来港澳通行证','往来港澳通行证号','往来港澳通行证号码'])assert.ok(runRules(label+'：CA2468135。').some(h=>h.type==='hk_macau_permit'));
 for(const value of ['2001:db8::2468','::1','::','2001:0db8:0000:0000:0000:0000:0000:2468'])assert.ok(runRules('登录IP：'+value+'。').some(h=>h.type==='ip_v6'));
 for(const value of ['2001:::2468','25:61:99','2001:db8::xyz'])assert.ok(!runRules('登录IP：'+value+'。').some(h=>h.type==='ip_v6'));
});

test('invalid calendar birthday survives generic date KEEP as a human-review candidate',()=>{
 assert.ok(birthDateValid('2000年2月29日'));
 assert.ok(!birthDateValid('1900年2月29日'));
 assert.ok(!birthDateValid('1991年2月30日'));
 assert.ok(!birthDateValid('2025-13-01'));
 const text='出生日期：1991年2月30日。';
 const hits=runRules(text,undefined,{checksumCandidates:true});
 assert.equal(hits.length,1);
 assert.equal(hits[0].reason,'birth_date_invalid_calendar');
 assert.equal(hits[0].track,'keep');
 assert.equal(hits[0].type,'birth_date');
 assert.ok(runRules('签约日期：2025年4月23日。').every(h=>h.track==='keep'));
});
