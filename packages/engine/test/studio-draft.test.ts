import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { CodeLedger, createEngine, ReviewArchive, ReviewSession } from "../src/index.ts";
import { DocxImageReview } from "../src/review/docx-images.ts";
import { textDraft } from "../src/review/text-draft.ts";
import { patchRanges } from "../src/review/patch-ranges.ts";

const id = randomUUID(), edition = "a".repeat(64);
async function open(text: string, simulateMiss = false) {
  const ledger = new CodeLedger(id);
  const archive = ReviewArchive.loadOrCreate(null, id);
  const engine = createEngine({ mode: "alias", ledger, ner:false, file:"合成.txt" });
  try {
    const detection = await engine.detectText(text);
    return new ReviewSession({text, mode:"alias", ledger, archive, detection: simulateMiss ? {...detection, spans:[]} : detection});
  } finally { await engine.dispose(); }
}

test("one undo for literal repeats, respecting document locators, existing marks and separate roles",async()=>{
  const text = "林晓梅\n原告林晓梅。被告林晓梅。另林晓梅。";
  const target = "林晓梅";
  const session = await open(text, true);
  const headings = [{start:0,end:4}];
  const last = text.lastIndexOf(target);
  session.patchAdd({start:last,end:last+3,type:"name",action:"fullMask"});
  const start = text.indexOf(target,4);
  const patch = {start,end:start+3,type:"name",action:"code" as const};
  assert.throws(()=>session.patchAdd(patch,{headings,count:3}),/bad_patch_range/);
  session.patchAdd(patch,{headings,count:2});
  const manual = () => session.spansView().filter(s=>s.provenance==="manual");
  assert.equal(manual().length,3);
  assert.equal(manual()[0]!.action,"fullMask");
  assert.notEqual(manual()[1]!.role,manual()[2]!.role);
  assert.notEqual(manual()[1]!.code,manual()[2]!.code);
  session.undo();
  assert.equal(manual().length,1);
  session.redo();
  assert.equal(manual().length,3);
  assert.deepEqual(patchRanges("aaaaa","aa",[{start:0,end:1}]),[{start:1,end:3},{start:3,end:5}]);
});

test("recovery adds protection only, matches parser output, binds local edition, checks embedded JPEG",async t=>{
  const root = mkdtempSync(join(tmpdir(),"lca-text-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const text = "材料编号甲。联系人手机13812345678，备用15912345678。";
  const bytes = await sharp({create:{width:192,height:128,channels:3,background:"white"}}).jpeg().toBuffer();
  const pictures = () => DocxImageReview.open([{part:"word/media/image1.jpeg",format:"jpeg",bytes}]);
  const first = await open(text), embedded = await pictures();
  const phones = first.spansView().filter(s=>s.surface.endsWith("345678"));
  assert.equal(phones.length,2);
  first.patchAdd({start:0,end:5,type:"name",action:"fullMask"});
  first.annotate(phones[0]!.index,"erase");
  first.annotate(phones[1]!.index,"keep");
  first.confirm(phones[1]!.index);
  embedded.decision({op:"add",image:0,revision:0,box:{x:9,y:9,width:45,height:27,shape:"rect"}});
  textDraft(root,edition,first,[],embedded)!.save();
  const next = await open(text), images = await pictures();
  assert.match(textDraft(root,edition,next,[],images)!.note,/已恢复 3/);
  assert.equal(next.spansView()[phones[0]!.index]!.action,"erase");
  assert.notEqual(next.spansView()[phones[1]!.index]!.action,"keep");
  assert.ok(next.snapshot().spans.every(s=>!s.confirmed));
  assert.deepEqual(images.snapshot().images[0]!.boxes,embedded.snapshot().images[0]!.boxes);
  assert.throws(()=>images.assertAllConfirmed(),/confirmed/);
  for(const [key,content] of [["b".repeat(64),text],[edition,text+"改"]]){
    const other = await open(content!);
    assert.match(textDraft(root,key,other)!.note,/未能/);
    assert.ok(!other.spansView().some(s=>s.provenance==="manual"));
  }
  const path = join(root,"review","studio",id,"draft.json");
  const record = JSON.parse(readFileSync(path,"utf8"));
  assert.doesNotMatch(record.payload,/材料编号甲|345678/);
  record.payload += " ";
  writeFileSync(path,JSON.stringify(record));
  assert.match(textDraft(root,edition,await open(text))!.note,/未能/);
});
