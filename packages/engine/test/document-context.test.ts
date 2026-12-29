import assert from "node:assert/strict";
import { test } from "node:test";
import { loadCanon } from "../src/rules/canon.ts";
import { scanCanon } from "../src/rules/engine.ts";

const canon = loadCanon();

test("private reference fields stop at the adjacent amount and leave filing numbers alone", () => {
  const text = "退货单号为FX-92813_A，金额12000元。结算单编号是ab-23489。\n案号（2025）京01民终128号。订单号为2026-05-04。";
  const ids = scanCanon(text, canon).filter(s => s.type === "generic_no" && s.track === "mask");
  assert.deepEqual(ids.map(s => text.slice(s.start, s.end)), ["FX-92813_A", "ab-23489"]);
});

test("a second signature needs two actual names on the same judicial line", () => {
  for (const [between, end, count] of [["　","\n",2], ["、","",2], ["\n","",1], ["　","代为付款",1]] as const) {
    const text = "审判员　刘江河" + between + "方春明" + end;
    const people = [text.indexOf("刘"), text.indexOf("方")].map(start => ({ start, end: start + 3 }));
    const keeps = scanCanon(text, canon, {personSpans:people}).filter(s => s.type === "court_actor" && s.track === "keep");
    assert.equal(keeps.length, count);
  }
});

test("use matching organization evidence for the addressee, employer and named branch", () => {
  for (const [prefix, name, disposition] of [
    ["此致\n", "云浦市劳动争议仲裁委员会", "keep"],
    ["其任职于", "山岚信贸有限公司", "replace"],
    ["合作期间租用的打印机属于", "山岚信贸有限公司", "replace"],
    ["", "山岚信贸有限公司浦东分公司", "replace"],
    ["", "致远商贸有限公司", "replace"],
  ]) {
    const text = prefix + name + "。";
    const org = {start:prefix.length, end:prefix.length + name.length};
    const hits = scanCanon(text, canon, {organizationSpans:[org]});
    assert.ok(hits.some(s => s.start === org.start && s.end === org.end && s.track === disposition));
  }
});

test("qualified letter addressee and contract references stop at the legal facts", () => {
  const text = "解除通知\r\n云棠仓储（西安）有限公司：\r\n租赁合同（编号：Z-K/09-238）约定，协议 CY/22-02 项下应付900元。合同2026-02-09项下，协议（编号：2026/02/09）。";
  for (const role of ["被告", "甲方：", "收件人　"]) {
    const entry = role + "云棠仓储(西安)有限公司，";
    assert.equal(scanCanon(entry, canon).find(s => s.type === "org_suffix")?.start, role.length);
  }
  const hits = scanCanon(text, canon).filter(s => ["org_suffix", "contract_no"].includes(s.type));
  assert.deepEqual(hits.map(s => text.slice(s.start, s.end)),
    ["云棠仓储（西安）有限公司","Z-K/09-238","CY/22-02"]);
});

test("a grouped transfer account may end in a short wrapped group, never a following price", () => {
  for (const [tail, n] of [["\n394", 4], ["\r\n　８２",5], ["\n320元",0], ["\n25日",0]] as const) {
    const account = "7200 9400 4200 2800";
    const text = "付款账号　" + account + tail + "\n收款人";
    const hit = scanCanon(text, canon).find(s => s.type === "bank_account");
    assert.equal(hit?.end, text.indexOf(account) + account.length + n);
  }
});
