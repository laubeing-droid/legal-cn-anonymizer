// Real Juscite modules + Pi SDK, loopback only. Synthetic strings and pixels.
// No shell, remote credentials, browser cookies or original messages in reports.
import {bindJuscite} from "./binding.mjs";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createServer} from "node:http";
import {createRequire} from "node:module";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {createOutboundSession} from "../../packages/engine/src/outbound.ts";
import {remainingLiterals} from "../../packages/engine/src/verify/literals.ts";

const host=resolve(process.argv[2]);
const root=pathToFileURL(join(host,"/"));
const from = file => import(new URL(file,root).href);
const runtime = file=>from("runtime/dist/"+file+".js");
const plugin = file=>from("plugins/dsh-engine/"+file);
const {createPiModels}=await runtime("delegate/pi/models");
const {executeClassificationImpl,completeTextImpl,summarizeItemsImpl}=await runtime("delegate/pi/projection-text");
const {wrapDeclarationImpl}=await runtime("delegate/pi/tool-wrapper");
const {FileAttachmentStore,DEFAULT_ATTACHMENT_STORE_CONFIG}=await runtime("attachments/attachment-store");
const {resolveTurnAttachments,effectiveAttachmentIds,formatTextFallbackBlock}=await runtime("attachments/attachment-turn");
const {reviewedRetrieval}=await plugin("knowledge/retrieval-plan.mjs");
const {withVideoContext}=await plugin("workspace/video/context.js");
const {createSanitizedLlm,HumanMessage}=await plugin("workspace/video/adapters.js");
const {createVisionTranscriptionService}=await plugin("workspace/materials-lib/mj-vision.js");
const {normalizeContext}=await from("runtime/node_modules/@earendil-works/pi-ai/dist/index.js");
const require=createRequire(new URL("../../packages/engine/package.json",import.meta.url));
const {createCanvas}=require("@napi-rs/canvas");
const sharp=require("sharp");
const temp = await mkdtemp(join(tmpdir(),"local-juscite-"));
const threadId="thread_private_9831", turnId="turn_private_7613", toolId="call_private_2233";
const name="晴舟印务", filename="晴舟印务收据.png", phrase="2026-08-07 618.70";
const signal=new AbortController().signal;
const post=[], traces=[], report={node:process.version, received:[], routes:{}, stopped:[], tests:{}};
let fault;
const request=createServer(async(req,res)=>{
  const data=[];
  for await(const chunk of req) data.push(chunk);
  const wire=Buffer.concat(data).toString("utf8");
  const body=JSON.parse(wire);
  const read={url:req.url,headers:req.headers,body,wire,status:"disconnect"};
  post.push(read);
  res.once("finish",()=>{read.status=res.statusCode;});
  if(fault){const fail=fault;fault=undefined;return fail(res);}
  const json=o=>{res.setHeader("content-type","application/json");res.end(JSON.stringify(o));};
  if(req.url.endsWith("/decisions"))return json({answers:[{value:true}]});
  if(req.url.endsWith("/rerank"))return json({results:[{index:1,relevance_score:.91},{index:0,relevance_score:.54}]});
  if(req.url.endsWith("/read-image"))return json({choices:[{finish_reason:"stop",message:{content:phrase}}]});
  if(post.length===1){
    res.statusCode=429;
    res.setHeader("retry-after-ms","25");
    return json({error:{message:"retry",type:"rate_limit_error"}});
  }
  res.setHeader("content-type","text/event-stream");
  const emit=o=>res.write("data: "+JSON.stringify(o)+"\n\n");
  if(req.url.endsWith("/responses")){
    const item={id:"msg_1",type:"message",role:"assistant",content:[{type:"output_text",text:"OK",annotations:[]}]};
    emit({type:"response.created",response:{id:"resp_1",status:"in_progress",model:body.model,output:[]}});
    emit({type:"response.output_item.added",output_index:0,item:{...item,content:[]}});
    emit({type:"response.content_part.added",output_index:0,content_index:0,part:{type:"output_text",text:"",annotations:[]}});
    emit({type:"response.output_text.delta",output_index:0,content_index:0,delta:"OK"});
    emit({type:"response.output_item.done",output_index:0,item});
    emit({type:"response.completed",response:{id:"resp_1",status:"completed",model:body.model,output:[item],usage:{input_tokens:5,output_tokens:2,total_tokens:7}}});
  } else {
    const chunk=(delta,finish_reason)=>emit({id:"example",object:"chat.completion.chunk",created:1,model:body.model,choices:[{index:0,delta,finish_reason}]});
    chunk({role:"assistant",content:"OK"},null);chunk({},"stop");
  }
  res.end("data: [DONE]\n\n");
});
await new Promise(r=>request.listen(0,"127.0.0.1",r));
const baseUrl="http://127.0.0.1:"+request.address().port+"/v1";
const model="gpt-4o-mini";
const settings={model,baseUrl,apiKey:"synthetic-local-only",endpointFormat:"chat_completions"};
const catalog={primary:model,pro:model,flash:model,entries:[model]};


