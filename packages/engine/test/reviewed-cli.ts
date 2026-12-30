// Synthetic CLI integration: exercise the real signed path after scrub withholds a draft.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";

export async function signedCliText(cli: string, text: string, mode: string, env = process.env, matter="example") {
  const dir = mkdtempSync(join(tmpdir(), "signed-cli-"));
  const input = join(dir,"source.txt"), output=join(dir,"copy.txt");
  writeFileSync(input,text);
  const child=spawn(process.execPath,[cli,"review","--in",input,"--out",output,"--matter",matter,"--mode",mode,"--no-transcript"],
    {env:{...env,LCA_VAULT_ROOT:env.LCA_VAULT_ROOT||join(dir,"vault")},stdio:["ignore","pipe","pipe"]});
  const stopped=once(child,"exit");
  try {
    const url=await Promise.race([once(child.stdout,"data").then(([v])=>String(v).trim().replace(/^review panel: /,"")),
      stopped.then(()=>{throw Error("review ended before loading")})]);
    assert.equal(new URL(url).hostname,"127.0.0.1");
    const post=(route:string,body:unknown)=>fetch(url+"/api/"+route,{method:"POST",headers:{"content-type":"application/json","x-lca-review":"1"},body:JSON.stringify(body)});
    const state=await fetch(url+"/api/state").then(r=>r.json()) as {spans:{index:number,status:string}[]};
    assert.equal((await post("apply",{})).status,422);
    assert.equal(existsSync(output),false);
    for(const span of state.spans.filter(s=>s.status==="active"))
      assert.equal((await post("decision",{op:"confirm",index:span.index})).status,200);
    const signed=await post("apply",{});
    assert.equal(signed.status,200);
    const receipt=await signed.json() as {schemaVersion:string,counts:Record<string,number>,ner:{available:boolean},verify:{status:string}, text:string};
    assert.equal(receipt.schemaVersion,"review-apply-receipt-v0");
    assert.equal(readFileSync(input,"utf8"),text);
    assert.equal(readFileSync(output,"utf8"),receipt.text);
    await post("shutdown",{});
    assert.equal((await stopped)[0],0);
    return receipt;
  } finally {
    if(child.exitCode===null && child.signalCode===null){child.kill();await stopped}
    rmSync(dir,{recursive:true,force:true});
  }
}
