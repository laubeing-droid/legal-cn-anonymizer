// Synthetic questions only. The only destination is this process's loopback socket.
// Optional third argument: the unmodified cases plugin tree for the paired control.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { createOutboundSession } from "../../packages/engine/src/outbound.ts";
import { bindJuscite } from "./binding.mjs";

const root = resolve(process.argv[2]);
const { DshPluginHost } = await import(pathToFileURL(join(root, "runtime/dist/host/dsh/host.js")));
const endpoint = "https://api.voicerss.org/";
const key = "inert-demo", actor = { principalId: "private-owner", organizationId: "local" };
const sessionId = "private-interview", caseId = "private-case", name = "绒杉演示商行";
const prompts = ["是否在2025年4月6日收到" + name + "的860元？", name + "应付860元。", name + "另付20元。"];
const reviewed = prompts.map(original => ({ original, copy: original.replace(name, "商户甲") }));

function transcode(input, ...args) {
  const run = spawnSync("ffmpeg", ["-loglevel", "error", "-i", "pipe:0", ...args, "pipe:1"], { input });
  assert.equal(run.status, 0);
  return run.stdout;
}
function pronounce(text) {
  const args = process.env.ESPEAK_ROOT ? ["--path=" + process.env.ESPEAK_ROOT] : [];
  const wav = spawnSync(process.env.ESPEAK_BIN || "espeak-ng",
    [...args, "-v", "cmn", "-s", "225", "--stdout", "--stdin"], { input: text });
  assert.equal(wav.status, 0);
  return transcode(wav.stdout, "-ar", "16000", "-ac", "1", "-f", "mp3");
}

