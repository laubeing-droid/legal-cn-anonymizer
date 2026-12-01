import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {verifyReviewApproval} from '../src/review/approval.ts';
import {findJobRecord} from '../src/mcp/jobs.ts';

const state=JSON.parse(readFileSync(resolve(process.argv[2]!),'utf8')),record=findJobRecord(state.vault,state.jobId).record,source=readFileSync(state.sourcePath),received=readFileSync(join(state.root,'received.png')),approval=verifyReviewApproval(state.vault,source,received,undefined,record.matterId),plan=JSON.parse(approval.body.plan!);
const original=await sharp(source).rotate().flatten({background:'#ffffff'}).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true}),output=await sharp(received).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});assert.deepEqual(output.info,original.info);assert.equal(plan.pages.length,1);
const covered=new Uint8Array(original.info.width*original.info.height);for(const box of plan.pages[0].boxes.filter((box:any)=>box.decision==='mask'))for(let y=Math.floor(box.y);y<Math.ceil(box.y+box.height);y++)covered.fill(1,y*original.info.width+Math.floor(box.x),y*original.info.width+Math.ceil(box.x+box.width));
let maskedPixels=0,outsidePixels=0;for(let pixel=0;pixel<covered.length;pixel++){const offset=pixel*3;if(covered[pixel]){maskedPixels++;assert.equal(output.data[offset]|output.data[offset+1]|output.data[offset+2],0);}else{outsidePixels++;assert.equal(output.data.subarray(offset,offset+3).equals(original.data.subarray(offset,offset+3)),true);}}
assert.ok(maskedPixels>0&&outsidePixels>0);const metadata=await sharp(received).metadata();assert.equal(metadata.exif,undefined);assert.equal(metadata.xmp,undefined);assert.equal(metadata.icc,undefined);assert.equal(plan.pages[0].boxes.some((box:any)=>box.kind==='manual'),true);assert.equal(plan.verification.reports[0].rescan.utility.status,'pass');assert.equal(plan.verification.reports[0].rescan.residuals,0);
const evidence={actualReceivedBinary:true,independentNormalizedPixels:true,maskedPixels,outsidePixels,uncoveredMaskPixels:0,outsideChanged:0,metadataRemoved:true,manualBoxSigned:true,wholeOriginalOutputPlanSignature:true,actualPerceptionReport:plan.verification,outputSha256:createHash('sha256').update(received).digest('hex'),productionQualification:false};writeFileSync(join(state.root,'independent-pixels.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
