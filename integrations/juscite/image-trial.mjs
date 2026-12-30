// Synthetic material, no credentials or vendor requests. Run with a sandboxed
// Juscite checkout and its real image-worker.py (Pillow in JUSCITE_OFFICE_PYTHON).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createOutboundSession } from "../../packages/engine/src/outbound.ts";
import { bindJuscite } from "./binding.mjs";

const root = resolve(process.argv[2]);
const control = process.argv.includes("--control");
const load = path => import(pathToFileURL(join(root, path)));
const { DshPluginHost } = await load("runtime/dist/host/dsh/host.js");
const { createImageJobs } = await load("plugins/dsh-engine/workspace/images.js");
const dir = await mkdtemp(join(tmpdir(), "local-generation-"));
const name = "合成青榆文具店", copy = "为商户甲画一张860元收款流程图";
const prompt = copy.replace("商户甲", name);
const endpoint = "https://drawing.example.invalid/v1/images/generations";
const model = "demo", actor = "local-owner", caseId = "local-case", threadId = "local-thread";
const requestId = "private_request_42";
const route = { caseId, threadId, principalId: actor, model, baseUrl: endpoint,
  revision: createHash("sha256").update(prompt).digest("hex"),
  provider: "workspace", api: "images/generations", purpose: "generate" };
let current = true;
const binding = bindJuscite([{ route, channels:["pi-payload"],
  session:createOutboundSession({matter:caseId, version:route.revision, recipient:endpoint,
    task:route.purpose, rules:"1", threadId, required:[name],
    reviewed:[{original:prompt,copy}], isCurrent:()=>current}),
}]);
const packets = [], logs = [], blocked = [];
const receiver = createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  packets.push({ headers:req.headers, body:JSON.parse(body) });
  res.writeHead(200, {"content-type":"application/json"});
  res.end(JSON.stringify({data:[{b64_json:"iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAIAAADZrBkAAAAAG0lEQVR4nGNkYGhgIB0wkaFnVNuotlFtdNUGADcYAKQ2zqQ+AAAAAElFTkSuQmCC"}]}));
});
await new Promise(r => receiver.listen(0, "127.0.0.1", r));
const host = new DshPluginHost({dataDir:dir,store:{},bus:{},gate:{},userInputGate:{},
  logger:{info:s=>logs.push(s)},resolveOutbound:binding.resolveOutbound});
const connection = name => host.buildRowPluginContext("juscite.bridge."+name,["connection"],[],{}).face.connection;
assert.equal(connection("juscite-docs").reviewImagePrompt, undefined);
const prepare = connection("juscite-workspace").reviewImagePrompt;
assert.equal(typeof prepare,control ? "undefined" : "function");
const keychain = { has:()=>true, set:()=>{}, get:()=>"local-demo" };
const jobs = createImageJobs({
  dataDir:dir, keychain, reviewImagePrompt:prepare,
  assertOutbound:host=>assert.equal(host,new URL(endpoint).hostname),
  send:(url, options)=>{
    assert.equal(url,endpoint);
    // Only the fixture transport maps the configured HTTPS destination to this listener.
    return fetch("http://127.0.0.1:"+receiver.address().port+"/v1/images/generations",options);
  },
});
const signal = new AbortController().signal;
const scope = {actor,caseId,threadId,key:JSON.stringify([actor,caseId,threadId])};
const grant = (text=prompt, s=scope) => jobs.settings({action:"authorize", endpoint, model, prompt:text,
  caseId:s.caseId, threadId:s.threadId},s.actor);
const send = (id, text=prompt, s=scope) => jobs.generate(s, {requestId:id,prompt:text},signal,async()=>{});
try {
  await jobs.settings({action:"save",endpoint,model,token:"local-demo"},actor);
  await grant();
  const image = await send(requestId);
  assert.equal(JSON.parse(image.content[0].text).outcome,"completed");
  assert.equal(image.content[1].mimeType,"image/png");
  const replay = await send(requestId);
  assert.deepEqual(JSON.parse(replay.content[0].text), JSON.parse(image.content[0].text));
  assert.deepEqual(replay.content[1], image.content[1]);
  assert.equal(jobs.list(scope.key)[0].requestId,requestId);
  assert.equal(packets.length,1);
  const packet = packets[0], header = packet.headers["x-client-request-id"];
  assert.deepEqual(packet.body,{model,prompt:control ? prompt : copy,n:1});
  assert.equal(header===requestId,control);
  if (!control) {
    for (const text of [name,caseId,actor,threadId,requestId,route.revision])
      assert(!JSON.stringify(packets).includes(text));
    for (const [kind,text,s] of [
      ["no_grant",prompt,scope],["changed_amount",prompt.replace("860","8600"),scope],
      ["other_thread",prompt,{...scope,threadId:"other"}],
      ["other_case",prompt,{...scope,caseId:"another"}],
      ["other_actor",prompt,{...scope,actor:"another"}],
      ["inactive",prompt,scope],["revoked",prompt,scope],
    ]) {
      if (kind!=="no_grant") await grant(text,s);
      current=kind!=="inactive";
      if (kind==="revoked") binding.revoke();
      await assert.rejects(send(kind,text,s),/image_(copy|review)_required/);
      assert.equal(packets.length,1);
      blocked.push(kind);
    }
    assert(!JSON.stringify(logs).includes(name));
  }
  console.log(JSON.stringify({control,loopback:true,delivered:packets.length,
    nameInBody:packet.body.prompt.includes(name), localRequestId:header===requestId,
    amountKept:packet.body.prompt.includes("860元"),pngReturned:true,replayedLocally:true,blocked}));
} finally {
  jobs.close();
  await host.disposeAllAsync();
  binding.revoke();
  receiver.close();
  await rm(dir,{recursive:true,force:true});
}
