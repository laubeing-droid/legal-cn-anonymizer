// Actual Windows DACL and kernel-open probe; synthetic files only, no desktop APIs.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,existsSync,symlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';

const kit=process.argv.includes('--desktop');
const folder=kit?new URL('app/dist/',pathToFileURL(process.execPath)):new URL('../src/',import.meta.url);
const source=(name:string)=>new URL(name+(kit?'.js':'.ts'),folder).href;
const {ensurePrivateVault}=await import(source('ledger/security'));
const {acquireMatterLock,releaseMatterLock}=await import(source('ledger/matterlock'));
const {saveReviewApproval,verifyReviewApproval}=await import(source('review/approval'));
const {writeDiscovery,GATEWAY_DISCOVERY_SCHEMA}=await import(source('gateway/discovery'));

assert.equal(process.platform,'win32');
const root=mkdtempSync(join(kit?tmpdir():resolve('施工门禁'),'private-vault-'));
const vault=join(root,'vault'),file=join(vault,'matters','synthetic','private.txt');
mkdirSync(join(vault,'matters','synthetic'),{recursive:true});writeFileSync(file,'SYNTHETIC PRIVATE FIXTURE');
const shell=join(process.env.SystemRoot!,'System32/WindowsPowerShell/v1.0/powershell.exe');
function ps(script:string,input:unknown){const result=spawnSync(shell,['-NoProfile','-NonInteractive','-Command',"[Console]::InputEncoding=New-Object Text.UTF8Encoding($false);[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false);"+script],{input:JSON.stringify(input),encoding:'utf8',env:{...process.env,PSModulePath:join(process.env.SystemRoot!,'System32/WindowsPowerShell/v1.0/Modules')},windowsHide:true,timeout:60000});assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout.trim());}
const probe=String.raw`
$ErrorActionPreference='Stop';$cfg=[Console]::In.ReadToEnd()|ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;using System.ComponentModel;using System.Runtime.InteropServices;using System.Security.Principal;
public static class VaultKernelProbe {
 [StructLayout(LayoutKind.Sequential)]public struct SidAttr{public IntPtr Sid;public uint Attributes;}
 [DllImport("kernel32.dll")]static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool CloseHandle(IntPtr h);
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool OpenProcessToken(IntPtr p,uint a,out IntPtr t);
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool CreateRestrictedToken(IntPtr t,uint f,uint n,[In]SidAttr[] s,uint np,IntPtr p,uint nr,IntPtr r,out IntPtr nt);
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool ImpersonateLoggedOnUser(IntPtr t);
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool RevertToSelf();
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern IntPtr CreateFile(string p,uint a,uint s,IntPtr sa,uint d,uint f,IntPtr h);
 public static int Open(string path){IntPtr token=IntPtr.Zero,restricted=IntPtr.Zero;var memory=new IntPtr[2];bool impersonated=false;
  try{if(!OpenProcessToken(GetCurrentProcess(),0x0002|0x0008|0x0004,out token))throw new Win32Exception();
   var sids=new[]{WindowsIdentity.GetCurrent().User,new SecurityIdentifier("S-1-5-32-544")};var disabled=new SidAttr[2];
   for(int i=0;i<2;i++){byte[] bytes=new byte[sids[i].BinaryLength];sids[i].GetBinaryForm(bytes,0);memory[i]=Marshal.AllocHGlobal(bytes.Length);Marshal.Copy(bytes,0,memory[i],bytes.Length);disabled[i].Sid=memory[i];}
   if(!CreateRestrictedToken(token,1,2,disabled,0,IntPtr.Zero,0,IntPtr.Zero,out restricted))throw new Win32Exception();
   if(!ImpersonateLoggedOnUser(restricted))throw new Win32Exception();impersonated=true;
   IntPtr handle=CreateFile(path,0x80000000,7,IntPtr.Zero,3,128,IntPtr.Zero);int error=Marshal.GetLastWin32Error();
   if(handle!=new IntPtr(-1)){CloseHandle(handle);return 0;}return error;
  }finally{if(impersonated&&!RevertToSelf())throw new Win32Exception();if(restricted!=IntPtr.Zero)CloseHandle(restricted);if(token!=IntPtr.Zero)CloseHandle(token);foreach(var p in memory)if(p!=IntPtr.Zero)Marshal.FreeHGlobal(p);}
 }
}
'@
$acl=Get-Acl -LiteralPath $cfg.file
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed=@($sid,'S-1-5-18','S-1-5-32-544')
$broad=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object{$_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $allowed}).Count
@{restrictedReadError=[VaultKernelProbe]::Open($cfg.file);broadAllowCount=$broad;protected=$acl.AreAccessRulesProtected;ownerRead=(Test-Path -LiteralPath $cfg.file)}|ConvertTo-Json -Compress
`;
// Give the synthetic file a known readable baseline even on private runner profiles.
// No parent permissions or personal folders are changed.
ps(`$c=[Console]::In.ReadToEnd()|ConvertFrom-Json;$a=Get-Acl -LiteralPath $c.file
$everyone=[Security.Principal.SecurityIdentifier]::new("S-1-1-0")
$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($everyone,'Read','Allow'))
Set-Acl -LiteralPath $c.file -AclObject $a;@{ok=$true}|ConvertTo-Json -Compress`,{file});
const before=ps(probe,{file});assert.equal(before.restrictedReadError,0);assert.ok(before.broadAllowCount>0);
const parentBefore=ps("$c=[Console]::In.ReadToEnd()|ConvertFrom-Json;@{sddl=(Get-Acl -LiteralPath $c.path).Sddl}|ConvertTo-Json -Compress",{path:root});
ps("$c=[Console]::In.ReadToEnd()|ConvertFrom-Json;$a=Get-Acl -LiteralPath $c.file;$s=[Security.Principal.WindowsIdentity]::GetCurrent().User;$a.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($s,'WriteData','Deny')));Set-Acl -LiteralPath $c.file -AclObject $a;@{ok=$true}|ConvertTo-Json -Compress",{file});
if(kit){
 // A legacy tree should select migration, never success or a generic failure.
 const probePath=(path:string)=>spawnSync(process.execPath.replace(/node\.exe$/i,'LCA.exe'),['--check-private-vault'],{input:path,windowsHide:true,timeout:60000}).status;
 const physical=realpathSync.native(vault);
 const raw=probePath(vault),resolved=probePath(physical);
 console.log('::notice title=Desktop path::alias='+String(physical.toLowerCase()!==vault.toLowerCase())+' legacy status='+raw+' resolved='+resolved);
 assert.equal(resolved,42);
}
ensurePrivateVault(vault);
const lock=acquireMatterLock(vault,'synthetic');releaseMatterLock(lock);
const after=ps(probe,{file});assert.equal(after.restrictedReadError,5);assert.equal(after.broadAllowCount,0);assert.equal(after.protected,true);assert.equal(readFileSync(file,'utf8'),'SYNTHETIC PRIVATE FIXTURE');
const parentAfter=ps("$c=[Console]::In.ReadToEnd()|ConvertFrom-Json;@{sddl=(Get-Acl -LiteralPath $c.path).Sddl}|ConvertTo-Json -Compress",{path:root});assert.deepEqual(parentAfter,parentBefore);
const deny=ps("$c=[Console]::In.ReadToEnd()|ConvertFrom-Json;@{count=@((Get-Acl -LiteralPath $c.file).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object{$_.AccessControlType -eq 'Deny' -and ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::WriteData) -ne 0}).Count}|ConvertTo-Json -Compress",{file});assert.equal(deny.count,1);
const inheritedFile=join(vault,'matters','synthetic','new-file.txt');writeFileSync(inheritedFile,'SYNTHETIC');const inherited=ps(probe,{file:inheritedFile});assert.equal(inherited.restrictedReadError,5);assert.equal(inherited.broadAllowCount,0);
const plan={syntheticFixture:true,score:0.75};saveReviewApproval(vault,'SYNTHETIC INPUT','SYNTHETIC OUTPUT',plan,'synthetic');verifyReviewApproval(vault,'SYNTHETIC INPUT','SYNTHETIC OUTPUT',plan,'synthetic');
const keyAccess=ps(probe,{file:join(vault,'review','signing','receipt-signing-private.pem')});assert.equal(keyAccess.restrictedReadError,5);assert.equal(keyAccess.broadAllowCount,0);
const gatewayFile=writeDiscovery(join(root,'gateway-vault'),{schema:GATEWAY_DISCOVERY_SCHEMA,pipeName:'synthetic-fixture',sessionSecret:'a'.repeat(64),pid:process.pid,adapter:'cli',startedAt:new Date().toISOString()});const gatewayAccess=ps(probe,{file:gatewayFile});assert.equal(gatewayAccess.restrictedReadError,5);assert.equal(gatewayAccess.broadAllowCount,0);
const mixed=join(root,'ordinary-folder');mkdirSync(mixed);writeFileSync(join(mixed,'unrelated.txt'),'SYNTHETIC');assert.throws(()=>ensurePrivateVault(mixed),/vault_root_not_exclusive/);assert.equal(existsSync(join(mixed,'.vault-security-v1')),false);
const linked=join(root,'linked-vault'),outside=join(root,'outside');mkdirSync(linked);mkdirSync(outside);symlinkSync(outside,join(linked,'matters'),'junction');
const outsideBefore=ps("$c=[Console]::In.ReadToEnd()|ConvertFrom-Json;@{sddl=(Get-Acl -LiteralPath $c.path).Sddl}|ConvertTo-Json -Compress",{path:outside});assert.throws(()=>ensurePrivateVault(linked),/vault_security_initialization_failed/);assert.equal(existsSync(join(linked,'.vault-security-v1')),false);assert.deepEqual(ps("$c=[Console]::In.ReadToEnd()|ConvertFrom-Json;@{sddl=(Get-Acl -LiteralPath $c.path).Sddl}|ConvertTo-Json -Compress",{path:outside}),outsideBefore);
const race=join(root,'concurrent-vault'),url=source('ledger/security');
const children=Array.from({length:6},()=>spawn(process.execPath,['--input-type=module','-e',`import{ensurePrivateVault}from ${JSON.stringify(url)};ensurePrivateVault(process.argv[1]);`,race],{windowsHide:true,stdio:['ignore','pipe','pipe']}));
const results=await Promise.allSettled(children.map(async child=>{let error='';child.stderr!.on('data',value=>error+=value);const [code]=await once(child,'exit');assert.equal(code,0,error);}));for(const result of results)if(result.status==='rejected')throw result.reason;
assert.equal(readFileSync(join(race,'.vault-security-v1'),'utf8'),'private-vault-v1');
const plain=join(race,'review');mkdirSync(plain);const receipt=join(plain,'synthetic.txt');
writeFileSync(receipt,'SYNTHETIC');const fresh=ps(probe,{file:receipt});
assert.equal(fresh.restrictedReadError,5);assert.equal(fresh.broadAllowCount,0);
const evidence={desktopKit:kit,emptyVaultRestrictedReadError:fresh.restrictedReadError,syntheticOnly:true,desktopOperations:false,actualKernelCreateFile:true,before,after,existingDenyRetained:true,newFileRestrictedReadError:inherited.restrictedReadError,actualSigningKeyRestrictedReadError:keyAccess.restrictedReadError,signedApprovalStillVerifies:true,gatewayCredentialRestrictedReadError:gatewayAccess.restrictedReadError,parentAclUnchanged:true,mixedDirectoryRefused:true,junctionRefusedBeforeMigration:true,outsideAclUnchanged:true,concurrentInitializers:children.length,concurrentFailures:0,productionQualification:false};
writeFileSync(join(root,'evidence.json'),JSON.stringify(evidence,null,2));console.log(kit?'::notice title=Vault ACL::'+JSON.stringify(evidence):JSON.stringify({root,...evidence}));
