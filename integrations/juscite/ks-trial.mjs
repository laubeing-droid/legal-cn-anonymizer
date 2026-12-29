// The child's only transport redirects the reserved test domain to a real
// local HTTP receiver. Credentials, names and documents are synthetic.
import { fork } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL, fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { createOutboundSession } from "../../packages/engine/src/outbound.ts";
import { bindJuscite } from "./binding.mjs";

const root = resolve(process.argv[2], "plugins/dsh-engine/knowledge");
const model = "local-synthetic", base = "https://knowledge.invalid/v1";
const url = base + "/chat/completions", source = "松涛试验公司", prompt = source + " 应付 880 元";
if (process.argv[3] === "child") {
  const receive = globalThis.fetch;
  globalThis.fetch = (dest, init) => {
    assert.equal(dest, url);
    return receive("http://127.0.0.1:" + process.argv[4] + "/trial", init);
  };
  await import(pathToFileURL(join(root, "ks/outbound-gate.mjs")));
  const send = (dest, text, id = model) => fetch(dest, {
    method: "POST", headers: {"content-type":"application/json", "x-trace":"test-private-trace"},
    body: JSON.stringify({model:id, messages:[{role:"user",content:text}]}),
  });
  assert.equal((await send(url, prompt)).status, 200);
  for (const args of [[url+"/other",prompt], [url,prompt,"other"], [url,"未核对的另一份材料"], [url,prompt]]) {
    await assert.rejects(send(...args), /privacy_outbound_blocked/);
  }
  process.disconnect();
} else {
  const { KsHost, normalizeKsConfig } = await import(pathToFileURL(join(root,"ks-host.mjs")));
  const records = [];
  let current = true;
  const receiver=createServer(async(req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    records.push({headers:req.headers, body:JSON.parse(Buffer.concat(chunks).toString())});
    res.end("ok");
  });
  receiver.listen(0,"127.0.0.1");
  await once(receiver,"listening");
  const session = createOutboundSession({
    matter:"trial",version:"1",recipient:url,task:"knowledge",rules:"v1",threadId:"private_ks_73",
    constants:[model], required:[source],reviewed:[{original:prompt,copy:"企业甲 应付 880 元"}],
    isCurrent:()=>current,
  });
  const route = {model,baseUrl:url,provider:"ks",api:"openai"};
  const delivery = bindJuscite([{session,route,channels:["pi-payload"]}]);
  let checks=0;
  const ks = new KsHost(normalizeKsConfig({llm:{baseUrl:base,model,apiKey:"inert-test-key"}}),
    domain=>{
      assert.equal(domain, "knowledge:knowledge.invalid");
      if (++checks === 4) current=false;
    }, delivery.resolveOutbound);
  const child=fork(fileURLToPath(import.meta.url),[process.argv[2],"child",String(receiver.address().port)],{
    env:ks._buildEnv(), silent:true, execArgv:[],timeout:20000,
  });
  try {
    ks._wireChild(child);
    const [code] = await once(child,"exit");
    if(code) console.error("ipc checks",checks,records.length);
    assert.equal(code,0);
    assert.equal(records.length,1);
    assert.ok(!JSON.stringify(records).includes(source));
    assert.equal(records[0].headers["x-trace"],undefined);
    assert.equal(records[0].body.messages[0].content,"企业甲 应付 880 元");
    console.log(JSON.stringify({ksHost:true, childIPC:true, liveDatabase:false,loopbackPosts:1,
      retainedAmount:true, removedTrace:true,denied:["path","model","newMaterial","revoked"]}));
  } finally {
    delivery.revoke();
    receiver.closeAllConnections();
    receiver.close();
    if (child.connected) child.kill();
  }
}
