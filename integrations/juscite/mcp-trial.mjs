// Real runtime provider + its installed MCP SDK. The receiving endpoint is
// a loopback synthetic search service, not a real knowledge base.
import { createServer } from "node:http";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { createOutboundSession } from "../../packages/engine/src/outbound.ts";
import { bindJuscite } from "./binding.mjs";

const load = file => import(pathToFileURL(resolve(process.argv[2], "runtime/dist/mcp", file)));
const { McpToolProvider } = await load("provider.js");
const { DEFAULT_MCP_SEARCH } = await load("config.js");
const control = process.argv.includes("--control");
const serverId = "local-matter-73", threadId = "private_thread_51";
const source = "秋岭虚构仓储有限公司", original = source + " 支付租金 990 元";
const copy = "承租方甲 支付租金 990 元";
const counts = { initialized:0, listed:0, calls:0, errors:0, raw:0, routed:0, exact:0 };
let current = true, interrupt = "", clientNameDisclosed = false;
const receiver = createServer(async (req, res) => {
  if (req.method !== "POST") { res.writeHead(405).end(); return; }
  let body = "";
  req.setEncoding("utf8");
  for await (const part of req) body += part;
  const wire = body + JSON.stringify(req.headers) + req.url;
  if (wire.includes(serverId)) clientNameDisclosed = true;
  if (wire.includes(threadId) || wire.includes("private_folder_81")) counts.routed++;
  if (wire.includes(source)) counts.raw++;
  const { id, method, params } = JSON.parse(body);
  const reply = result => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc:"2.0",id,result }));
  };
  if (method === "initialize") {
    counts.initialized++;
    return reply({ protocolVersion:params.protocolVersion, capabilities:{tools:{}}, serverInfo:{name:"synthetic",version:"1"} });
  }
  if (method === "tools/list") {
    counts.listed++;
    return reply({ tools: ["search","save"].map(name => ({ name, description:"synthetic", annotations:{readOnlyHint:name==="search"},
      inputSchema:{type:"object",properties:{query:{type:"string"}},required:["query"]} })) });
  }
  if (method !== "tools/call") { res.writeHead(202).end(); return; }
  counts.calls++;
  if (params.name === "search" && JSON.stringify(params.arguments) === JSON.stringify({query:copy})) counts.exact++;
  if (interrupt) {
    if (interrupt === "revoke") current = false;
    interrupt = "";
    counts.errors++;
    res.destroy();
    return;
  }
  return reply({content:[{type:"text",text:"local-ok"}]});
});
receiver.listen(0,"127.0.0.1");
await once(receiver,"listening");
const url = "http://127.0.0.1:" + receiver.address().port + "/mcp";
const route = { model:"search",api:"mcp-streamable-http",provider:serverId,baseUrl:url,threadId };
const session = createOutboundSession({ matter:"mcp",version:"1",recipient:url,task:"search",rules:"v1",
  threadId,required:[source],reviewed:[{original,copy}],isCurrent:()=>current });
const binding = bindJuscite([{session,route,channels:["pi-payload"]}]);
const config = {enabled:true, search:DEFAULT_MCP_SEARCH, servers:{[serverId]:{
  enabled:true,transport:"streamable-http",url,env:{},headers:{},args:[],trustScope:"user",
  trustedWorkspaceRoots:[],timeoutMs:8000,
}}};
const provider = new McpToolProvider({ config, resolveOutbound:binding.resolveOutbound });
const args = Object.freeze({query:original});
const call = (params=args, thread=threadId, tool="search") =>
  provider.callTool(serverId+"/"+tool,params,{threadId:thread,timeoutMs:8000});
const requireReply = async promise => assert.ok((await promise)?.content?.[0]?.text === "local-ok");
let refused = 0;
async function refuse(fn, expected=0) {
  const before = counts.calls;
  await assert.rejects(fn);
  assert.equal(counts.calls-before,expected);
  refused++;
}
try {
  await provider.startInitialization();
  await requireReply(call());
  assert.ok(args.query === original);
  if (control) {
    assert.equal(counts.raw,1);
  } else {
    assert.equal(counts.exact,1);
    interrupt = "retry";
    await requireReply(call());
    assert.equal(counts.calls,3);
    const beforeParallel = counts.calls;
    const pair = await Promise.allSettled([call(),call(args,"other")]);
    assert.deepEqual(pair.map(p=>p.status),["fulfilled","rejected"]);
    assert.equal(counts.calls-beforeParallel,1);
    refused++;
    await refuse(()=>call(args,threadId+"2"));
    await refuse(()=>provider.callTool(serverId+"/search",args,{threadId,principalId:"different-principal"}));
    await refuse(()=>call({...args,path:"private_folder_81"}));
    await refuse(()=>call({query:"请联系未核对的新委托人"}));
    await refuse(()=>call(args,threadId,"save"));
    await refuse(()=>call(args,""));
    interrupt = "revoke";
    await refuse(()=>call(),1);
    await refuse(()=>call());
    assert.equal(counts.raw+counts.routed,0);
    assert.equal(counts.calls,5);
    assert.equal(counts.exact,5);
    assert.equal(clientNameDisclosed,false);
    assert.equal(counts.errors,2);
  }
  console.log(JSON.stringify({control,localOnly:true,clientNameDisclosed,refused,...counts},null,2));
} finally {
  binding.revoke();
  await provider.close();
  receiver.close();
  receiver.closeAllConnections();
}
