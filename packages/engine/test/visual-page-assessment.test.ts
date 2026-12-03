// Ticket 34 acceptance: scan pages with ink but zero OCR lines must be blocked
// as 未解, full-page/oversized boxes as 异常, ≥50% auto-box coverage as 过遮,
// pure white pages must pass (blank), and verification.status must be derived
// from the actual gate results instead of a hardcoded 'pass'. All fixtures are
// synthetic: seeded speckle pages and plain rectangles — no real document
// material, no real surfaces. Thresholds were calibrated on these fixtures and
// are recorded in models/manifest.json (visual_page_assessment).
// Run: node --test test/visual-page-assessment.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join,resolve} from 'node:path';
import sharp from 'sharp';
import {assessPage,measureInkRatio,DEFAULT_VISUAL_PAGE_THRESHOLDS,prepareVisualReview,renderVisualPage} from '../src/review/visual.ts';
import {VISUAL_PANEL_HTML} from '../src/review/visual-panel.ts';
import {createEngine} from '../src/engine.ts';

const root=mkdtempSync(join(resolve(import.meta.dirname,'../../../../施工门禁'),'visual-page-'));
const box=(x:number,y:number,width:number,height:number)=>({x,y,width,height});
const page=(overrides:Partial<Parameters<typeof assessPage>[0]>={})=>({width:1000,height:1000,inkRatio:0.02,ocrLineCount:3,lineBoxes:[box(100,100,300,30)],autoBoxes:[box(100,100,300,30)],...overrides});

test('ticket 34: pure white page is blank and never blocked (34-2)',()=>{
 const white=assessPage(page({inkRatio:0,ocrLineCount:0,lineBoxes:[],autoBoxes:[]}));
 assert.equal(white.state,'blank');
 // Even with hallucinated geometry a pure white page stays blank by ruling order.
 assert.equal(assessPage(page({inkRatio:0,ocrLineCount:0,autoBoxes:[box(0,0,1000,1000)]})).state,'blank');
 assert.equal(['unsolved','abnormal','overmask'].includes(white.state),false);
});

test('ticket 34: ink with zero OCR lines is unsolved and blocking (34-1 verdict)',()=>{
 const calibrated=assessPage(page({inkRatio:0.0277,ocrLineCount:0,lineBoxes:[],autoBoxes:[]}));
 assert.equal(calibrated.state,'unsolved');
 assert.equal(assessPage(page({inkRatio:0.01,ocrLineCount:0,lineBoxes:[],autoBoxes:[]})).state,'unsolved');
 // Below the 1% ink floor the page does not qualify as unsolved (ruling wording).
 assert.equal(assessPage(page({inkRatio:0.005,ocrLineCount:0,lineBoxes:[],autoBoxes:[]})).state,'clean');
});

test('ticket 34: full-page line box or oversized box/oversized seal geometry is abnormal, not auto-blackened (34-3)',()=>{
 assert.equal(assessPage(page({autoBoxes:[box(0,0,1000,1000)],lineBoxes:[box(0,0,1000,1000)]})).state,'abnormal');
 assert.equal(assessPage(page({autoBoxes:[box(0,0,520,520)]})).state,'abnormal'); // 27% area > 25%
 assert.equal(assessPage(page({lineBoxes:[box(0,0,300,160)],autoBoxes:[box(100,400,10,10)]})).state,'abnormal'); // line height 16% > 15%
 // Exact threshold values are not "over" (票面：超过).
 assert.equal(assessPage(page({autoBoxes:[box(0,0,500,500)]})).state,'clean'); // exactly 25%
 assert.equal(assessPage(page({lineBoxes:[box(0,0,300,150)]})).state,'clean'); // exactly 15%
});

