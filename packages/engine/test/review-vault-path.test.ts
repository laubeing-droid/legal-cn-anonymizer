import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readdirSync,readFileSync,symlinkSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {CodeLedger} from '../src/ledger/ledger.ts';
import {ReviewArchive} from '../src/review/archive.ts';
import {CompatReceiptIdentity} from '../src/compat/receipt-v1.ts';
import {saveReviewApproval,verifyReviewApproval} from '../src/review/approval.ts';

test('actual private review filesystem: late junctions and signing/approval leaf links refuse; legitimate synthetic signatures remain usable',()=>{
 mkdirSync(resolve('施工门禁'),{recursive:true});
 const root=mkdtempSync(resolve('施工门禁/review-vault-path-')),outside=join(root,'outside');mkdirSync(outside);
 const ledgerPath=join(root,'ledger','table.json'),ledger=new CodeLedger('synthetic-path');ledger.save(ledgerPath);const original=readFileSync(ledgerPath);renameSync(join(root,'ledger'),join(root,'ledger-original'));symlinkSync(outside,join(root,'ledger'),'junction');
 assert.throws(()=>ledger.save(ledgerPath),/vault_reparsepoint_not_supported/);assert.deepEqual(readdirSync(outside),[]);assert.deepEqual(readFileSync(join(root,'ledger-original','table.json')),original);
 const archivePath=join(root,'archive','events.json'),archive=ReviewArchive.loadOrCreate(archivePath,'synthetic-path');archive.save();renameSync(join(root,'archive'),join(root,'archive-original'));symlinkSync(outside,join(root,'archive'),'junction');assert.throws(()=>archive.save(),/vault_reparsepoint_not_supported/);assert.throws(()=>ReviewArchive.loadOrCreate(archivePath,'synthetic-path'),/vault_reparsepoint_not_supported/);
 const keyDir=join(root,'keys');mkdirSync(keyDir);const foreign=join(outside,'private.pem');writeFileSync(foreign,'synthetic never a key');symlinkSync(foreign,join(keyDir,'receipt-signing-private.pem'),'file');assert.throws(()=>CompatReceiptIdentity.ensure(keyDir),/vault_reparsepoint_not_supported/);
 const vault=join(root,'vault'),input='Synthetic source',output='Synthetic reviewed',plan={syntheticTestSignature:true};saveReviewApproval(vault,input,output,plan,'synthetic-review');verifyReviewApproval(vault,input,output,plan,'synthetic-review');
 const approvals=join(vault,'review','approvals'),path=join(approvals,readdirSync(approvals)[0]),bytes=readFileSync(path);renameSync(path,path+'.original');const target=join(outside,'approval.json');writeFileSync(target,bytes);symlinkSync(target,path,'file');assert.throws(()=>verifyReviewApproval(vault,input,output,plan,'synthetic-review'),/review_approval_unavailable_or_invalid/);assert.deepEqual(readFileSync(target),bytes);
 const second=join(root,'second-vault');saveReviewApproval(second,input,output,plan,'synthetic-review');const trust=join(second,'review','signing','receipt-signing-public.json'),trustBytes=readFileSync(trust);renameSync(trust,trust+'.original');const foreignTrust=join(outside,'public.json');writeFileSync(foreignTrust,trustBytes);symlinkSync(foreignTrust,trust,'file');assert.throws(()=>verifyReviewApproval(second,input,output,plan,'synthetic-review'),/review_approval_unavailable_or_invalid/);assert.deepEqual(readFileSync(foreignTrust),trustBytes);
 assert.deepEqual(readFileSync(foreign),Buffer.from('synthetic never a key'));
});
