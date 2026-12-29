import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,existsSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createEngine} from '../src/engine.ts';
import {CodeLedger} from '../src/ledger/ledger.ts';
import {ReviewArchive} from '../src/review/archive.ts';
import {ReviewSession} from '../src/review/session.ts';
import {startReviewServer} from '../src/review/server.ts';

export async function verifyReviewErrorBoundary(diagnostic=false){
 mkdirSync(resolve('施工门禁'),{recursive:true});
 const root=mkdtempSync(resolve('施工门禁/review-error-boundary-')),ledger=new CodeLedger('synthetic-errors'),engine=createEngine({ner:false,ledger,mode:'full'}),text='合成电话13812345678。';
 let server:Awaited<ReturnType<typeof startReviewServer>>|undefined;
 try{
  const session=new ReviewSession({text,detection:await engine.detectText(text),mode:'full',ledger,archive:ReviewArchive.loadOrCreate(null,'synthetic-errors')}),output=join(root,'output.txt');
  server=await startReviewServer({session,engine,vaultRoot:join(root,'vault'),outPath:output});
  const privateMarker='SyntheticPrivateCaseValue',cases=[
   {name:'unknown-operation',body:JSON.stringify({op:privateMarker}),expected:'review_unknown_op'},
   {name:'unknown-action',body:JSON.stringify({op:'annotate',index:0,action:privateMarker}),expected:'review_bad_action'},
   {name:'unknown-type',body:JSON.stringify({op:'patch_add',start:0,end:2,type:privateMarker,action:'fullMask'}),expected:'review_unknown_type'},
   {name:'malformed-json',body:JSON.stringify({op:privateMarker})+' private-tail',expected:'review_request_failed'}
  ],rows=[];
  for(const item of cases){const response=await fetch(server.url+'/api/decision',{method:'POST',headers:{origin:server.url,'x-lca-review':'1','content-type':'application/json'},body:item.body}),body=await response.text();
   const value=JSON.parse(body);rows.push({name:item.name,status:response.status,reflected:body.includes(privateMarker),stableExpectedCode:value.error===item.expected});}
  const result={root,actualLocalHttp:true,actualEngine:true,nerDisabledForBoundaryOnly:true,cases:rows,outputAbsent:!existsSync(output),productionQualification:false};writeFileSync(join(root,'evidence.json'),JSON.stringify(result,null,2));
  if(!diagnostic){assert.equal(result.outputAbsent,true);for(const row of rows){assert.equal(row.status,422);assert.equal(row.reflected,false,row.name);assert.equal(row.stableExpectedCode,true,row.name);}}
  return result;
 }finally{if(server){server.close();await server.closed;}await engine.dispose();}
}
if(process.argv[1]?.endsWith('verify-review-error-boundary.ts'))console.log(JSON.stringify(await verifyReviewErrorBoundary(process.argv.includes('--diagnostic'))));
