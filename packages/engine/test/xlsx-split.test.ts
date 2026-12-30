import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { createEngine, type DetectedSpan } from "../src/engine.ts";
import { CodeLedger } from "../src/ledger/ledger.ts";
import { ReviewArchive } from "../src/review/archive.ts";
import { ReviewSession } from "../src/review/session.ts";
import { prepareDocumentReview } from "../src/review/document.ts";
import { crossCellTerms, includeCellTerms } from "../src/rules/cells.ts";
import { includeSplitOrganizations, splitOrganizationFields } from "../src/writeback/xlsx-split.ts";

const header = ["承包单位名称（上）", "承包单位名称（下）"];
const entity = ["溪石晚岫", "园艺工程有限公司"];
const item = (address:string, text:string, start:number, sheet=1) =>
  ({heading:"\n\n【工作表 "+sheet+"!"+address+"】\n",text,start});

test("paired labels follow contiguous records only, without crossing fact, table, sheet or contact boundaries", () => {
  const rows = [
    header, entity, ["静水窑坊有","限责任公司"], ["罗溪亭","齐怀石"],
    ["二〇二五年五月二日",entity[1]!], ["壹仟伍佰元整",entity[1]!],
    ["38000.00",entity[1]!], ["2026-07-18",entity[1]!],
    ["山居股份有限公司","清晨开发有限公司"], entity,
    ["联系人","任职单位"], entity,
    header, [entity[0]!], entity,
    header, [], entity,
    ["甲方名称（上）","乙方名称（下）"], entity,
    ["甲方单位全称 (前半)", "甲方单位全称 (后半)"], entity,
  ];
  const fragments = rows.flatMap((row,i) =>
    row.map((text,j) => item((j?"AB":"AA")+(i+1),text,100*i+j*40)));
  fragments.push(item("AA2",entity[0]!,3000,2),item("AB2",entity[1]!,3040,2));
  fragments.push(item("AA23 公式缓存",entity[0]!,3100),item("AB23",entity[1]!,3140));
  fragments.push(item("AA24",entity[0]!,3200),item("AB24",entity[1]!,3240));
  assert.deepEqual(splitOrganizationFields(fragments).map(f=>f.start),[100,140,200,240,900,940,2100,2140]);
});

test("fill only uncovered characters and leave literal rules, local detections and keeps in place", () => {
  const fragments = [item("A1",header[0]!,0),item("B1",header[1]!,40),
    item("A2",entity[0]!,80),item("B2",entity[1]!,120)];
  const fields = splitOrganizationFields(fragments);
  const local: DetectedSpan[] = [
    {start:82,end:84,type:"name",track:"replace",provenance:"defaultMasked",role:null,codeLabel:"姓名"},
    {start:120,end:128,type:"org_suffix",track:"keep",provenance:"ruleOverride",role:null,codeLabel:"保留"},
  ];
  const filled = includeSplitOrganizations(local,fields);
  assert.deepEqual(filled.map(s=>[s.start,s.end]),[[80,82],[82,84],[120,128]]);
  assert.equal(filled[0]!.reviewRequired,true);
  assert.equal(filled[0]!.frame,undefined);
  assert.equal(filled[1],local[0]);
  assert.equal(filled[2],local[1]);
  const required = includeCellTerms([],crossCellTerms(fragments,[entity.join("")]));
  assert.equal(required.length,2);
  assert.deepEqual(includeSplitOrganizations(required,fields),required);
});

test("real workbook keeps suggestions local to paired rows and respects an individual exemption on reopen", async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("合成清单");
  sheet.addRow([...header,"付款日","总额"]);
  sheet.addRow([...entity,"2026年7月18日",38000.25]);
  sheet.addRow(["碧岚澄港","工程股份有限公司","2026年7月19日",10000.45]);
  sheet.addRow(["签收人：齐溪亭","负责人：罗怀月"]);
  sheet.addRow(["联系人","工作单位"]);
  sheet.addRow(entity);
  const bytes = new Uint8Array(await book.xlsx.writeBuffer());
  const ledger = new CodeLedger("synthetic-split");
  const engine = createEngine({ledger,ner:false,mode:"alias"});
  try {
    const doc = await prepareDocumentReview(bytes,engine,ledger,"xlsx");
    const detection = await doc.detect!(engine.detectText);
    const suggestions = detection.spans.filter(s=>s.ruleId==="org.splitCell");
    const position = (address:string) => {
      const marker = "【工作表 1!"+address+"】\n";
      assert.ok(doc.text.includes(marker));
      return doc.text.indexOf(marker) + marker.length;
    };
    assert.deepEqual(suggestions.filter(s=>s.start===position("A2")||s.start===position("A3")).map(s=>s.start),[position("A2"),position("A3")]);
    assert.ok(suggestions.every(s=>s.start<position("A4")&&s.reviewRequired));
    const session = new ReviewSession({text:doc.text,detection,ledger,mode:"alias",archive:ReviewArchive.loadOrCreate(null,ledger.matterId)});
    const views = session.snapshot().spans;
    session.exempt(views.find(span=>span.start===position("A3"))!.index);
    for (const span of session.snapshot().spans) {
      if (span.status==="active") session.confirm(span.index);
    }
    session.assertReviewComplete();
    // An identical surface in an unrelated table remains subject to independent
    // residual verification. Only an explicit local decision can release it.
    await assert.rejects(doc.render(session.buildPlan()),/review_document_part_verification_failed/);
    session.patchAdd({start:position("A6"),end:position("A6")+entity[0]!.length,type:"org_suffix",action:"keep"});
    for (const span of session.snapshot().spans) {
      if (span.status==="active") session.confirm(span.index);
    }
    session.assertReviewComplete();
    const written = await doc.render(session.buildPlan());
    const output = new ExcelJS.Workbook();
    await output.xlsx.load(Uint8Array.from(written.bytes).buffer);
    const get = (id:string)=>output.worksheets[0]!.getCell(id).value;
    assert.ok(get("A2")!==sheet.getCell("A2").value);
    for (const id of ["A3","A6","C2","D2","C3","D3"]) assert.ok(get(id)===sheet.getCell(id).value,id);
  } finally { await engine.dispose(); }
});
