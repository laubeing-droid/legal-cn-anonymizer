import assert from 'node:assert/strict';
import{readFileSync,writeFileSync,mkdtempSync,existsSync}from'node:fs';
import{join,resolve}from'node:path';
import{spawnSync}from'node:child_process';
import{parseCfb,rootStream,writeCfb}from'../src/writeback/cfb.ts';

const original=readFileSync(process.argv[2]),cfb=parseCfb(original),stream=Buffer.from(rootStream(cfb.root,'Workbook')!);
let lastEOF=-1;for(let p=0;p<stream.length;p+=4+stream.readUInt16LE(p+2))if(stream.readUInt16LE(p)===10)lastEOF=p;
assert.ok(lastEOF>=0);const header=Buffer.alloc(4);header.writeUInt16LE(0x1b8);
const changed=Buffer.concat([stream.subarray(0,lastEOF),header,stream.subarray(lastEOF)]);
const mutated=writeCfb({...cfb.root,children:cfb.root.children!.map(node=>node.name==='Workbook'?{...node,data:changed}:node)});
const root=mkdtempSync(resolve('施工门禁/xls-cli-negative-')),input=join(root,'synthetic-private-original.xls'),output=join(root,'output.xls');writeFileSync(input,mutated);
const result=spawnSync(process.execPath,[resolve(import.meta.dirname,'../dist/cli/lca.js'),'review','--no-ner','--matter','negative','--in',input,'--out',output],{windowsHide:true,env:{...process.env,LCA_VAULT_ROOT:join(root,'vault')},encoding:'utf8',timeout:30000});
assert.equal(result.status,1);assert.equal(result.stdout,'');assert.equal(existsSync(output),false);
assert.equal(result.stderr.trim(),'runtime failure: xls97_hyperlink_review_required');assert.equal(readFileSync(input).equals(Buffer.from(mutated)),true);
console.log(JSON.stringify({actualCompiledCli:true,actualOfficeSourceMutated:true,namedCode:'xls97_hyperlink_review_required',exit:result.status,stdoutEmpty:true,outputAbsent:true,sourceUnchanged:true,rawPathNotReflected:true,neuralInference:false,productionRelease:false}));
