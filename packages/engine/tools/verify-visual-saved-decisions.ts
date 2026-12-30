import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createEngine} from '../src/engine.ts';
import {prepareVisualReview} from '../src/review/visual.ts';
const root=mkdtempSync(resolve('施工门禁/visual-saved-decisions-')),source=readFileSync(resolve(process.argv[2]!)),saved=JSON.parse(readFileSync(resolve(process.argv[3]!),'utf8')),session=await prepareVisualReview(source,{format:'pdf'}),engine=createEngine({mode:'full'});
try{
 await session.detect(engine);const draft=session.draft();for(let i=0;i<draft.pages.length;i++){draft.pages[i]!.boxes=saved.pages[i].boxes;draft.pages[i]!.revision=saved.pages[i].revision;}session.restoreDraft(draft);
 for(let i=0;i<draft.pages.length;i++){const page=session.snapshot().pages[i]!;await session.original(i);await session.preview(i,page.revision);session.decision({op:'confirm',page:i,revision:page.revision});}
 const result=await session.renderApproved();writeFileSync(join(root,'mechanism-only-unsigned.pdf'),result.output);writeFileSync(join(root,'plan.json'),JSON.stringify(result.plan,null,2));const evidence={root,actualOriginalAndCandidatePixels:true,savedFrameDecisionsReplayed:true,confirmationsNotRestored:true,actualNewObservationAndConfirmationMechanism:true,actualBrowserReview:false,noApprovalSignatureCreated:true,productionQualification:false,verification:result.plan.verification};writeFileSync(join(root,'evidence.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
}finally{await session.dispose();await engine.dispose();}
