import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]),output=resolve(process.argv[3]),manifest=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'));
assert.equal(manifest.schema,'production-multiformat-corpus-v1');assert.equal(manifest.documents.length,manifest.totalDocuments);
const ids=new Set<string>(),hashes=new Set<string>(),bodies=new Set<string>(),counts:Record<string,number>={},families=new Set<string>(),sizes:Record<string,number>={};let bytes=0,regions=0,targets=0,reused=0;
for(const row of manifest.documents){
 assert.equal(ids.has(row.id),false,'unique_id');ids.add(row.id);assert.equal(hashes.has(row.sha256),false,'unique_actual_bytes');hashes.add(row.sha256);
 const data=readFileSync(join(root,row.path)),gold=JSON.parse(readFileSync(join(root,row.goldPath),'utf8'));assert.equal(data.length,row.byteLength);assert.equal(createHash('sha256').update(data).digest('hex'),row.sha256);assert.equal(gold.id,row.id);assert.equal(gold.format,row.format);
 assert.equal(bodies.has(gold.body),false,'distinct_document_body');bodies.add(gold.body);assert.ok(gold.body.length>=500,'substantive_document_body');
 for(const item of gold.protectedSurfaces){assert.ok(['person','organization','address','phone','email'].includes(item.category));if(item.location.surface==='body')assert.ok(gold.body.includes(item.surface),'body_gold_exists');targets++;}
 for(const item of [...gold.preservedMoney,...gold.preservedLegalDates,...gold.preservedOrdinary])assert.ok(gold.sourceText.includes(item.surface),'preserved_gold_exists');
 for(const region of gold.visualRegions){const page=gold.pageSizesPixels[region.pageIndex],r=region.rect;assert.ok(page&&[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.x>=0&&r.y>=0&&r.width>0&&r.height>0&&r.x+r.width<=page.width&&r.y+r.height<=page.height,'gold_region_in_actual_page');
  if(region.role==='protect')for(const keep of gold.visualRegions.filter((item:any)=>item.pageIndex===region.pageIndex&&item.role!=='protect')){const k=keep.rect;assert.equal(r.x<k.x+k.width&&k.x<r.x+r.width&&r.y<k.y+k.height&&k.y<r.y+r.height,false,'protect_keep_regions_disjoint');}regions++;}
 if(row.reusedFrom){assert.equal(row.reusedSha256,row.sha256);assert.equal(createHash('sha256').update(readFileSync(row.reusedFrom)).digest('hex'),row.sha256);reused++;}
 counts[row.format]=(counts[row.format]??0)+1;sizes[row.sizeClass]=(sizes[row.sizeClass]??0)+1;families.add(row.family);bytes+=data.length;
}
const result={status:'pass',checks:'Independent file/gold identity, unique bytes/body, declared target existence, visual bounds and protect/keep disjointness; not a universal format parser or legal/model qualification',documents:ids.size,uniqueActualBytes:hashes.size,distinctBodies:bodies.size,counts,families:[...families],sizeClasses:sizes,bytes,protectedLocations:targets,visualRegions:regions,unchangedReusedFiles:reused,source:root,recognitionQualification:false,productionRelease:false};writeFileSync(output,JSON.stringify(result,null,2),{flag:'wx'});console.log(JSON.stringify(result));
