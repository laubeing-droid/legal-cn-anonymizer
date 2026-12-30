import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { createEngine } from "../src/engine.ts";
import { CodeLedger } from "../src/ledger/ledger.ts";
import { ReviewArchive } from "../src/review/archive.ts";
import { ReviewSession } from "../src/review/session.ts";
import { prepareDocumentReview } from "../src/review/document.ts";
import { findProtectedLiterals, literalPieces } from "../src/rules/literals.ts";
import { compileCustomRules, emptyRulesStore } from "../src/rules/custom.ts";
import { scanSurfaceResiduals, verifyDelivery } from "../src/verify/verify.ts";
import { remainingLiterals } from "../src/verify/literals.ts";
import { verifyCellTerms } from "../src/verify/cells.ts";

const term = "维度智能";
const terms = [term, "QZ-903"];
const customRules = compileCustomRules({...emptyRulesStore(),blacklist:terms});

test("mandatory terms keep physical layout, UTF-16 positions, facts and reversibility", async () => {
  const engine = createEngine({ner:false,customRules});
  try {
    for (const join of [""," ","　","\t","\n","\r\n","\n \n","\f","\u200b","\ufeff","\u00ad","\u2060","\u0085"]) {
      const value = "维度"+join+"智能";
      const raw = "🧾抬头写"+value+"，编号ＱＺ－９０３，金额130.25元，签署于2024年5月1日。";
      const direct = findProtectedLiterals(raw,terms);
      assert.equal(direct.length,2);
      assert.equal(raw.slice(direct[0]!.start,direct[0]!.end),value);
      assert.equal(literalPieces(value).length,join?2:1);
      const {text,receipt,ledger} = await engine.scrubText(raw);
      assert.equal(receipt.verify.status,"pass");
      assert.equal(remainingLiterals(text,terms),false);
      assert.ok(text.endsWith("金额130.25元，签署于2024年5月1日。"));
      assert.equal(ledger.restore(text).text,raw);
      if (/[\n\t\f]/.test(join)) assert.equal(text.match(/[\n\t\f\r]/g)?.join(""),join.replace(/ /g,""));
      assert.equal(ledger.codeEntryCount,2);
      assert.equal(receipt.spans.filter(s=>s.ruleId==="blacklist").length,2);
    }
  } finally { await engine.dispose(); }
});

test("overlapping required terms cover the entire union, including repeated hits", () => {
  const found = findProtectedLiterals("🧾云山机 械厂。甲甲甲甲。",["云山机械","机械厂","甲甲甲"]);
  assert.deepEqual(found.map(s=>[s.start,s.end]),[[2,8],[9,13]]);
  assert.throws(()=>compileCustomRules({...emptyRulesStore(),blacklist:terms,whitelist:["维度 智能"]}),/rules_list_conflict/);
});

test("independent output scan catches changes even when first detection missed everything", () => {
  const ledger = new CodeLedger();
  for (const output of ["抬头写维度 智能。","🧾改成给维度\n智能的函。","🧾维度\u200b智\f能公司。"]) {
    const report = verifyDelivery({inputText:output,outputText:output,spans:[],ledger,mandatoryTerms:terms});
    assert.equal(report.status,"blocked");
    assert.equal(report.residuals.ledgerSurfaceResidualSpans.length,1);
    const range = report.residuals.ledgerSurfaceResidualSpans[0]!;
    assert.equal(range.start,output.indexOf("维"));
    assert.equal(range.end,output.indexOf("能")+1);
  }
  ledger.allocateFor({surface:"维\n度智能",splitTag:null},"企业");
  const check=scanSurfaceResiduals("🧾维度智能和维度\t智能",ledger,[],new Set(),[{start:2,end:6}]);
  assert.equal(check.ledgerSurfaceResidual,1);
  assert.deepEqual(check.ledgerSurfaceResidualSpans,[{start:7,end:12}]);
});

