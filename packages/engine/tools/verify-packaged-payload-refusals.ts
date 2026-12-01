import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,readdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

/** Read-only synthetic package payloads; no embedded content is executed. */
export function verifyPackagedPayloadRefusals(portablePath:string,corpusPath:string,evidencePath:string){
 const portable=resolve(portablePath),corpus=resolve(corpusPath),root=resolve(evidencePath),manifest=JSON.parse(readFileSync(join(corpus,'manifest.json'),'utf8'));
 mkdirSync(root,{recursive:true});assert.equal(readdirSync(root).length,0,'exclusive_evidence_directory_required');assert.equal(manifest.attacks.length,4);
 const rows=[];
 for(const [index,item] of manifest.attacks.entries()){
  const input=join(corpus,item.path),before=readFileSync(input),output=join(root,`refused-${index}.${item.format}`);assert.equal(createHash('sha256').update(before).digest('hex'),item.sha256);
  const child=spawnSync(join(portable,'node.exe'),[join(portable,'app/dist/cli/lca.js'),'review','--matter',`payload-${index}`,'--in',input,'--out',output,'--mode','full'],{env:{...process.env,PATH:join(process.env.SystemRoot!,'System32'),NODE_PATH:'',NODE_OPTIONS:'',LCA_VAULT_ROOT:join(root,'vault'),LCA_RELEASE_CHANNEL:join(portable,'models')},encoding:'utf8',windowsHide:true,timeout:45000,maxBuffer:65536});
  const row={id:item.id,exit:child.status,signal:child.signal,spawnError:child.error?.name??null,namedRefusal:child.stderr.includes(item.expectedError),stdoutBytes:Buffer.byteLength(child.stdout),outputAbsent:!existsSync(output),sourceUnchanged:readFileSync(input).equals(before),inputPathNotReflected:!child.stderr.includes(input)};rows.push(row);writeFileSync(join(root,'evidence.json'),JSON.stringify({status:'running',positiveDenominator:false,rows},null,2));
  assert.equal(row.exit,1);assert.equal(row.signal,null);assert.equal(row.spawnError,null);assert.equal(row.namedRefusal,true);assert.equal(row.stdoutBytes,0);assert.equal(row.outputAbsent,true);assert.equal(row.sourceUnchanged,true);assert.equal(row.inputPathNotReflected,true);
 }
 const result={status:'pass',actualPackagedCli:true,windowsHide:true,positiveDenominator:false,normalInferenceExercised:false,cases:rows.length,rows,root,productionRelease:false};writeFileSync(join(root,'evidence.json'),JSON.stringify(result,null,2));return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)console.log(JSON.stringify(verifyPackagedPayloadRefusals(process.argv[2],process.argv[3],process.argv[4])));