test('ticket 34: full-page ID copy geometry is overmask via union, not double counted (34-4 verdict)',()=>{
 // Each box ≤25% so the abnormal clause cannot fire; union exactly 50% ≥ 50%.
 assert.equal(assessPage(page({autoBoxes:[box(0,0,250,1000),box(750,0,250,1000)]})).state,'overmask');
 // Two identical overlapping 25% boxes: union stays 25% — a plain area sum would say 50%.
 assert.equal(assessPage(page({autoBoxes:[box(0,0,250,1000),box(0,0,250,1000)]})).state,'clean');
 // Just below the union floor on the 256-cell grid: 64+63=127 cells = 49.6%.
 assert.equal(assessPage(page({autoBoxes:[box(0,0,250,1000),box(754,0,246,1000)]})).state,'clean');
 // A single ≥50% box is abnormal by the ruling order (abnormal precedes overmask).
 assert.equal(assessPage(page({autoBoxes:[box(0,0,502,1000)]})).state,'abnormal');
});

test('ticket 34: ruling order blank → unsolved → abnormal → overmask, else clean',()=>{
 // Unsolved wins over abnormal and overmask geometry when OCR has zero lines.
 assert.equal(assessPage(page({inkRatio:0.02,ocrLineCount:0,lineBoxes:[],autoBoxes:[box(0,0,1000,1000)]})).state,'unsolved');
 assert.equal(assessPage(page({inkRatio:0,ocrLineCount:0,autoBoxes:[box(0,0,1000,1000)]})).state,'blank');
 assert.equal(assessPage(page()).state,'clean');
});

test('ticket 34: thresholds are parameters and inputs are validated',async()=>{
 const strict={...DEFAULT_VISUAL_PAGE_THRESHOLDS,maskedUnionRatioMax:0.7};
 assert.equal(assessPage(page({autoBoxes:[box(0,0,250,1000),box(750,0,250,1000)]}),strict).state,'clean');
 assert.equal(assessPage(page({autoBoxes:[box(0,0,250,1000),box(750,0,250,1000)]})).state,'overmask');
 const loose={...DEFAULT_VISUAL_PAGE_THRESHOLDS,unsolvedInkRatioMin:0.004};
 assert.equal(assessPage(page({inkRatio:0.005,ocrLineCount:0,lineBoxes:[],autoBoxes:[]}),loose).state,'unsolved');
 assert.throws(()=>assessPage(page({width:0})),/visual_page_assessment_input_invalid/);
 assert.throws(()=>assessPage(page({inkRatio:1.5})),/visual_page_assessment_input_invalid/);
 assert.throws(()=>assessPage(page({ocrLineCount:1.5})),/visual_page_assessment_input_invalid/);
 assert.throws(()=>assessPage(page({autoBoxes:[box(0,0,NaN,10)]})),/visual_page_assessment_input_invalid/);
 assert.throws(()=>assessPage(page(),{...DEFAULT_VISUAL_PAGE_THRESHOLDS,boxAreaRatioMax:2}),/visual_page_assessment_input_invalid/);
 await assert.rejects(measureInkRatio(Buffer.alloc(0),{sampleMaxSide:0}),/visual_ink_measure_invalid/);
});

test('ticket 34: ink ratio measured on calibrated synthetic pages',async()=>{
 const W=400,H=300,white=await sharp({create:{width:W,height:H,channels:3,background:'#ffffff'}}).png().toBuffer();
 assert.equal(await measureInkRatio(white),0);
 const solid=await sharp({create:{width:W,height:H,channels:3,background:'#000000'}}).png().toBuffer();
 assert.equal(await measureInkRatio(solid),1);
 // Seeded 2% speckle — the ticket-34 calibration fixture (manifest visual_page_assessment).
 let seed=20260304;const data=Buffer.alloc(W*H*3,255);const random=()=>((seed=(seed*1103515245+12345)>>>0)/4294967296);
 for(let pixel=0;pixel<W*H;pixel++)if(random()<0.02)data.fill(0,pixel*3,pixel*3+3);
 const speckle=await sharp(data,{raw:{width:W,height:H,channels:3}}).png().toBuffer();
 const ratio=await measureInkRatio(speckle);
 assert.ok(ratio>0.02&&ratio<0.04,'speckle ink ratio '+ratio);
 await assert.rejects(measureInkRatio(white,{grayLevelMax:0}),/visual_ink_measure_invalid/);
 assert.equal(await measureInkRatio(white,{sampleMaxSide:64}),0);
});

