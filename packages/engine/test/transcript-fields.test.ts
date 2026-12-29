import { test } from "node:test";
import assert from "node:assert/strict";
import { createEngine } from "../src/engine.ts";
import { runRules } from "../src/rules/engine.ts";

test("a speaker label never exempts a quoted signature from masking", () => {
  const text = "审判长：这里的署名写作“文若青”，是否属实？\n书记员：许平";
  const found = runRules(text);
  const surfaces = (type:string) => found.filter(s => s.type === type).map(s => text.slice(s.start,s.end));
  assert.deepEqual(surfaces("name"), ["文若青"]);
  assert.deepEqual(surfaces("court_actor"), ["许平"]);
});

test("contract roles, stamping verbs and generic descriptions are not company names", () => {
  const text = "由建设单位镜泽实业有限公司与分包人鹭川实业有限公司签署。盖有玉川实业有限公司印章。保险公司另行赔付。镜泽保险公司承保。";
  const orgs = runRules(text).filter(s => s.type.startsWith("org_"));
  const agents = "经清溪置业有限公司介绍。双方约定由青泉机电有限公司付款。经纬机电有限公司供货。";
  assert.deepEqual(runRules(agents).filter(s => s.type === "org_suffix").map(s => agents.slice(s.start,s.end)),
    ["清溪置业有限公司","青泉机电有限公司","经纬机电有限公司"]);
  assert.deepEqual(orgs.map(s => text.slice(s.start,s.end)), [
    "镜泽实业有限公司","鹭川实业有限公司","玉川实业有限公司","镜泽保险公司",
  ]);
});

test("only a contact cue proposes nonstandard or split numbers and keeps review required", async () => {
  const e = createEngine({ner:false});
  try {
    const text = "手机号码为１２８ ００００ ０００１。\n联系方式\n收件人｜1240000\n  0002\n租金12000000000元。";
    const { spans } = await e.detectText(text);
    const contacts = spans.filter(s => s.ruleId === "context.phone.contact");
    assert.equal(contacts.map(s=>text.slice(s.start,s.end)).join("").replace(/\s/g,""), "１２８０００００００１12400000002");
    assert.ok(contacts.every(s => s.reviewRequired && s.track === "mask"));
    assert.ok(spans.some(s => s.type === "money" && s.track === "keep"));
    for (const input of ["案卷｜1200000\n  0002", "电话：12000000000元", "手机：1240000\t1234", "联系方式：12400000000000"]) {
      assert.ok(!runRules(input).some(s => s.ruleId === "context.phone.contact"));
    }
  } finally {
    await e.dispose();
  }
});

test("an explicitly labelled malformed ID goes to review, without moving adjacent facts or superseding checksums", async () => {
  const e = createEngine({ner:false});
  try {
    for (const value of ["000000199901010000", "００００００\n１９９９０１０１０００Ｘ", "123456789012345"]) {
      const text = "证件类型为居民身份证，号码为" + value + "。借款9000元。";
      const { spans } = await e.detectText(text);
      const hits = spans.filter(s => s.ruleId === "context.id.document");
      assert.ok(hits.length && hits.every(s => s.reviewRequired && s.track === "mask"));
      assert.equal(text.slice(hits[0]!.start, hits.at(-1)!.end), value);
      assert.deepEqual(hits.map(s => text.slice(s.start, s.end)), value.split("\n"));
      if (hits.length > 1) {
        assert.deepEqual(hits.map(s => s.frame?.part), [0, 1]);
        assert.ok(hits.every(s => s.frame?.length === value.length));
      }
      assert.ok(spans.some(s=>s.type==="money" && s.track==="keep"));
    }
    for (const input of ["号码为000000199901010000","身份证号：000000199901010000元","身份证号：0000001999010100001","身份证号：00000019\t9901010000"]) {
      assert.ok(!runRules(input,{}, {checksumCandidates:true}).some(s=>s.ruleId==="context.id.document"));
    }
    const {spans} = await e.detectText("身份证号：110105194912310021");
    assert.ok(spans.some(s=>s.reason==="id_checksum_mismatch" && s.track==="keep"));
    assert.ok(!spans.some(s=>s.ruleId==="context.id.document"));
  } finally {
    await e.dispose();
  }
});
