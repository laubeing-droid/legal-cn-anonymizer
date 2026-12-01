import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {buildReleaseManifest} from '../src/dist/release.ts';
import {packOfflineBundle} from '../src/dist/offline.ts';

/** Offline build only. Preserve the ten existing file pins and source/license
 * declarations, flattening storage for the existing closed-name installer. */
const repo=resolve(import.meta.dirname,'../../..'),out=resolve(process.argv[2]??'');
if(!process.argv[2]||existsSync(out))throw new Error('visual_bundle_new_output_directory_required');
const source=JSON.parse(readFileSync(join(repo,'models/manifest.json'),'utf8')),ner=JSON.parse(readFileSync(join(repo,'models/ner-cn-v3/manifest.json'),'utf8'));
const assetId='visual-perception',asset=join(out,'channel',assetId),files:Record<string,{sha256:string;bytes:number}>={};mkdirSync(asset,{recursive:true});
const pin=(name:string,data:Uint8Array)=>{if(!/^[a-z0-9][a-z0-9._-]*$/i.test(name)||files[name])throw new Error('visual_asset_name_invalid');files[name]={sha256:createHash('sha256').update(data).digest('hex'),bytes:data.length};writeFileSync(join(asset,name),data);};
for(const group of ['ocr','face','seal','signature'])for(const spec of source[group].files){const path=resolve(repo,spec.path);if(!path.startsWith(repo+'\\'))throw new Error('visual_asset_path_invalid');const bytes=readFileSync(path);if(createHash('sha256').update(bytes).digest('hex')!==spec.sha256)throw new Error('visual_source_pin_mismatch');pin(spec.repo_path,bytes);}
if(Object.keys(files).length!==10)throw new Error('visual_source_asset_count_changed');
pin('THIRD_PARTY_NOTICES.md',readFileSync(join(repo,'THIRD_PARTY_NOTICES.md')));
const manifest={manifest_version:'1.0',asset_id:assetId,modelReleaseTag:ner.modelReleaseTag,files,ocr:source.ocr,face:source.face,seal:source.seal,signature:source.signature};
writeFileSync(join(asset,'manifest.json'),JSON.stringify(manifest,null,2));
const release=await buildReleaseManifest(asset);writeFileSync(join(out,'channel/release-manifest.json'),JSON.stringify(release,null,2));
const bundle=packOfflineBundle(join(out,'channel'),join(out,'visual-perception.zip'));
console.log(JSON.stringify({assetId,modelReleaseTag:ner.modelReleaseTag,originalWeightPins:10,weightsBytes:Object.entries(files).filter(([name])=>name!=='THIRD_PARTY_NOTICES.md').reduce((sum,[,spec])=>sum+spec.bytes,0),licenseAndSource:'Existing source manifest sections and THIRD_PARTY_NOTICES.md copied without license inference',...bundle}));
