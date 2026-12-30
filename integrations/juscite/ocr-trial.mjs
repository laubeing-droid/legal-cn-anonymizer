// Original and copy are synthetic. Real Juscite queue, Python renderer and
// polling client. The transport only contacts our loopback receiver.
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { createOutboundSession } from "../../packages/engine/src/outbound.ts";
import { bindJuscite } from "./binding.mjs";

const load = name => import(pathToFileURL(resolve(process.argv[2],"plugins/dsh-engine/workspace",name)));
const {createMaterialOcrService} = await load("material-ocr.js");
const {runOcrWorker} = await load("intake-document.js");
const {revisionKey} = await load("extract.mjs");
const require = createRequire(new URL("../../packages/engine/package.json",import.meta.url));
const {createCanvas} = require("@napi-rs/canvas");
const dir = await mkdtemp(join(tmpdir(),"lca-page-"));
const base = "https://ocr.invalid", caseId = "private-case-14", file = "private-file-15.png";
const route = {baseUrl:base+"/submit",provider:"ocr",api:"ocr",model:"user-endpoint",caseId,page:1};
const calls = [];
let mode, current;
const receiver = createServer(async (req,res)=>{
  const chunks = [];
  for await (const b of req) chunks.push(b);
  calls.push({ path:req.url, body:Buffer.concat(chunks), headers:req.headers });
  if (req.url === "/submit" && mode === "withdraw") current=false;
  const upload = mode === "redirect" ? "https://another.invalid" : base;
  const rows = {
    "/submit": { uploadUrl:upload+"/upload", pollUrl:base+"/poll" },
    "/upload": {}, "/poll": { status:"done", resultUrl:base+"/result" },
    "/result": { pageIndex:1, text:"8000" },
  };
  res.end(JSON.stringify(rows[req.url]));
});
const signal = AbortSignal.timeout(60000);
try {
  receiver.listen(0,"127.0.0.1");
  await once(receiver,"listening");
  const canvas=createCanvas(400,96), pen=canvas.getContext("2d");
  pen.fillStyle="#fff"; pen.fillRect(0,0,400,96);
  pen.fillStyle="#111"; pen.font="26px sans-serif";
  pen.fillText("13812345678",16,56); pen.fillText("8000",285,56);
  const source = join(dir,file), bytes=canvas.toBuffer("image/png");
  await writeFile(source,bytes);
  route.revision = revisionKey(bytes);
  let original;
  await runOcrWorker({mode:"ocr_pages",source,engine:"render",pages:[1],dpi:144},
    {signal,onPage:r=>{if (r.image) original=Buffer.from(r.image,"base64");}});
  assert.ok(original?.length);
  pen.fillStyle="#000";pen.fillRect(0,0,255,96);
  const copy=canvas.toBuffer("image/png");
  const results = {};
  for (mode of ["approved","wrongCase","redirect","withdraw"]) {
    calls.length=0;
    current=true;
    const session = createOutboundSession({matter:caseId,version:route.revision,recipient:base,task:"ocr",
      threadId:"ocr-14",required:[caseId,file],rules:"trial",isCurrent:()=>current,images:[{original,copy}]});
    const binding = bindJuscite([{route,session,channels:["vision"]}]);
    const request={signal,json:async()=>({endpoint:route.baseUrl,token:"inert-key-16"})};
    const service=createMaterialOcrService({
      dataDir:join(dir,mode),keychain:new Map(),media:{owner:r=>assert.equal(r,request)},
      readWorkspacePath:()=>({root:dir}),resolveInside:resolve,
      resolveOutbound:binding.resolveOutbound,
      authorizeExternal:({provider})=>assert.equal(provider,"ocr.invalid"),
      fetchExternal:(dest,init)=>{
        const url=new URL(dest);
        assert.equal(url.origin,base);
        assert.equal(init.redirect,"error");
        return fetch("http://127.0.0.1:"+receiver.address().port+url.pathname,init);
      },
    });
    await service.configure(request);
    const matter=mode==="wrongCase"?"different":caseId;
    const job=await service.start(request,{caseId:matter,paths:[file],
      ocr:{engine:"user-endpoint",pages:[1],dpi:144,allowExternal:true}});
    let status;
    do {
      await delay(30,undefined,{signal});
      status=await service.get(request,matter,job.id);
    } while(["running","queued"].includes(status.status));
    binding.revoke();
    assert.equal(status.status,mode==="approved"?"completed":"failed",status.error);
    assert.deepEqual(calls.map(x=>x.path),mode==="approved"?["/submit","/upload","/poll","/result"]:
      mode==="wrongCase"?[]:["/submit"]);
    if (calls.length) assert.deepEqual(JSON.parse(calls[0].body),{pageIndex:1,total:1,language:"chi_sim+eng",format:"png"});
    for(const row of calls){
      assert.ok(!row.body.equals(original) && !row.body.equals(bytes));
      for(const key of [file,caseId,route.revision]) assert.ok(!JSON.stringify(row.headers).includes(key));
    }
    if(mode==="approved"){
      assert.ok(calls[1].body.equals(copy));
      assert.ok(!calls[1].headers.authorization);
      assert.equal(status.pages[0].text,"8000");
    }
    results[mode]={status:status.status,received:calls.length,uploads:calls.filter(x=>x.path==="/upload").length};
  }
  assert.ok(bytes.equals(await readFile(source)));
  console.log(JSON.stringify({sourceUnchanged:true,exactCopy:true,remoteProvider:false,results},null,2));
} finally {
  receiver.closeAllConnections();
  receiver.close();
  await rm(dir,{recursive:true,force:true});
}
