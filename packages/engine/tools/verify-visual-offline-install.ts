import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {installOfflineBundle} from '../src/dist/offline.ts';
import {latestInstalledTag,releaseDir,verifyInstalledRelease} from '../src/dist/vault.ts';
import {resolveOcrModels} from '../src/ocr/models.ts';
import {resolveFaceModels} from '../src/face/models.ts';
import {resolveSealModel} from '../src/seal/models.ts';
import {resolveSignatureModel} from '../src/signature/models.ts';
import {prepareVisualReview} from '../src/review/visual.ts';
import {createEngine} from '../src/engine.ts';

const root=mkdtempSync(resolve('施工门禁/visual-offline-install-')),vault=join(root,'vault'),bundle=resolve(process.argv[2]!);
const result=await installOfflineBundle(bundle,vault);assert.equal(result.length,1);assert.equal(result[0]!.assetId,'visual-perception');
const tag=latestInstalledTag(vault,'visual-perception');assert.ok(tag);await verifyInstalledRelease(vault,'visual-perception',tag);const modelsDir=releaseDir(vault,'visual-perception',tag),manifest=JSON.parse(readFileSync(join(modelsDir,'manifest.json'),'utf8'));
let files=0,bytes=0;for(const kind of ['ocr','face','seal','signature'])for(const pin of manifest[kind].files){const path=join(modelsDir,pin.repo_path),data=readFileSync(path);assert.equal(createHash('sha256').update(data).digest('hex'),pin.sha256);bytes+=data.length;files++;}
assert.equal(files,10);assert.equal(bytes,63522902);assert.equal(existsSync(join(modelsDir,'THIRD_PARTY_NOTICES.md')),true);
const sources=await Promise.all([resolveOcrModels({modelsDir}),resolveFaceModels({modelsDir}),resolveSealModel({modelsDir}),resolveSignatureModel({modelsDir})]);for(const source of sources){assert.equal(source.dir,modelsDir);for(const file of Object.values(source.files))assert.equal(file.startsWith(modelsDir+'\\'),true);}
// A real installed-file corruption must block before native inference and
// must never be hidden by the available development master copy.
const path=join(modelsDir,manifest.ocr.files[0].repo_path),old=readFileSync(path),changed=Buffer.from(old);changed[0]^=1;writeFileSync(path,changed);
const session=await prepareVisualReview(await sharp({create:{width:40,height:30,channels:3,background:'white'}}).png().toBuffer(),{format:'image'}),engine=createEngine({ner:false});
try{await assert.rejects(session.detect(engine,{vaultRoot:vault}),/visual_perception_install_invalid/);assert.equal(session.snapshot().perceptionReady,false);}finally{writeFileSync(path,old);await session.dispose();await engine.dispose();}
await verifyInstalledRelease(vault,'visual-perception',tag);
const evidence={actualOfflineInstall:true,installedAsset:'visual-perception',tag,weightPins:files,weightBytes:bytes,allFourRealResolversUseInstalledFiles:true,licenseAndProvenancePreserved:true,actualCorruptedInstallRejectedBeforeInference:true,availableMasterDidNotHideCorruption:true,originalInstalledBytesRestoredAndVerified:true,inferenceNotRun:true,productionQualification:false,vault};writeFileSync(join(root,'evidence.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
