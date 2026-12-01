import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync,readFileSync,writeFileSync,openSync,closeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {verifyReviewApproval} from '../src/review/approval.ts';

/** This fixture never sends a review decision. The root agent must operate the
 * in-app browser, observe the saved result, and then write the witness flag. */
export async function waitForInAppReview(root:string,stage:string,url:string){
 const witness=join(root,`${stage}.browser-observed.flag`),session={stage,url,witness,root,reviewDecisionsPostedByTool:false};
 writeFileSync(resolve(import.meta.dirname,'../../../../施工门禁/prod-dualform-ui-session.json'),JSON.stringify(session,null,2));
 console.log(JSON.stringify({phase:'awaiting_actual_in_app_browser',...session}));
 const deadline=Date.now()+720000;while(!existsSync(witness)){if(Date.now()>deadline)throw Error('dualform_browser_witness_timeout');await new Promise(resolve=>setTimeout(resolve,300));}
}

export async function runInstalledCliReview(options:{root:string;entry:string;input:string;output:string;vault:string;modelDir:string}){
 const slot=process.env.LCA_DUALFORM_SLOT_FILE;if(slot&&!existsSync(slot)){console.log(JSON.stringify({phase:'awaiting_reserved_inference_slot',slot}));while(!existsSync(slot))await new Promise(resolve=>setTimeout(resolve,300));}
 const {root,entry,input,output,vault,modelDir}=options,log=join(root,'installed-cli-review.log'),fd=openSync(log,'wx');
 const child=spawn(process.execPath,[entry,'review','--matter','dualform-cli','--in',input,'--out',output,'--mode','alias','--model-dir',modelDir],{env:{...process.env,LCA_VAULT_ROOT:vault},windowsHide:true,stdio:['ignore',fd,fd]});closeSync(fd);
 const exited=new Promise<number|null>(resolve=>child.once('exit',(code,signal)=>{writeFileSync(join(root,'installed-cli-review-exit.json'),JSON.stringify({pid:child.pid,code,signal}));resolve(code);}));
 try{let url='';const deadline=Date.now()+120000;while(!url){const match=/review panel: (http:\/\/127\.0\.0\.1:\d+)/.exec(readFileSync(log,'utf8'));if(match)url=match[1];else{if(child.exitCode!==null)throw Error('installed_cli_exited_before_review');if(Date.now()>deadline)throw Error('installed_cli_review_start_timeout');await new Promise(resolve=>setTimeout(resolve,300));}}
  assert.ok(!existsSync(output));await waitForInAppReview(root,'installed-cli',url);
  const original=readFileSync(input),bytes=readFileSync(output),approval=verifyReviewApproval(vault,original,bytes,undefined,'dualform-cli'),plan=JSON.parse(approval.body.plan!);
  assert.ok(plan.ner.available&&plan.nerMeta.modelSha256,'installed review must actually invoke the pinned primary model');assert.equal(approval.body.verification?.status,'pass');
  const response=await fetch(url+'/api/shutdown',{method:'POST',headers:{'x-lca-review':'1'},body:'{}'});assert.equal(response.status,200);await response.arrayBuffer();
  const closeDeadline=Date.now()+60000;while(child.exitCode===null){if(Date.now()>closeDeadline)throw Error('installed_cli_close_timeout');await new Promise(resolve=>setTimeout(resolve,200));}assert.equal(await exited,0);
  return{actualInstalledCli:true,actualInAppBrowser:true,actualPrimaryNer:true,wholeBinaryAndPlanSigned:true,actualProcessExit:0};
 }finally{if(child.exitCode===null)child.kill();}
}
