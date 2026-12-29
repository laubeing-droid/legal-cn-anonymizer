import { createHash, createPublicKey, verify } from 'node:crypto';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { CompatReceiptIdentity, type SignatureBlock } from '../compat/receipt-v1.ts';
import { atomicWriteFileSync } from '../storage.ts';
import { acquireMatterLock, releaseMatterLock } from '../ledger/matterlock.ts';
import { canonicalJsonBytes } from '../compat/canonical.ts';
import { verifyUtilityConservation, type VerifyReport } from '../verify/verify.ts';
import {assertVaultPath} from '../ledger/security.ts';
type ApprovalContent=string|Uint8Array;
const digest=(value:ApprovalContent)=>createHash('sha256').update(value).digest('hex');
export interface ReviewApproval {
 body:{schemaVersion:'review-approval-v1';reviewer:string;matterId:string;inputSha256:string;outputSha256:string;planSha256:string;plan?:string;editionSha256?:string;createdAt:string;verification?:VerifyReport};
 signature:SignatureBlock;
}
export function approvalPath(vaultRoot:string,matterId:string,input:ApprovalContent,output:ApprovalContent):string {
 const path=join(vaultRoot,'review','approvals',`${digest(JSON.stringify([matterId,digest(input),digest(output)]))}.json`);assertVaultPath(vaultRoot,path);return path;
}
/** Only the local review server calls this after all decisions and output checks. */
export function saveReviewApproval(vaultRoot:string,input:ApprovalContent,output:ApprovalContent,plan:unknown,matterId='',verification?:VerifyReport):void {
 const lock=acquireMatterLock(vaultRoot,'review-signing');
 try {
  const identity=CompatReceiptIdentity.ensure(join(vaultRoot,'review','signing'));
  const body:ReviewApproval['body']={schemaVersion:'review-approval-v1',reviewer:userInfo().username,matterId,inputSha256:digest(input),outputSha256:digest(output),planSha256:digest(JSON.stringify(plan)),createdAt:new Date().toISOString()};
  // The parent binds a private, immutable descriptor to the same signature
  // as the final bytes. No file name or rule literal is copied to the receipt.
  if (process.send && process.env.LCA_STUDIO_ORIGIN && process.env.LCA_STUDIO_EDITION) {
    if (!/^[0-9a-f]{64}$/.test(process.env.LCA_STUDIO_EDITION)) throw new Error('studio_edition_invalid');
    body.editionSha256 = process.env.LCA_STUDIO_EDITION;
  }
  if(verification !== undefined) body.verification=verification;
  // The receipt canonicalizer forbids floating point numbers. Preserve the
  // complete plan (including model scores) as signed JSON bytes instead.
  body.plan=JSON.stringify(plan);
  const approval={body,signature:identity.sign(body)};
  identity.verify(body,approval.signature);
  atomicWriteFileSync(approvalPath(vaultRoot,matterId,input,output),JSON.stringify(approval));
 } finally {releaseMatterLock(lock);}
}
export function verifyReviewApproval(vaultRoot:string,input:ApprovalContent,output:ApprovalContent,plan:unknown,matterId=''):ReviewApproval {
 try {
 const approval=JSON.parse(readFileSync(approvalPath(vaultRoot,matterId,input,output),'utf8')) as ReviewApproval;
 const trustPath=join(vaultRoot,'review','signing','receipt-signing-public.json');assertVaultPath(vaultRoot,trustPath);const trust=JSON.parse(readFileSync(trustPath,'utf8'));
 return verifyArchivedApproval(approval,trust,input,output,plan,matterId);
 } catch(error) {
  if(error instanceof Error&&/^review_approval_(?:mismatch|signature_invalid|plan_mismatch)$/.test(error.message)) throw error;
  throw new Error('review_approval_unavailable_or_invalid');
 }
}

/** Text admission rechecks today's utility rules; a valid old signature is historical evidence. */
export function verifyTextReviewApproval(vaultRoot:string,input:string,output:string,plan:unknown,matterId=''):ReviewApproval {
 const approval=verifyReviewApproval(vaultRoot,input,output,plan,matterId);
 if(approval.body.plan===undefined||approval.body.verification?.status!=='pass') throw new Error('review_approval_complete_plan_required');
 if(verifyUtilityConservation(input,output).utility!=='pass') throw new Error('review_approval_utility_failed');
 return approval;
}

/** Verify an archived backup against its own public material. Never install
 * this key into the local trust store or admit it as a current approval. */
export function verifyArchivedApproval(approval: ReviewApproval,trust:{public_key_b64:string;key_id:string},input:ApprovalContent,output:ApprovalContent,plan:unknown,matterId:string):ReviewApproval {
 const raw=Buffer.from(trust.public_key_b64,'base64');
 if(raw.length!==32||trust.key_id!==createHash('sha256').update(raw).digest('hex').slice(0,16)||approval.signature.algorithm!=='Ed25519'||approval.body.schemaVersion!=='review-approval-v1'||approval.body.matterId!==matterId||!approval.body.reviewer||approval.body.inputSha256!==digest(input)||approval.body.outputSha256!==digest(output)||(plan!==undefined && approval.body.planSha256!==digest(JSON.stringify(plan)))||approval.signature.key_id!==trust.key_id) throw new Error('review_approval_mismatch');
 const key=createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:raw.toString('base64url')},format:'jwk'});
 if(!verify(null,canonicalJsonBytes(approval.body),key,Buffer.from(approval.signature.signature,'base64'))) throw new Error('review_approval_signature_invalid');
 if(approval.body.plan!==undefined&&(typeof approval.body.plan!=='string'||digest(approval.body.plan)!==approval.body.planSha256)) throw new Error('review_approval_plan_mismatch');
 return approval;
}
