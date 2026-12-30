import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,symlinkSync,lstatSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {CompatReceiptIdentity} from '../src/compat/receipt-v1.ts';

export function verifySigningTemporaryWrite(diagnostic=false){
 mkdirSync(resolve('施工门禁'),{recursive:true});
 const root=mkdtempSync(resolve('施工门禁/signing-temporary-')),dir=join(root,'synthetic-signing'),target=join(root,'synthetic-existing.txt');mkdirSync(dir);
 const original=Buffer.from('synthetic existing file must remain unchanged');writeFileSync(target,original);const privatePath=join(dir,'receipt-signing-private.pem');symlinkSync(target,privatePath+'.tmp','file');
 const identity=CompatReceiptIdentity.ensure(dir),body={syntheticTestSignature:true},signature=identity.sign(body);identity.verify(body,signature);
 const result={root,syntheticOnly:true,naturalPersonReview:false,existingTargetUnchanged:readFileSync(target).equals(original),publishedPrivateFileIsRegular:!lstatSync(privatePath).isSymbolicLink(),syntheticSignatureVerified:true};writeFileSync(join(root,'evidence.json'),JSON.stringify(result,null,2));
 if(!diagnostic){assert.equal(result.existingTargetUnchanged,true);assert.equal(result.publishedPrivateFileIsRegular,true);}
 return result;
}
if(process.argv[1]?.endsWith('verify-signing-temporary-write.ts'))console.log(JSON.stringify(verifySigningTemporaryWrite(process.argv.includes('--diagnostic'))));
