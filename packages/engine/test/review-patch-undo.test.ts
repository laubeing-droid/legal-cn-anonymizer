import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CodeLedger, ReviewArchive, ReviewSession, createEngine } from "../src/index.ts";

const term = "核对";
const text = term + "附表，再" + term + "索引。";
const key = {surface:term, splitTag:null};
const patch = {start:0, end:term.length, type:"name", action:"code"} as const;
const session = (ledger:CodeLedger) => new ReviewSession({
  text, ledger, mode:"alias", archive:ReviewArchive.loadOrCreate(null,ledger.matterId),
  detection:{spans:[], ner:{available:false,reason:"disabled"}},
});

test("undo a new code patch, verify original without exemptions, redo the same display", async () => {
  const ledger = new CodeLedger("patch");
  const s = session(ledger);
  const engine = createEngine({mode:"alias", ner:false, ledger});
  try {
    s.patchAdd(patch, {count:2});
    const code = s.spansView()[0]!.code!;
    assert.ok(code);
    const display = s.renameCode(code, "<临时>");
    s.undo();
    assert.equal(s.spansView().length,0);
    assert.deepEqual(s.buildPlan().exemptions,[]);
    assert.equal(s.snapshot().codeTable.length,0);
    assert.equal(ledger.fwd(key), null);
    assert.equal(ledger.bwd(display), null);
    assert.equal(ledger.restore(code).restored,0);
    const result = await engine.scrubText(text,{plan:s.buildPlan()});
    assert.equal(result.receipt.verify.status,"pass");
    assert.equal(result.text,text);
    const other = ledger.allocateFor({surface:"旁注",splitTag:null},"姓名").code;
    assert.notEqual(other,code);
    assert.throws(()=>ledger.rename(other,display),/ledger_display_taken/);
    s.redo();
    assert.equal(s.spansView().length,2);
    assert.ok(s.spansView().every(v=>v.code===display));
    assert.equal(ledger.restore(code).restored,1);
    const reapplied = await engine.scrubText(text,{plan:s.buildPlan()});
    assert.equal(reapplied.receipt.verify.status,"pass");
    assert.equal(ledger.restore(reapplied.text).text,text);
    s.undo();
    assert.equal(ledger.fwd(key),display,"already rendered codes stay protected");
  } finally { await engine.dispose(); }
});

test("undo cannot remove an existing alias, a masked writing or an equal folded or homonymous key", async () => {
  for(const previous of ["preview","mask","folded","role","other_session"]) {
    const ledger = new CodeLedger("known");
    if(previous==="preview") ledger.allocateFor(key,"姓名","",false);
    if(previous==="mask") ledger.recordMask(key,"fullMask","**");
    if(previous==="folded") ledger.allocateFor({surface:"核\n对",splitTag:null},"姓名");
    if(previous==="role") ledger.allocateFor({...key,splitTag:"原告"},"原告");
    const s=session(ledger);
    s.patchAdd(patch);
    if(previous==="other_session")session(ledger).patchAdd(patch);
    s.undo();
    assert.equal([...ledger.protectedKeysIn(term)].length,1,previous);
    const engine=createEngine({mode:"alias",ner:false,ledger});
    try {
      const {receipt}=await engine.scrubText(text,{plan:s.buildPlan()});
      assert.ok(receipt.verify.residuals.ledgerSurfaceResidual>0,previous);
      assert.notEqual(receipt.verify.status,"pass",previous);
    } finally {await engine.dispose();}
  }
});

test("undo on duplicate patches retains the first; only active aliases reach storage", () => {
  const dir=mkdtempSync(join(tmpdir(),"review-patch-"));
  try {
    const file=join(dir,"table.json");
    const ledger = new CodeLedger("twice");
    const s=session(ledger);
    s.patchAdd(patch);
    const code=s.spansView()[0]!.code;
    const start=text.lastIndexOf(term);
    s.patchAdd({...patch,start,end:start+term.length});
    s.undo();
    assert.equal(ledger.fwd(key),code);
    assert.equal([...ledger.protectedWritingsIn(text)].length,1);
    s.undo();
    assert.equal([...ledger.protectedWritingsIn(text)].length,0);
    const hash=s.saveLedger(file);
    assert.equal(CodeLedger.load(file,hash).codeEntryCount,0);
    s.redo();
    const next=s.saveLedger(file);
    s.undo();
    assert.equal(ledger.fwd(key),code);
    assert.equal(CodeLedger.load(file,next).fwd(key),code);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
