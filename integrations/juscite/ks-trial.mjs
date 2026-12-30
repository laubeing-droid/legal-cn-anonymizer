// The child's only transport redirects the reserved test domain to a real
// local HTTP receiver. Credentials, names and documents are synthetic.
import { fork } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL, fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { createOutboundSession } from "../../packages/engine/src/outbound.ts";
import { bindJuscite } from "./binding.mjs";

const root = resolve(process.argv[2], "plugins/dsh-engine/knowledge");
const model = "local-synthetic";
const controlGate = resolve(process.argv[2],"control-gate.mjs");
const source = "松涛试验公司", prompt = source + " 应付 880 元";
if (process.argv[3] === "control") {
  await import(pathToFileURL(controlGate));
  const target = new URL("http://127.0.0.1:"+Number(process.argv[4])+"/v1/chat/completions");
  const result = await fetch(target.href,{method:"POST",headers:{"content-type":"application/json","x-trace":"test-private-trace"},
    body:JSON.stringify({model,messages:[{role:"user",content:prompt}]})});
  assert.equal(result.status,200);
  process.disconnect();
} else if (process.argv[3] === "child") {
  const url = process.env.LLM_BASE_URL + "/chat/completions";
  const receive = globalThis.fetch;
  globalThis.fetch = (dest, init) => {
    assert.equal(dest, url);
    if (process.argv[5] === "proxy") {
      assert.equal(dest,"http://127.0.0.1:"+Number(process.argv[4])+"/v1/chat/completions");
      return receive(dest,init);
    }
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
  const receiver=createServer(async(req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    records.push({headers:req.headers, body:JSON.parse(Buffer.concat(chunks).toString())});
    res.end("ok");
  });
  receiver.listen(0,"127.0.0.1");
  await once(receiver,"listening");
  const {DshPluginHost}=await import(pathToFileURL(resolve(process.argv[2],"runtime/dist/host/dsh/host.js")));
  const dataDir=mkdtempSync(join(tmpdir(),"ks-test-"));
  try {
    let control;
    if (existsSync(controlGate)) {
      const child=fork(fileURLToPath(import.meta.url),[process.argv[2],"control",String(receiver.address().port)],{
        env:{LLM_BASE_URL:"http://127.0.0.1:"+receiver.address().port+"/v1"},silent:true,execArgv:[],timeout:20000,
      });
      const [code]=await once(child,"exit");
      assert.equal(code,0);
      assert.equal(records.length,1);
      const packet=records.pop();
      assert.ok(packet.body.messages[0].content===prompt && packet.headers["x-trace"]==="test-private-trace");
      control={loopbackPosts:1,exposedSource:true,exposedTrace:true};
    }
    for(const [i,base] of ["https://knowledge.invalid/v1","http://127.0.0.1:"+receiver.address().port+"/v1"].entries()) {
      const url=base+"/chat/completions";
      let current=true;
      const session = createOutboundSession({
        matter:"trial",version:"1",recipient:url,task:"knowledge",rules:"v1",threadId:"private_ks_73",
        constants:[model], required:[source],reviewed:[{original:prompt,copy:"企业甲 应付 880 元"}],
        isCurrent:()=>current,
      });
      const route = {model,baseUrl:url,provider:"ks",api:"openai"};
      const delivery = bindJuscite([{session,route,channels:["pi-payload"]}]);
      const host=new DshPluginHost({dataDir,store:{},bus:{},gate:{},userInputGate:{},resolveOutbound:delivery.resolveOutbound});
      const {resolveKnowledge}=host.buildRowPluginContext("juscite.bridge.juscite-knowledge",["connection"],[],{}).face.connection;
      let checks=0;
      const ks = new KsHost(normalizeKsConfig({llm:{baseUrl:base,model,apiKey:"inert-test-key"}}),
        domain=>{
          assert.equal(domain, "knowledge:"+new URL(base).hostname);
          if (++checks === 4) current=false;
        }, resolveKnowledge);
      const child=fork(fileURLToPath(import.meta.url),[process.argv[2],"child",String(receiver.address().port),i?"proxy":"remote"],{
        env:ks._buildEnv(), silent:true, execArgv:[],timeout:20000,
      });
      try {
        ks._wireChild(child);
        const [code] = await once(child,"exit");
        if(code) console.error("ipc checks",checks,records.length);
        assert.equal(code,0);
        assert.equal(records.length,i+1);
        assert.ok(!JSON.stringify(records).includes(source));
        assert.equal(records[i].headers["x-trace"],undefined);
        assert.ok(records[i].body.messages[0].content==="企业甲 应付 880 元");
        assert.ok(records[i].headers.authorization==="Bearer inert-test-key");
      } finally {
        delivery.revoke();
        await host.disposeAllAsync();
        if (child.connected) child.kill();
      }
    }
    console.log(JSON.stringify({control,ksHost:true, dshContext:true, childIPC:true, liveDatabase:false,loopbackPosts:records.length,
      routes:["external mapped to loopback","configured loopback proxy"],retainedAmount:true,removedTrace:true,
      deniedPerRoute:["path","model","newMaterial","revoked"]}));
  } finally {
    receiver.closeAllConnections();
    receiver.close();
    rmSync(dataDir,{recursive:true,force:true});
  }
}