async function exercise(source, control) {
  const lib = file => import(pathToFileURL(join(source, "lib/interviews", file)));
  const { mountInterviewTts } = await lib("tts.js");
  const { createInterviewSupplementService } = await lib("supplement-service.js");
  const dir = mkdtempSync(join(tmpdir(), "speech-test-"));
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE case_questionnaires(id,case_id,actor,definition,engine,revision); CREATE TABLE case_question_revisions(session,revision,definition)");
  const definition = JSON.stringify({fields:[{key:"first",label:prompts[0]}]});
  db.prepare("INSERT INTO case_questionnaires VALUES(?,?,?,?,?,1)").run(sessionId, caseId, '["local","private-owner"]', definition, "demo");
  db.prepare("INSERT INTO case_question_revisions VALUES(?,1,?)").run(sessionId, definition);

  let current = true, onKey = () => {}, fail = false;
  const entries = ["stem","phrase"].map((purpose,i) => ({
    route:{sessionId,caseId,revision:1,principalId:actor.principalId,purpose,subject:i?"item":"first",
      language:"zh-cn",provider:"voicerss",api:"tts",model:"default",baseUrl:endpoint},
    session:createOutboundSession({matter:caseId,version:"1",recipient:endpoint,task:purpose,rules:"1",
      threadId:sessionId,required:[name],reviewed:i?reviewed.slice(1):reviewed.slice(0,1),isCurrent:()=>current}),
    channels:["pi-payload"],
  }));
  const delivery = bindJuscite(entries);
  const logs = [], packets = [], timings = [];
  let permits = 0;
  const host = new DshPluginHost({dataDir:dir,store:{},bus:{},gate:{},userInputGate:{},
    logger:{ info:s => logs.push(s) },keychain:{get:()=>{ onKey(); return key; }},
    assertOutbound:domain=>{assert.equal(domain,"api.voicerss.org"); permits++;},
    resolveOutbound:route=>{
      const prepare = delivery.resolveOutbound(route);
      return async input=>{
        const start=performance.now();
        try { return await prepare(input); } finally { timings.push(performance.now()-start); }
      };
    },
  });
  // Exercise the real DSH injection boundary without booting Electron or its users.
  const ctx = plugin => host.buildRowPluginContext("juscite.bridge."+plugin,["connection","keychain"],[],{}).face;
  const face = ctx("juscite-cases");
  assert.equal(ctx("juscite-docs").connection.reviewSpeech, undefined);
  const supplement = createInterviewSupplementService({db,keychain:face.keychain,
    assertOutbound:face.connection.assertOutbound,reviewSpeech:face.connection.reviewSpeech});
  const handlers = new Map();
  mountInterviewTts(face,{cases:{db},keychain:face.keychain,apiRoute:(path,_,fn)=>handlers.set(path,fn),
    access:{asActor:(_,fn)=>fn(actor)},json:(data,status)=>Response.json(data,{status})});
  const speak = async input => {
    const result = await handlers.get("/interviews/speak")(new Request("http://127.0.0.1/interviews/speak", {
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sessionId,questionId:"first",...input}),
    }));
    return result.json();
  };
  const phrase = (text,extra) => supplement.speakQuestion({sessionId,actor,questionRevision:"item",phrase:text,...extra});
  const receiver = createServer(async(req,res) => {
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const params=new URLSearchParams(Buffer.concat(chunks).toString());
    const src=params.get("src");
    const audio=pronounce(src);
    packets.push({raw:JSON.stringify([req.method,req.url,req.headers,[...params]]),params,audio});
    res.writeHead(200,{"content-type":"audio/mpeg"}).end(audio);
  });
  receiver.listen(0,"127.0.0.1");
  await once(receiver,"listening");
  const transport=globalThis.fetch;
  globalThis.fetch=(dest,init)=>{
    assert.equal(dest,endpoint);
    if(!control) assert.equal(init.redirect,"error");
    if(fail) throw new Error(key + name);
    return transport("http://127.0.0.1:"+receiver.address().port+"/",init);
  };
  try {
    const first=await speak();
    assert.ok(first.ok && !first.cached);
    assert.ok((await speak()).cached);
    const second=await phrase(prompts[1]);
    assert.ok((await phrase(prompts[1])).cached);
    const third=await phrase(prompts[2]);
    assert.equal(third.cached,control);
    const sent=control?2:3;
    assert.equal(packets.length,sent);
    assert.equal(permits,sent);
    for(const [i,{raw,params,audio}] of packets.entries()) {
      assert.ok(params.get("src")===(control?prompts[i]:reviewed[i].copy));
      assert.equal(raw.includes(name),control);
      assert.deepEqual([...params.keys()].sort(),["f","hl","key","src","v"]);
      assert.ok(params.get("key")===key);
      assert.ok(![caseId,actor.principalId,sessionId].some(t=>raw.includes(t)));
      assert.ok(audio.equals(Buffer.from([first,second,third][i].audioBase64,"base64")));
      assert.ok(transcode(audio,"-f","s16le").length>16000);
    }
    const result={posts:sent,exposedSource:packets.filter(p=>p.raw.includes(name)).length,
      staleAudioForChangedPhrase:third.cached,mp3Decoded:sent};
    if(control) return result;
    const stopped = async (work,code="interview_speech_review") => {
      try { assert.equal((await work()).code,code); }
      catch(error){ if(error.code!==code) throw error; }
    };
    await stopped(()=>speak({revision:2}),"interview_revision_conflict");
    await stopped(()=>speak({voice:"Other"}));
    await stopped(()=>phrase("未核另一段"));
    await stopped(()=>phrase(prompts[1],{actor:{...actor,principalId:"other"}}),"interview_forbidden");
    db.exec("DELETE FROM interview_tts_cache");
    db.prepare("INSERT INTO interview_tts_cache VALUES(?,?,?,0)").run(sessionId+":item",Buffer.alloc(1),"");
    fail=true;
    await assert.rejects(phrase(prompts[1]),e=>e.code==="interview_tts_failed" && !e.message.includes(key) && !e.message.includes(name));
    fail=false;
    onKey=()=>{db.exec("UPDATE case_question_revisions SET definition='{}'")};
    await stopped(()=>speak(),"interview_question_unsupported");
    db.prepare("UPDATE case_question_revisions SET definition=?").run(definition);
    onKey=()=>{current=false;};
    await stopped(()=>phrase(prompts[1]));
    assert.equal(packets.length,sent);
    assert.ok(db.prepare("SELECT definition FROM case_question_revisions").get().definition===definition);
    assert.ok(![name,key,caseId,actor.principalId,sessionId].some(t=>JSON.stringify(logs).includes(t)));
    Object.assign(result,{blocked:["revision","voice","unknown","identity","transport","changedDuringKeyLookup","revokedDuringKeyLookup"],
      hostCheckCalls:timings.length,hostCheckMs:+timings.reduce((a,b)=>a+b,0).toFixed(2),
      matchedApprovedText:true,auditWithoutMarkers:true,legacyCacheIgnored:true});
    return result;
  } finally {
    globalThis.fetch=transport;
    receiver.closeAllConnections(); receiver.close();
    supplement.shutdown(); delivery.revoke(); await host.disposeAllAsync(); db.close();
    rmSync(dir,{recursive:true,force:true});
  }
}
const control = process.argv[3] && await exercise(resolve(process.argv[3]),true);
const candidate = await exercise(join(root,"plugins/dsh-engine/cases"),false);
console.log(JSON.stringify({transport:"loopback",speech:"local espeak-ng Mandarin / FFmpeg MP3",control,candidate},null,2));