try {
  // Two attachments are staged by Juscite's own private store. A copy has
  // changed pixels only in the synthetic identity area, never the receipt.
  const attachments=new FileAttachmentStore({rootDir:temp,config:DEFAULT_ATTACHMENT_STORE_CONFIG});
  const images=[];
  for(const h of [104,2048]){
    const c=createCanvas(380,h),g=c.getContext("2d");
    g.fillStyle="white";g.fillRect(0,0,380,h);
    g.fillStyle="#b00000";g.fillRect(0,0,180,42);
    g.fillStyle="white";g.font="18px sans-serif";g.fillText("ID-77-PRIV",12,26);
    g.fillStyle="black";g.fillText(phrase,20,h-15);
    const original=c.toBuffer("image/png");
    g.fillRect(0,0,180,42);
    const copy=c.toBuffer("image/png");
    const meta=await attachments.create({threadId,name:filename,data:original,mimeType:"image/png"});
    images.push({original,copy,id:meta.id});
  }
  const ids=effectiveAttachmentIds([{kind:"user_message",attachmentIds:[images[0].id]}],[images[1].id]);
  process.env.JUSCITE_IMAGE_INPUT="1";
  const loaded=await resolveTurnAttachments({store:attachments,threadId,model,attachmentIds:ids});
  assert.equal(loaded.imageAttachments.length,2);
  const localPath=loaded.fileReferences[0].localFilePath;
  const confidential=[threadId,turnId,toolId,name,filename,temp,localPath,"hidden_local_698",...ids];
  const noLeak=payload=>{
    const encoded=JSON.stringify(payload);
    assert.ok(!remainingLiterals(encoded.replace(/\\[nrtf]/g,""),confidential),"private value in request");
    for(const img of images) assert.ok(!encoded.includes(img.original.toString("base64")),"raw image in request");
  };
  // Use the host's actual summary template. Both examples stop before
  // streaming. Only these two authored rows are paired, without storing
  // any upstream instruction text or approving arbitrary new transcripts.
  const summaryRows=(org,path)=>[
    {kind:"user_message",text:org+" "+phrase},
    {kind:"assistant_text",text:org+" "+path},
  ];
  const summaryPrompt=async rows=>{
    let text;
    const capture={...createPiModels(settings,catalog),streamFn:(_m,context)=>{
      text=context.messages.at(-1).content;
      throw Error("local_preview");
    }};
    await assert.rejects(summarizeItemsImpl(capture,settings,catalog,rows,signal),/local_preview/);
    return text;
  };
  const reviewed=[
    ["请帮助整理"+name+" "+temp,"请帮助整理企业甲的材料"],
    ["查看"+name,"查看企业甲"],
    ["晴舟 印务 "+phrase+" "+filename,"企业甲 "+phrase+" 材料甲"],
    ["错误 "+localPath+" "+threadId+" "+name,"材料甲读取失败"],
    ["已读取"+name+" "+phrase+" "+localPath+"。继续。","已读取企业甲 "+phrase+" 材料甲。继续。"],
    ["文档路径"+localPath,"材料甲"],
    [name+" "+phrase,"企业甲 "+phrase],
    [name,"企业甲"],[filename,"材料甲"],
    ["是否付款 "+name,"是否付款 企业甲"],
    [name+" 付款凭据","企业甲 付款凭据"],
    ...[0,1].map(i=>[name+" 交付"+i+" "+phrase,"企业甲 交付"+i+" "+phrase]),
    [name+" "+filename,"企业甲 材料甲"],
    [await summaryPrompt(summaryRows(name,localPath)),await summaryPrompt(summaryRows("企业甲","材料甲"))],
  ].map(([original,copy])=>({original,copy}));
  const constants=[model,"system","user","assistant","text","image","image/png","image_url","input_text",
    "read","tool","function","toolCall","toolResult","string","object","juscite-pi","toolUse","openai-completions",
    "按日期梳理","receipt","number","amount","json_schema","web_search","web_search_call.action.sources",
    "choice","yes","no","paid"];
  function timed(session) {
    return {...session, async prepareOutbound(input) {
      const time=performance.now();
      const copy=await session.prepareOutbound(input);
      report.routes[input.channel]=(report.routes[input.channel]??0)+1;
      traces.push({channel:input.channel,ms:Math.round((performance.now()-time)*10)/10});
      return copy;
    }};
  }
  const active = new Map();
  let current=true;
  const sessionFor=route=>{
    const recipient=JSON.stringify([route.provider,route.api,route.model,route.baseUrl]);
    if (route.threadId && route.threadId!==threadId)throw Error("invalid_thread");
    const task=route.threadId ? "chat" : "background";
    const key=JSON.stringify([recipient,task]);
    if(!active.has(key)) active.set(key,timed(createOutboundSession({
      matter:"synthetic",rules:"synthetic-v1",task,version:"1",recipient,threadId,
      tools:[{tool:"read",field:"path",value:localPath}],
      required:[name,"hidden_local_698",temp,...ids],
      reviewed,constants,images,isCurrent:()=>current,
    })));
    return active.get(key);
  };
  const route={threadId,provider:"juscite-pi",api:"openai-completions",model,baseUrl};
  const chat=sessionFor(route);
  const bound=bindJuscite([{route,session:chat,turnId,channels:["pi","pi-payload"]}]);
  const {resolveTool}=bound;
  const {initDelegate}=await runtime("cli/serve-entry");
  // Real host composition. Only local service dependencies not used by
  // this call (database, UI, credentials) are absent from the fixture.
  const {piBundle:primary,piDelegate}=initDelegate({
    config:{dataDir:temp},piSettings:settings,modelCatalog:catalog,
    legalGuidance:[],dshHostRef:{},assertIdentityRef:{},skillsFace:()=>undefined,
    getAttachmentStore:()=>attachments,getDelegation:()=>undefined,
    getPersonalisation:()=>undefined, ...bound
  });
  assert.ok(primary && piDelegate);
  for (const changed of [{threadId:"different"},{provider:"other"},{baseUrl:baseUrl+"/changed"},{model:"different"}]){
    assert.throws(()=>bound.resolveOutbound({...route,...changed}),/outbound_binding/);
  }
  await assert.rejects(bound.resolveOutbound(route)({channel:"vision",request:{}}),/outbound_binding/);
  report.stopped.push("unbound-thread","unbound-provider","endpoint-changed","model-changed","unbound-channel");
  const resolveOutbound=route=>{
    assert.ok([baseUrl,baseUrl+"/rerank"].includes(route.baseUrl)||route.baseUrl==="https://vision.invalid/read-image");
    return input=>sessionFor(route).prepareOutbound(input);
  };
  const make=(overrides={})=>createPiModels({...settings,...overrides},catalog,undefined,resolveOutbound);
  const bundle=make();
  const tool=wrapDeclarationImpl({name:"read",description:"查看"+name,parameters:{type:"object",properties:{path:{type:"string"}}},
    execute:async (_id,args)=>{assert.ok(args.path===localPath);return {content:"已读取"+name+" "+phrase+" "+args.path};}},
    {reuse:()=>undefined},{threadId,turnId,signal},model,()=>attachments,undefined,resolveTool);
  const context=normalizeContext({
    systemPrompt:"请帮助整理"+name+" "+temp,
    messages:[
      {role:"user",timestamp:1,content:[{type:"text",text:"晴舟 印务 "+phrase+" "+filename},...loaded.imageAttachments.map(i=>({type:"image",data:i.dataBase64,mimeType:i.mimeType}))]},
      {role:"assistant",content:[{type:"toolCall",name:"read",id:toolId,arguments:{path:localPath}}],timestamp:2,stopReason:"toolUse",usage:{input:4,output:3,totalTokens:7,cacheRead:0,cacheWrite:0},model,provider:bundle.providerId,api:"openai-completions"},
      {role:"toolResult",toolCallId:toolId,toolName:"read",timestamp:3,content:[{type:"text",text:"错误 "+localPath+" "+threadId+" "+name}],isError:true},
      {role:"user",timestamp:4,content:"按日期梳理"},
    ],tools:[{name:tool.name,description:tool.description,parameters:tool.parameters}],
  });
  const untouched=JSON.stringify(context);
  let digest;
  const opts={onRequestSummary:r=>{digest=r;},sessionId:threadId,signal,maxRetries:1,headers:{"x-history":"hidden_local_698"},
    metadata:{user_id:threadId},onPayload:async b=>({...b,user:"hidden_local_698"})};
  const stream=await primary.streamFn(primary.catalogModels[0],context,opts);
  const final=await stream.result();
  assert.equal(final.stopReason,"stop","pi_chat_failed");
  assert.equal(post.length,2);
  assert.ok(post[0].wire===post[1].wire);
  assert.deepEqual(digest,{bytes:Buffer.byteLength(post[0].wire),sha256:createHash("sha256").update(post[0].wire).digest("hex")});
  assert.ok(untouched===JSON.stringify(context));
  assert.ok(post[0].wire.includes(phrase));
  noLeak(post);
  const input=post[0].body.messages;
  const call=input.find(m=>m.tool_calls)?.tool_calls[0];
  const result=input.find(m=>m.role==="tool");
  assert.ok(call.id===result.tool_call_id&&call.id!==toolId);
  assert.throws(()=>resolveTool({threadId,turnId:"old",model,tool:"read",args:JSON.parse(call.function.arguments)}),/outbound_binding/);
  report.stopped.push("expired-turn");
  const resolved=await tool.execute("return01",JSON.parse(call.function.arguments),signal);
  assert.ok(resolved.content[0].text.includes(localPath));
  assert.ok(images[0].original.equals(await readFile(localPath)));
  report.tests={digestEquality:true,http429Retry:true,idPair:true,originalUnchanged:true,localTool:true};
  const verifyImage=async (url,i)=>{
    const bytes=Buffer.from(url.split(",")[1],"base64");
    const raw=async pixels=>sharp(pixels).removeAlpha().raw().toBuffer();
    const actual=await raw(bytes);
    const expected=await raw(images[i].copy);
    assert.ok(expected.equals(actual));
    assert.ok(!actual.equals(await raw(images[i].original)));
  };
  const incoming=input.flatMap(m=>Array.isArray(m.content)?m.content:[]).filter(c=>c.type==="image_url");
  assert.equal(incoming.length,2);
  for(const [i,v] of incoming.entries())await verifyImage(v.image_url.url,i);
  report.tests.reopenedImages=2;
  // External model's next turn receives only a new copy of the local tool reply.
  const next=normalizeContext({messages:[{role:"user",timestamp:5,content:resolved.content[0].text+"。继续。"}]});
  const second=await primary.streamFn(primary.catalogModels[0],next,{signal,sessionId:threadId});
  assert.equal((await second.result()).stopReason,"stop");
  noLeak(post.at(-1));
  report.tests.toolReply=true;
  report.tests.realHostDelegate=true;
  const xlsx=createRequire(join(host,"runtime/package.json"))("xlsx");
  const {extractDocumentText}=await runtime("knowledge/text-extractor");
  assert.equal(xlsx.version,"0.20.3");
  const sheets=[];
  for (const [ext,hash] of [
    ["xls","68450a792a0c8eecb81065569bdf8fb90ac8bf16ba4fd688d622d611a728aea6"],
    ["xlsx","c6f3235dec69c83c74efe0440cdb4c887badbb4977e2d82d0452f1a7a23f4c8b"]
  ]){
    const file=join(import.meta.dirname,"../../docs/field-trials/formats/copies/synthetic."+ext);
    const bytes=await readFile(file);
    assert.equal(createHash("sha256").update(bytes).digest("hex"),hash);
    const book=xlsx.read(bytes,{type:"buffer"});
    const sheet=book.Sheets[book.SheetNames[0]];
    const cell=ext==="xls"?sheet.B2:sheet.A2;
    assert.equal(cell.v,17540.34);
    assert.ok(!JSON.stringify(book.Sheets).includes("CaseField_0479"));
    const native=(await extractDocumentText(file)).text;
    if (ext==="xls") assert.equal(native,"");
    else assert.ok(native.includes(String(cell.v))&&!native.includes("CaseField_0479"));
    sheets.push({ext,sheets:book.SheetNames.length,nativeExtraction:!!native,checkedAmount:true});
  }
  // Independently approved numeric field only. Do not hand the archive,
  // paths, hidden cells or the full extracted worksheet to the provider.
  const workbook=join(import.meta.dirname,"../../docs/field-trials/formats/copies/synthetic.xlsx");
  const source=(await extractDocumentText(workbook)).text;
  const amount=source.match(/(?<![0-9])17540[.]34(?![0-9])/u)?.[0];
  assert.ok(amount);
  const selection="合计 "+amount+" 元";
  const sheetSession=timed(createOutboundSession({
    matter:"synthetic-sheet",task:"sum",version:"readback",rules:"project-amount",
    recipient:baseUrl,threadId,required:[workbook,"CaseField_0479"],isCurrent:()=>current,
    constants:[...constants,selection],
  }));
  const sheetBinding=bindJuscite([{route,session:sheetSession,channels:["pi","pi-payload"]}]);
  const sheetBundle=createPiModels(settings,catalog,undefined,sheetBinding.resolveOutbound);
  const sheetQuestion=normalizeContext({messages:[{role:"user",timestamp:7,content:selection}]});
  const sentSheet=await sheetBundle.streamFn(sheetBundle.catalogModels[0],sheetQuestion,{sessionId:threadId,signal});
  assert.equal((await sentSheet.result()).stopReason,"stop");
  assert.ok(post.at(-1).wire.includes(selection)&&!post.at(-1).wire.includes("CaseField_0479"));
  assert.equal(post.at(-1).body.messages.length,1);
  sheetBinding.revoke();
  report.tests.workbooks={reader:xlsx.version,sheets,selectedAmountSent:true};
  const compacted=await summarizeItemsImpl(bundle,settings,catalog,summaryRows(name,localPath),signal);
  assert.equal(compacted.summary,"OK");
  assert.ok(post.at(-1).wire.includes(phrase));
  report.tests.summary=true;
  const pluginText=await completeTextImpl(bundle,settings,catalog,{
    messages:[{role:"system",content:"文档路径"+localPath},{role:"user",content:name+" "+phrase}],
    model,signal,responseSchema:{strict:true,name:"receipt",schema:{type:"object",properties:{
      amount:{type:"number",description:name}},required:["amount"],additionalProperties:false}},
  });
  assert.equal(pluginText.text,"OK");
  assert.equal(post.at(-1).body.response_format.type,"json_schema");
  report.tests.schema=true;
  const native=make({endpointFormat:"responses",searchMode:"provider-native"});
  const results=await native.streamFn(native.catalogModels[0],next,{sessionId:threadId,signal});
  const answer=await results.result();
  assert.equal(answer.stopReason,"stop","pi_native_search_failed");
  const nativePost=post.at(-1);
  assert.ok(nativePost.body.tools.some(t=>t.type.startsWith("web_search")));
  report.tests.nativeSearch=true;
  report.tests.cacheKey=Boolean(nativePost.body.prompt_cache_key);
  noLeak(post);
  let completed;
  const classification={
    threadId,turnId,classification:{input:name+" "+phrase,questions:[
      {kind:"choice",name:"paid",instructions:"是否付款 "+name,options:[{value:"yes",description:filename},{value:"no"}]},
    ]},emit:()=>{},createItem:item=>{completed=item;},signal,
  };
  await executeClassificationImpl(classification,settings,undefined,undefined,resolveOutbound);
  assert.ok(completed.threadId===threadId&&completed.turnId===turnId);
  assert.ok(post.at(-1).body.input.includes(phrase));
  assert.ok(post.at(-1).body.questions[0].choices.length===2);
  report.tests.classification=true;
  noLeak(post);

  const caseId="case_local_77";
  const { DshPluginHost }=await runtime("host/dsh/host");
  const dsh=new DshPluginHost({dataDir:temp,store:{},bus:{},gate:{},userInputGate:{},resolveOutbound});
  const { resolveKnowledge }=dsh.buildRowPluginContext("juscite.bridge.juscite-knowledge",["connection"],[],{}).face.connection;
  assert.throws(()=>resolveKnowledge({provider:"voicerss"}),/knowledge_copy_required/);
  const rerank=reviewedRetrieval({config:{rerank:{apiBase:baseUrl+"/rerank",apiKey:settings.apiKey,model}},
    assertOutbound:()=>{},resolveOutbound:resolveKnowledge,request:async (pathname,body)=>{
      if(pathname.endsWith("cases/access/preview"))return {principalId:"synthetic"};
      if(pathname.endsWith("cases/access/check"))return {allowed:true,caseId};
      if(pathname.endsWith("workspace/privacy/preflight"))return {ready:false,review:"unreviewed",texts:body.texts};
      if(pathname.endsWith("gate/state"))return {enabled:false};
      throw Error("unexpected_local_request");
    }});
  const ranked=[0,1].map(i=>({content:name+" 交付"+i+" "+phrase,sourceRevision:1,indexVersion:1,chunkId:"c"+i}));
  const rank=async review=>{
    const plan={queries:["付款凭据"],reasons:[]};
    await rerank({input:{caseId,review,query:name+" 付款凭据",scope:"case",topK:4},
      hits:ranked,plan,signal,headers:{},isCurrent:()=>true});
    return plan;
  };
  const preview=await rank({preview:true});
  const reviewedPayload=preview.preview.payload.rerank.body;
  noLeak(reviewedPayload);
  const confirmed=await rank({ticket:preview.preview.ticket,confirm:true});
  assert.ok(confirmed.rerankApplied);
  assert.ok(post.at(-1).wire===JSON.stringify(reviewedPayload));
  assert.ok(ranked[0].content.includes(name)&&ranked[0].chunkId==="c1");
  report.tests.rerank=true;
  const revised=await rank({preview:true});
  ranked[0].content+="追加内容";
  const count=post.length;
  assert.deepEqual((await rank({ticket:revised.preview.ticket,confirm:true})).reasons,["preview_expired"]);
  assert.equal(post.length,count);
  report.stopped.push("edited-rerank");
  await dsh.disposeAllAsync();

  // Use the real external branch but route its authorised fetch into this
  // process. The reserved .invalid address is never resolved or contacted.
  const vision=createVisionTranscriptionService({
    dataDir:temp,vision:{endpoint:"https://vision.invalid/read-image",model},
    resolveOutbound,authorizeExternal:async()=>{},renderImage:async()=>({image:images[1].original.toString("base64")}),
    fetchExternal:async (url,init,local)=>{
      assert.equal(url,"https://vision.invalid/read-image");
      assert.equal(local,false);
      return fetch(baseUrl+"/read-image",init);
    },
  });
  const page=await vision.transcribe({materialId:"document",revision:"v1",page:1,
    prompt:name+" "+filename,allowExternal:true,signal});
  assert.equal(page.text,phrase);
  await verifyImage(post.at(-1).body.messages[0].content[1].image_url.url,1);
  report.tests.vision=true;
  const imagePrompt=new HumanMessage({content:[
    {type:"text",text:name+" "+filename},
    {type:"image_url",image_url:{url:"data:image/png;base64,"+images[0].original.toString("base64")}},
  ]});
  const media=await withVideoContext({
    config:{vision:{endpoint:"https://vision.invalid/read-image",model}},visionToken:settings.apiKey,
    capabilities:new Map([["fixture","accepted"]]),visionKey:"fixture",allowExternal:true,reviewed:true,
    authorizeExternal:async()=>{},resolveOutbound,fetchExternal:async (url,init)=>{
      assert.equal(url,"https://vision.invalid/read-image");
      return fetch(baseUrl+"/read-image",init);
    },
  },()=>createSanitizedLlm().invoke([imagePrompt],{signal}));
  assert.equal(media.content,phrase);
  await verifyImage(post.at(-1).body.messages[0].content[1].image_url.url,0);
  report.tests.mediaStill=true;

  // A changed page or the textual Base64 fallback has no matching approval.
  const previousCount=post.length;
  process.env.JUSCITE_IMAGE_INPUT="0";
  const fallback=await resolveTurnAttachments({store:attachments,threadId,model,attachmentIds:ids});
  assert.ok(fallback.textFallbacks[0].dataBase64);
  const asPrompt=formatTextFallbackBlock(fallback.textFallbacks[0]);
  await assert.rejects(bundle.streamFn(bundle.catalogModels[0],normalizeContext({
    messages:[{role:"user",content:asPrompt,timestamp:6}],
  }),{sessionId:threadId,signal}), /outbound_/);
  report.stopped.push("encoded-image-in-text");
  const changed=structuredClone(context);
  const firstImage=changed.messages.flatMap(m=>Array.isArray(m.content)?m.content:[]).find(c=>c.type==="image");
  firstImage.data=Buffer.from("new-page").toString("base64");
  await assert.rejects(bundle.streamFn(bundle.catalogModels[0],changed,{sessionId:threadId,signal}),/outbound_/);
  report.stopped.push("changed-image");
  const mismatched={threadId:"other_thread",tool:"read",args:JSON.parse(call.function.arguments)};
  assert.throws(()=>chat.resolveTool(mismatched),/outbound_/);
  assert.throws(()=>chat.resolveTool({...mismatched,threadId,tool:"write"}),/outbound_/);
  const other=sessionFor({threadId,provider:"juscite-pi",api:"openai-responses",model,baseUrl});
  assert.throws(()=>other.resolveTool({...mismatched,threadId}),/outbound_/);
  assert.equal(post.length,previousCount);
  report.stopped.push("foreign-thread","unauthorised-tool","foreign-recipient");
  // A real socket close causes the actual SDK to repeat the approved request.
  fault=()=>request.closeAllConnections();
  const retry=await bundle.streamFn(bundle.catalogModels[0],next,{signal,sessionId:threadId,maxRetries:1});
  const retried=await retry.result();
  assert.equal(retried.stopReason,"stop");
  assert.equal(post.length,previousCount+2);
  assert.ok(post.at(-1).wire===post.at(-2).wire);
  report.tests.connectionRetry=true;
  noLeak(post);
  const sent=post.length;
  const stopped=await bundle.streamFn(bundle.catalogModels[0],next,{signal,sessionId:threadId,
    onPayload:b=>({...b,unsupported_metadata:localPath})});
  assert.equal((await stopped.result()).stopReason,"error");
  assert.equal(post.length,sent);
  report.stopped.push("unreviewed-late-field");
  const cancelled=new AbortController();
  cancelled.abort();
  await assert.rejects(bundle.streamFn(bundle.catalogModels[0],next,{signal:cancelled.signal}));
  assert.equal(post.length,sent);
  report.stopped.push("cancelled");
  await assert.rejects(executeClassificationImpl(classification,settings,undefined,undefined,undefined),/policy_missing/);
  assert.equal(post.length,sent);
  report.stopped.push("unbound-decision");
  noLeak(post);
  // Revoke between request and retry. The original request got a 429,
  // but the SDK must not actually send its second attempt.
  fault=res=>{
    current=false;
    res.writeHead(429,{"content-type":"application/json","retry-after-ms":"5"});
    res.end(JSON.stringify({error:{message:"throttled"}}));
  };
  const revoked=await bundle.streamFn(bundle.catalogModels[0],next,{signal,sessionId:threadId,maxRetries:1});
  assert.equal((await revoked.result()).stopReason,"error");
  assert.equal(post.length,sent+1);
  await assert.rejects(bundle.streamFn(bundle.catalogModels[0],next,{signal,sessionId:threadId}));
  assert.equal(post.length,sent+1);
  report.stopped.push("revoked-retry","revoked-next-turn");
  noLeak(post);
  bound.revoke();
  assert.throws(()=>bound.resolveOutbound(route),/outbound_binding/);
  report.stopped.push("unmounted-route");
  for(const s of active.values())s.revoke();
  if (process.env.LCA_SPEECH_RESULT) report.speech=JSON.parse(await readFile(process.env.LCA_SPEECH_RESULT,"utf8"));
  if(process.env.LCA_OCR_TRIAL) report.ocr=JSON.parse(await readFile(process.env.LCA_OCR_TRIAL,"utf8"));
  if (process.env.LCA_KS_TRIAL) report.ks=JSON.parse(await readFile(process.env.LCA_KS_TRIAL,"utf8"));
  report.received=post.map(({url,wire,status},i)=>({step:i+1,url,status,bytes:Buffer.byteLength(wire)}));
  report.calls=traces;
  report.peakMiB=Math.round(process.resourceUsage().maxRSS/1024);
  console.log(JSON.stringify(report,null,2));
} finally {
  request.closeAllConnections();
  await new Promise(r=>request.close(r));
  await rm(temp,{recursive:true,force:true});
}
