import test from "node:test";
import assert from "node:assert/strict";
import { CodeLedger, createEngine, ReviewArchive, ReviewSession } from "../src/index.ts";
import { startReviewServer } from "../src/review/server.ts";

async function open(text: string) {
  const ledger = new CodeLedger("test");
  const archive = ReviewArchive.loadOrCreate(null, "test");
  const engine = createEngine({ ledger, mode: "alias", ner: false });
  const detection = await engine.detectText(text);
  const session = new ReviewSession({ text, detection, ledger, archive, mode: "alias" });
  return { engine, session, archive };
}

const rent = "签订日为2025年4月12日，租金 4500 元。";
test("narrative facts bind to the exact displayed page, fail atomically and leave contacts pending", async () => {
  const { engine, session, archive } = await open(rent + "联系电话：13812345678。");
  const server = await startReviewServer({engine, session, outPath:"test.txt"});
  try {
    const state = await (await fetch(server.url+"/api/state")).json();
    assert.deepEqual(state.factPages, [[0,1]]);
    const confirm = (previewId:string, revisionId?:number) => fetch(server.url+"/api/decision", {
      method:"POST",headers:{"x-lca-review":"1","content-type":"application/json"},
      body:JSON.stringify({op:"confirm_facts",previewId,revisionId,compact:true})
    });
    assert.equal((await confirm("0-1")).status,422);
    assert.equal((await confirm("0-1-2",state.eventCount)).status,422);
    const save=archive.save;
    archive.save=()=>{throw Error("archive_unwritable");};
    assert.equal((await confirm("0-1",state.eventCount)).status,422);
    archive.save=save;
    assert.equal(session.archiveRevision(),state.eventCount);
    const result=await confirm("0-1",state.eventCount);
    assert.equal(result.status,200);
    assert.deepEqual((await result.json()).confirmedIndices,[0,1]);
    assert.deepEqual(session.snapshot().spans.map(v=>v.confirmed),[true,true,false]);
    assert.equal((await confirm("0-1",state.eventCount)).status,409);
    assert.equal((await confirm("0-1",session.archiveRevision())).status,422);
    session.annotate(1,"code");
    assert.throws(()=>session.confirmFacts("0-1"),/stale/);
    assert.equal(session.snapshot().spans[0]!.confirmed,false);
  } finally { server.close(); }
});

test("ambiguous and repeated values, birthdays, existing decisions and unrelated dates stay separate", async () => {
  const { session } = await open(rent+"金额 4500 元。尚欠 5000 元。2026年1月1日。出生日期为2000年1月1日。");
  const views=session.snapshot().spans;
  const [page]=session.factPages(views);
  assert.equal(page?.length,2);
  assert.deepEqual(page!.map(i=>views[i]!.type),["date","money"]);
  assert.ok(views[page![1]!]!.surface.includes("5000"));
  views[page![1]!]!.reviewRequired=true;
  assert.equal(session.factPages(views).length,0);
  session.confirm(page![0]!);
  assert.throws(()=>session.confirmFacts(page!.join("-")),/stale/);
});