test("adjacent XLSX terms are projected only to their physical rows/columns, then checked on reopen",async()=>{
  const wb=new ExcelJS.Workbook(), sheet=wb.addWorksheet("合成清单");
  sheet.addRow(["抬头维度","智能",130.25,"2024年5月1日"]);
  sheet.addRow(["QZ","另列"]);
  sheet.addRow(["-903","合同"]);
  sheet.addRow(["抬头维度",null,"另列"]);
  const data=new Uint8Array(await wb.xlsx.writeBuffer());
  const sha=()=>createHash("sha256").update(data).digest("hex");
  const before=sha(), ledger=new CodeLedger("sheet"), engine=createEngine({ner:false,ledger,customRules});
  try {
    assert.throws(()=>verifyCellTerms(wb,terms),/required_term_remaining/);
    const doc=await prepareDocumentReview(data,engine,ledger,"xlsx");
    const detection=await doc.detect!(engine.detectText);
    const pieces=detection.spans.filter(x=>x.ruleId==="blacklist.cell");
    assert.equal(pieces.length,4);
    const session=new ReviewSession({text:doc.text,detection,ledger,mode:"alias",archive:ReviewArchive.loadOrCreate(null,ledger.matterId)});
    for(const span of session.snapshot().spans) session.confirm(span.index);
    session.assertReviewComplete();
    const plan=session.buildPlan();
    // Review server first verifies the combined text, then each original cell.
    const combined=await engine.scrubText(doc.text,{plan:{...plan,exemptions:doc.headings}});
    assert.equal(combined.receipt.verify.status,"pass");
    assert.equal(ledger.restore(combined.text).text,doc.text);
    const incomplete={...plan,spans:plan.spans.filter(s=>s.start!==pieces[0]!.start)};
    await assert.rejects(doc.render(incomplete),/review_document_writeback_failed/);
    const result=await doc.render(plan);
    const reopened=new ExcelJS.Workbook();
    await reopened.xlsx.load(result.bytes as ExcelJS.Buffer);
    const chars=(cell:string)=>reopened.worksheets[0]!.getCell(cell).text;
    assert.ok(!chars("A1").includes("维度") && !chars("B1").includes("智能"));
    assert.ok(!chars("A2").includes("QZ") && !chars("A3").includes("903"));
    assert.equal(chars("C1"),"130.25");
    assert.equal(chars("D1"),"2024年5月1日");
    assert.equal(chars("A4"),"抬头维度");
    assert.equal(ledger.codeEntryCount,2);
    for(const cell of ["A1","B1","A2","A3"]) {
      assert.equal(ledger.restore(chars(cell)).text,sheet.getCell(cell).text);
    }
    assert.equal(sha(),before);
  } finally { await engine.dispose(); }
});

test("a required homonym keeps opposing roles separate and a single confirmation covers all physical parts",async()=>{
  const ledger = new CodeLedger("homonyms"), engine = createEngine({
    ledger,ner:false,customRules:compileCustomRules({...emptyRulesStore(),blacklist:["秦弘远"]}),
  });
  try {
    const raw="原告秦弘远，被告秦弘远，秦\n弘远于2024年5月1日签字。";
    const detection=await engine.detectText(raw);
    assert.deepEqual(detection.spans.filter(s=>s.ruleId==="blacklist").map(s=>s.role),["原告","被告","被告","被告"]);
    const session=new ReviewSession({text:raw,detection,ledger,mode:"alias",archive:ReviewArchive.loadOrCreate(null,ledger.matterId)});
    for (const hit of session.snapshot().spans) if(!detection.spans[hit.index]?.frame?.part) session.confirm(hit.index);
    session.assertReviewComplete();
    const result=await engine.scrubText(raw,{plan:session.buildPlan()});
    assert.match(result.text,/原告<原告[^>]+>，被告<被告[^>]+>/);
    assert.equal(ledger.restore(result.text).text,raw);
  } finally {await engine.dispose();}
});

test("unlisted compounds and organizations require review, including otherwise missed reflowed occurrences",async()=>{
  const engine=createEngine({ner:false});
  try {
    const raw="申请人欧阳明，联系人杜兰·莫兰，供职于晴舟印务。另附晴舟\n印务的函。于2025年1月1日支付618.70元。";
    const d=await engine.detectText(raw);
    for (const value of ["欧阳明","杜兰·莫兰","晴舟印务"]) {
      const hit=d.spans.find(s=>raw.slice(s.start,s.end)===value);
      assert.ok(hit?.reviewRequired);
    }
    const repeated=d.spans.filter(s=>s.provenance==="writingPropagation");
    assert.equal(repeated.length,2);
    assert.ok(repeated.every(s=>s.reviewRequired));
    const out=await engine.scrubText(raw);
    assert.ok(!remainingLiterals(out.text,["晴舟印务"]));
    assert.match(out.text,/于2025年1月1日支付618.70元。$/);
    for(const text of ["改成给智能设备的函。","抬头写办公设备。","申请人提交。","原告出庭。"]) {
      assert.equal((await engine.detectText(text)).spans.some(s=>s.ruleId?.startsWith("context.")),false);
    }
  } finally {await engine.dispose();}
});
