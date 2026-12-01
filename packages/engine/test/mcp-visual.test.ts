import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import sharp from 'sharp';
import {prepareVisualReview,startVisualReviewServer,isVisualMaskOrBlankRegion,rebuildVisualPdf} from '../src/review/visual.ts';
import {openPdf} from '../src/writeback/pdf-read.ts';
import {createMcpCore} from '../src/mcp/tools.ts';
import {saveJobRecord,findJobRecord,MCP_JOB_SCHEMA,type McpJobRecord} from '../src/mcp/jobs.ts';

const root=mkdtempSync(join(resolve(import.meta.dirname,'../../../../施工门禁'),'mcp-visual-mechanism-'));
const fixture=()=>sharp({create:{width:40,height:30,channels:3,background:'#a43010'}}).png().toBuffer();
test('MCP visual: persisted real frame decisions survive while viewed, previewed and confirmed reset',async()=>{
 const bytes=await fixture(),session=await prepareVisualReview(bytes,{format:'image'}),reopened=await prepareVisualReview(bytes,{format:'image'});
 try{
  session.decision({op:'add',page:0,revision:0,box:{x:1.25,y:2.75,width:3.1,height:4.2,shape:'rect'}});
  await session.original(0);await session.preview(0,1);session.decision({op:'confirm',page:0,revision:1});
  assert.equal(session.snapshot().pages[0]!.confirmed,true);
  const draft=session.draft(),draftPath=join(root,'actual-draft.json');writeFileSync(draftPath,JSON.stringify(draft));
  reopened.restoreDraft(JSON.parse(readFileSync(draftPath,'utf8')));
  const page=reopened.snapshot().pages[0]!;assert.equal(page.boxes.length,1);assert.equal(page.confirmed,false);assert.equal(page.previewed,false);assert.equal(page.revision,2);
  assert.throws(()=>reopened.decision({op:'confirm',page:0,revision:2}),/actual_preview_required/);
  await reopened.preview(0,2);assert.throws(()=>reopened.decision({op:'confirm',page:0,revision:2}),/actual_preview_required/);
  await reopened.original(0);reopened.decision({op:'confirm',page:0,revision:2});assert.equal(reopened.snapshot().pages[0]!.confirmed,true);
  await assert.rejects(reopened.renderApproved(),/perception_models_required/);
 }finally{await session.dispose();await reopened.dispose();}
});
test('MCP visual: draft metadata cannot import forged confirmations, other input or out of page geometry',async()=>{
 const session=await prepareVisualReview(await fixture(),{format:'image'});
 try{const draft=session.draft();assert.throws(()=>session.restoreDraft({...draft,confirmed:true}),/draft_invalid/);assert.throws(()=>session.restoreDraft({...draft,inputSha256:'0'.repeat(64)}),/draft_invalid/);const altered=structuredClone(draft);altered.pages[0]!.boxes.push({id:1,kind:'manual',decision:'mask',x:39,y:0,width:2,height:1,shape:'rect'});assert.throws(()=>session.restoreDraft(altered),/draft_invalid/);assert.equal(session.snapshot().pages[0]!.boxes.length,0);}finally{await session.dispose();}
});
test('MCP visual HTTP: actual edit writes draft, confirmation persists no observation token and unsigned apply produces no binary',async()=>{
 const sandbox=mkdtempSync(join(root,'http-')),session=await prepareVisualReview(await fixture(),{format:'image'}),draftPath=join(sandbox,'draft.json'),output=join(sandbox,'out.png'),server=await startVisualReviewServer({session,vaultRoot:join(sandbox,'vault'),matterId:'synthetic',outPath:output,onDraft:draft=>writeFileSync(draftPath,JSON.stringify(draft))}),origin=new URL(server.url).origin;
 const post=(route:string,body:unknown)=>fetch(server.url+'api/'+route,{method:'POST',headers:{origin,'x-lca-review':'1','content-type':'application/json'},body:JSON.stringify(body)});
 try{assert.equal((await post('decision',{op:'add',page:0,revision:0,box:{x:1,y:2,width:3,height:4,shape:'rect'}})).status,200);assert.equal(JSON.parse(readFileSync(draftPath,'utf8')).pages[0].boxes.length,1);await fetch(server.url+'api/page?page=0&view=original');await fetch(server.url+'api/page?page=0&revision=1');assert.equal((await post('decision',{op:'confirm',page:0,revision:1})).status,200);assert.equal(readFileSync(draftPath,'utf8').includes('confirmed'),false);assert.equal((await post('apply',{})).status,409);assert.equal(existsSync(output),false);}finally{server.close();await server.closed;}
});
test('MCP visual: disabled actual NER closes valid image rather than returning deliverable pixels; 13 names unchanged',async()=>{
 const vault=join(mkdtempSync(join(root,'disabled-')),'vault'),core=createMcpCore({vaultRoot:vault,ner:false});
 const call=async(args:Record<string,unknown>)=>JSON.parse((await core.callTool('pii_scrub_image',args)).content[0]!.text);
 try{assert.equal(core.listTools().length,13);const imageBase64=(await fixture()).toString('base64');assert.equal((await call({matterId:'synthetic',imageBase64})).error.code,'model_unavailable');assert.equal((await call({matterId:'synthetic',imageBase64,color:'#ff0000'})).error.code,'visual_mask_color_unsupported');assert.equal((await call({matterId:'synthetic',imageBase64,imageRef:'img_'+'0'.repeat(16)})).error.code,'bad_argument');assert.equal(existsSync(join(vault,'matters','synthetic','jobs')),false);assert.deepEqual(core.openReviewJobs(),[]);}finally{await core.close();}
});
test('MCP visual job file boundary: unsupported media and invalid UTF8 reject before binary/input reads',()=>{
 const vault=join(mkdtempSync(join(root,'metadata-')),'vault'),record={schemaVersion:MCP_JOB_SCHEMA,jobId:'job_synthetic',matterId:'synthetic',mediaKind:'pdf',events:[]} as unknown as McpJobRecord;
 saveJobRecord(vault,record);assert.throws(()=>findJobRecord(vault,record.jobId),/job_media_kind_unsupported/);
 const path=join(vault,'matters','synthetic','jobs','job_synthetic.json');writeFileSync(path,Buffer.concat([Buffer.from('{"schemaVersion":"mcp-job-v1","events":[],"extra":"'),Buffer.from([0xff]),Buffer.from('"}')]));assert.throws(()=>findJobRecord(vault,record.jobId),/job_record_corrupt/);
});
test('MCP job file boundary: an actual foreign JSON outside jobs cannot be selected by path traversal',()=>{
 const vault=join(mkdtempSync(join(root,'path-')),'vault');mkdirSync(join(vault,'matters','synthetic','jobs'),{recursive:true});writeFileSync(join(vault,'outside.json'),JSON.stringify({schemaVersion:MCP_JOB_SCHEMA,jobId:'foreign-synthetic',events:[]}));assert.throws(()=>findJobRecord(vault,'../../../outside'),/job_not_found/);assert.equal(existsSync(join(vault,'outside.json')),true);
});
test('Visual OCR artifact proof: any one differing background pixel or nonblack mask pixel defeats suppression',async()=>{
 const source=await sharp({create:{width:40,height:30,channels:3,background:'white'}}).png().toBuffer(),session=await prepareVisualReview(source,{format:'image'}),mask={x:3,y:4,width:5,height:6,shape:'rect' as const};
 try{session.decision({op:'add',page:0,revision:0,box:mask});const candidate=await session.preview(0,1),pixels=await sharp(candidate.image).removeAlpha().raw().toBuffer({resolveWithObject:true}),raw={data:pixels.data,width:40,height:30},region={x0:0,y0:0,x1:40,y1:30};assert.equal(isVisualMaskOrBlankRegion(raw,region,[mask]),true);assert.equal(isVisualMaskOrBlankRegion(raw,region,[]),false);
 const outside=Buffer.from(raw.data);outside[0]=254;assert.equal(isVisualMaskOrBlankRegion({...raw,data:outside},region,[mask]),false);const inside=Buffer.from(raw.data);inside[(4*40+3)*3]=1;assert.equal(isVisualMaskOrBlankRegion({...raw,data:inside},region,[mask]),false);const blank={...raw,data:Buffer.alloc(40*30*3,255)};assert.equal(isVisualMaskOrBlankRegion(blank,region,[mask]),false);
 const gray=Buffer.from(raw.data);for(let p=0;p<40*30;p++)if(gray[p*3]===255)gray.fill(232,p*3,p*3+3);assert.equal(isVisualMaskOrBlankRegion({...raw,data:gray},region,[mask]),true);gray[0]=231;assert.equal(isVisualMaskOrBlankRegion({...raw,data:gray},region,[mask]),false);
 }finally{await session.dispose();}
});
test('post-mask OCR blank-region proof requires every pixel white, with no threshold or text exception',()=>{
 const width=40,height=30,data=Buffer.alloc(width*height*3,255),raw={data,width,height},region={x0:12,y0:10,x1:27,y1:28},mask={x:0,y:0,width:4,height:4,shape:'rect' as const};
 assert.equal(isVisualMaskOrBlankRegion(raw,region,[mask]),true);
 assert.equal(isVisualMaskOrBlankRegion(raw,region,[]),false);
 for(const value of [0,1,254])for(const pixel of [[12,10],[26,27]]){
  const marked=Buffer.from(data);marked[(pixel[1]*width+pixel[0])*3]=value;
  assert.equal(isVisualMaskOrBlankRegion({...raw,data:marked},region,[mask]),false);
 }
 assert.equal(isVisualMaskOrBlankRegion({...raw,data:Buffer.alloc(data.length,232)},region,[mask]),false);
 assert.equal(isVisualMaskOrBlankRegion(raw,{x0:12,y0:10,x1:12,y1:28},[mask]),false);
 for(const invalid of [{...region,x0:-1},{...region,x1:41},{...region,x0:12.5,x1:12.5},{...region,x1:Infinity},{...region,y0:NaN}])assert.equal(isVisualMaskOrBlankRegion(raw,invalid,[mask]),false);
 const fractional={x0:12.5,y0:10.5,x1:26.5,y1:27.5};assert.equal(isVisualMaskOrBlankRegion(raw,fractional,[mask]),true);
 const fringe=Buffer.from(data);fringe[(27*width+26)*3]=254;assert.equal(isVisualMaskOrBlankRegion({...raw,data:fringe},fractional,[mask]),false);
});

test('Visual final PDF PNG verification raster preserves every actual embedded source pixel and JPEG stays default',async()=>{
 const source=await sharp({create:{width:40,height:30,channels:3,background:'#e8e8e8'}}).composite([{input:await sharp({create:{width:11,height:9,channels:3,background:'black'}}).png().toBuffer(),left:3,top:5}]).png().toBuffer(),pdf=await rebuildVisualPdf([{image:source,pdfWidth:20,pdfHeight:15}]),opened=await openPdf(pdf);
 try{const png=await opened.rasterizePage(0,[],{scale:2,jpegQuality:100,format:'png'}),actual=await sharp(png).removeAlpha().raw().toBuffer(),expected=await sharp(source).removeAlpha().raw().toBuffer();assert.equal((await sharp(png).metadata()).format,'png');assert.equal(actual.equals(expected),true);const old=await opened.rasterizePage(0,[],{scale:2,jpegQuality:100});assert.equal((await sharp(old).metadata()).format,'jpeg');}finally{await opened.destroy();}
});