test('ticket 34: speckle page with ink but zero OCR lines is blocked until full-page black; status derived (34-1)',{timeout:300000},async()=>{
 const W=400,H=300;let seed=20260304;const data=Buffer.alloc(W*H*3,255);const random=()=>((seed=(seed*1103515245+12345)>>>0)/4294967296);
 for(let pixel=0;pixel<W*H;pixel++)if(random()<0.02)data.fill(0,pixel*3,pixel*3+3);
 const input=await sharp(data,{raw:{width:W,height:H,channels:3}}).png().toBuffer();
 const session=await prepareVisualReview(input,{format:'image'}),engine=createEngine({mode:'full'});
 try{
  await session.detect(engine);
  const state=session.snapshot().pages[0]!;
  assert.equal(state.assessment!.state,'unsolved');
  assert.ok(state.assessment!.inkRatio>0.01,'ink ratio '+state.assessment!.inkRatio);
  assert.equal(state.assessment!.ocrLineCount,0);
  await session.original(0);await session.preview(0,state.revision);
  assert.throws(()=>session.decision({op:'confirm',page:0,revision:state.revision}),/visual_unresolved_page_requires_disposition/);
  assert.equal(session.snapshot().pages[0]!.confirmed,false);
  // Ruled remedy: full-page black (整页涂黑) or manual boxes, then confirm.
  session.decision({op:'add',page:0,revision:state.revision,box:{x:0,y:0,width:W,height:H,shape:'rect'}});
  const after=session.snapshot().pages[0]!;
  assert.deepEqual(after.dispositions,[{kind:'blacken',revision:after.revision}]);
  await session.preview(0,after.revision);
  session.decision({op:'confirm',page:0,revision:after.revision});
  const approved=await session.renderApproved();
  const verification=approved.plan.verification;
  assert.equal(verification.status,'pass');
  assert.equal(verification.gates.length,1);
  assert.equal(verification.gates[0]!.assessment.state,'unsolved');
  assert.equal(verification.gates[0]!.dispositionRequired,true);
  assert.equal(verification.gates[0]!.dispositioned,true);
  assert.equal(verification.gates[0]!.residuals,0);
  assert.equal(verification.gates[0]!.utility,'pass');
 }finally{await session.dispose();await engine.dispose();}
});

test('ticket 34: pure white page passes without any disposition and keeps a derived pass (34-2)',{timeout:300000},async()=>{
 const input=await sharp({create:{width:400,height:300,channels:3,background:'#ffffff'}}).png().toBuffer();
 const session=await prepareVisualReview(input,{format:'image'}),engine=createEngine({mode:'full'});
 try{
  await session.detect(engine);
  const state=session.snapshot().pages[0]!;
  assert.equal(state.assessment!.state,'blank');
  assert.equal(state.assessment!.inkRatio,0);
  assert.equal(state.assessment!.ocrLineCount,0);
  await session.original(0);await session.preview(0,state.revision);
  session.decision({op:'confirm',page:0,revision:state.revision});
  const approved=await session.renderApproved();
  assert.equal(approved.plan.verification.status,'pass');
  assert.equal(approved.plan.verification.gates[0]!.assessment.state,'blank');
  assert.equal(approved.plan.verification.gates[0]!.dispositionRequired,false);
 }finally{await session.dispose();await engine.dispose();}
});

test('ticket 34: panel states the blocking remedy and the named error verbatim',()=>{
 assert.ok(VISUAL_PANEL_HTML.includes('整页涂黑'));
 assert.ok(VISUAL_PANEL_HTML.includes('visual_unresolved_page_requires_disposition'));
 assert.ok(VISUAL_PANEL_HTML.includes('visual_delivery_gate_failed'));
});

test('ticket 34: pixel masking of a full-page black keeps outside pixels intact (render path unchanged)',async()=>{
 const input=await sharp({create:{width:40,height:30,channels:3,background:'#123456'}}).png().toBuffer(),out=await renderVisualPage(input,[{x:0,y:0,width:40,height:30,shape:'rect'}]);
 assert.equal(out.report.maskedPixels,1200);
 assert.equal(out.report.outsideChanged,0);
});
