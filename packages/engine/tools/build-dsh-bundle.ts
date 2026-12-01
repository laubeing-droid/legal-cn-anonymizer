import ts from 'typescript';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';

const engine=resolve(import.meta.dirname,'..'),bundle=resolve(engine,'../../dsh-bundle');
const outputs=new Map<string,string>();
for(const client of [false,true]){
 const directory=client?join(bundle,'client'):bundle,source=join(directory,client?'client.ts':'index.ts');
 const options:ts.CompilerOptions={target:ts.ScriptTarget.ES2022,module:client?ts.ModuleKind.None:ts.ModuleKind.NodeNext,moduleResolution:client?ts.ModuleResolutionKind.Classic:ts.ModuleResolutionKind.NodeNext,rootDir:directory,outDir:directory,strict:true,noEmitOnError:true,skipLibCheck:true,newLine:ts.NewLineKind.LineFeed,lib:['lib.es2022.d.ts','lib.dom.d.ts'],types:client?[]:['node'],typeRoots:[join(engine,'node_modules/@types')]};
 const program=ts.createProgram([source,...client?[]:[join(engine,'src/types/dsh-tools.d.ts')]],options),diagnostics=ts.getPreEmitDiagnostics(program);
 if(diagnostics.length)throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics,{getCanonicalFileName:name=>name,getCurrentDirectory:()=>bundle,getNewLine:()=> '\n'}));
 const emitted=program.emit(undefined,(path,text)=>outputs.set(path,text));if(emitted.emitSkipped)throw new Error('dsh_bundle_emit_failed');
}
for(const[path,text]of outputs){if(!existsSync(path)||readFileSync(path,'utf8')!==text)writeFileSync(path,text);console.log(JSON.stringify({file:path.slice(bundle.length+1).replaceAll('\\','/'),sha256:createHash('sha256').update(text).digest('hex')}));}
