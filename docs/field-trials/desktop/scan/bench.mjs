import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const root=process.cwd(),dir=process.argv[2],out=process.argv[3],mode=process.argv[4]||'auto';
const load=(f)=>import(pathToFileURL(resolve(root,'src/'+f+'.ts')));
const {createEngine}=await load('engine'),{prepareVisualReview}=await load('review/visual'),{compileCustomRules,emptyRulesStore}=await load('rules/custom');
const marks=JSON.parse(readFileSync(dir+'/truth.json')),src=readFileSync(dir+'/input.pdf');
const digest=(x)=>createHash('sha256').update(x).digest('hex');
if(marks.sourceSha256!==digest(src))throw Error('changed source');
const engine=createEngine({mode:'alias',...(mode==='fixed'||mode==='locate'?{customRules:compileCustomRules({...emptyRulesStore(),blacklist:['临澜桥实业有限公司','沈明珂','宋亦葵','13800000462','15700000674','6200000000000745']})}:{})});
const start=performance.now(),cpu=process.cpuUsage();
const report=(name,data={})=>{const {system,user}=process.cpuUsage(cpu); console.log(JSON.stringify({name,ms:Math.round(performance.now()-start),cpu:Math.round((system+user)/1000),peak:Math.round(process.resourceUsage().maxRSS/1024),...data}))};
const session=await prepareVisualReview(src,{format:'pdf'});
mkdirSync(out,{recursive:true});
try{
 const work=session.detect(engine);
 await Promise.race([work,session.panelReady()]);report('first');
 await work; const pages=session.snapshot().pages;report('ready',{auto:pages.map(p=>p.boxes.length),states:pages.map(p=>p.assessment.state),lengths:session.transcriptPages().map(p=>p.text.length)});

 // Same independent rectangles for both revisions. This measures the
 // review-to-delivery path, not detection accuracy or human labour.
 if(process.argv.includes('--reopen')){
  const draft=session.draft();
  for(const page of draft.pages)page.boxes.reverse();
  const continued=draft.pages[1].boxes.find(b=>b.category==='custom'&&b.y>220&&b.y<300);
  continued.decision='keep';
  session.restoreDraft(draft);
  const bad=session.snapshot().pages[1];
  const correct=bad.boxes.find(b=>b.y===continued.y&&b.x===continued.x);
  if(bad.confirmed||bad.previewed||correct.id===continued.id||!bad.uncoveredIds?.includes(correct.id))
    throw Error('restored_uncovered_not_located');
  report('reopened',{priorId:continued.id,now:correct.id,uncovered:bad.uncoveredIds});
  session.decision({op:'restore',page:1,id:correct.id,revision:bad.revision});
  if(session.snapshot().pages[1].uncoveredIds.length)throw Error('restored_visibility');
 }
 const paced=mode==='paced';
 const delay=6000;
 let last=performance.now(),lag=0;
 const timer=setInterval(()=>{
  const time=performance.now();
  lag=Math.max(lag,time-last-20);
  last=time;
 },20);
 timer.unref();
 let sent=performance.now();

 for(let i=0;i<pages.length;i++){
  const page=pages[i];
  const act=cmd=>session.decision({page:i,revision:session.snapshot().pages[i].revision,...cmd});
  if(paced){
   const ids=page.boxes.map(b=>b.id);
   if(ids.length)act({op:'keep_many',ids});
   for(const mark of marks.pages[i].hide){
    const [x,y,r,b]=mark.box;
    act({op:'add',box:{x:x-4,y:y-4,width:r-x+8,height:b-y+8,shape:'rect'}});
   }
  }
  await session.original(i);
  await session.preview(i,session.snapshot().pages[i].revision);
  if(paced){
   report('view-'+(i+1),{afterConfirm:Math.round(performance.now()-sent),lag:Math.round(lag)});lag=0;
   await new Promise(resolve=>setTimeout(resolve,delay));
   report('confirm-'+(i+1),{lag:Math.round(lag)});lag=0;sent=performance.now();act({op:'confirm'});
  }
 }
 report('viewed',{injectedWaitMs:paced?delay*pages.length:0});
 if(mode==='locate')process.exitCode=0;
 else{
  try{
   if(!paced)for(const [i,p] of session.snapshot().pages.entries())session.decision({op:'confirm',page:i,revision:p.revision});
   if(mode==='fixed'){
    const index=1;
    const page=()=>session.snapshot().pages[index];
    const continuation=page().boxes.find(b=>b.y>220&&b.y<300&&b.category==='custom');
    if(!continuation)throw Error("no_continuation");
    const decision=(cmd)=>session.decision({page:index,revision:page().revision,...cmd});
    decision({op:'remove',id:continuation.id});
    await session.preview(index,page().revision);
    decision({op:'confirm'});
    let blocked=false;
    try{await session.renderApproved()}catch(e){
     blocked=e.message==='visual_perception_residual_requires_review'&&e.detail.pages.some(p=>p.page===2&&p.residuals>0);
    }
    if(!blocked)throw Error('unsafe_partial_approval');
    report('partial-rejected');
    decision({op:'undo'});
    await session.preview(index,page().revision);
    decision({op:'confirm'});
   }
   const delivered=await session.renderApproved();
   writeFileSync(out+'/copy.pdf',delivered.output);
   report('delivered',{rescan:delivered.plan.verification.reports.map(x=>[x.maskedRescanSource,x.finalVerificationMethod]),bytes:delivered.output.length,sourceIntact:digest(src)===digest(readFileSync(dir+'/input.pdf'))});
  }catch(e){ report('stopped',{reason:/^visual_[a-z_]+$/.test(e.message)?e.message:'other',pages:e.detail?.pages?.map(p=>[p.page,p.kind,p.residuals,p.money,p.dates])});process.exitCode=2}
 }
}finally{await session.dispose();await engine.dispose()}
