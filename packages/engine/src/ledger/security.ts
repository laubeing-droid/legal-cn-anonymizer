import {chmodSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync} from 'node:fs';
import {basename,dirname,join,resolve,relative,isAbsolute,parse,sep} from 'node:path';
import {spawnSync} from 'node:child_process';
import {atomicWriteFileSync} from '../storage.ts';

const initialized=new Set<string>();
const ownedEntries=new Set(['.locks','matters','mcp','review','models','gateway','.vault-security-v1']);
/** Guard only the accessed path, including existing ancestors. No recursive
 * vault scan and no cached permission result stands in for this check. */
export function assertVaultPath(vaultRoot:string,target:string):void {
 checkedVaultPath(vaultRoot,target);
}
// Return the verified long spelling if the directory already exists. In
// particular, .NET expands DOS aliases inside TEMP in Path.GetFullPath().
function checkedVaultPath(vaultRoot:string,target:string):string|undefined {
 const root=resolve(vaultRoot),absolute=resolve(target),inside=relative(root,absolute);
 if(inside==='..'||inside.startsWith('..'+sep)||isAbsolute(inside))throw new Error('vault_path_outside_root');
 const normalized=(value:string)=>process.platform==='win32'?resolve(value).toLowerCase():resolve(value);
 let current=parse(absolute).root;
 for(const part of relative(current,absolute).split(sep).filter(Boolean)){
  current=join(current,part);let stat;
  try{stat=lstatSync(current);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  if(stat.isSymbolicLink())throw new Error('vault_reparsepoint_not_supported');
  if(!stat.isDirectory())continue;
  const actual=realpathSync.native(current);
  if(normalized(actual)===normalized(current))continue;
  // The Windows temporary directory can use a DOS 8.3 alias for the
  // account folder. Accept only a same-parent alias of the same physical
  // directory, never a link, a separate short-named entry or a redirected root.
  if(process.platform!=='win32'||!/~[0-9]+(?:\.[^.]*)?$/.test(part)||
     normalized(dirname(actual))!==normalized(dirname(current)))throw new Error('vault_reparsepoint_not_supported');
  const entries=readdirSync(dirname(current),{withFileTypes:true});
  const long=entries.find(entry=>entry.name.toLowerCase()===basename(actual).toLowerCase());
  if(!long?.isDirectory()||long.isSymbolicLink()||entries.some(entry=>entry.name.toLowerCase()===part.toLowerCase()))
    throw new Error('vault_reparsepoint_not_supported');
  const shortInfo=lstatSync(current,{bigint:true}),longInfo=lstatSync(actual,{bigint:true});
  if(shortInfo.ino===0n||shortInfo.dev!==longInfo.dev||shortInfo.ino!==longInfo.ino)
    throw new Error('vault_reparsepoint_not_supported');
  current=actual;
 }
 return current;
}
const script=String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=New-Object Text.UTF8Encoding($false)
$mutex=$null;$held=$false
try {
 $inputConfig=[Console]::In.ReadToEnd()|ConvertFrom-Json
 $root=[string]$inputConfig.root
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
 $mutex=New-Object Threading.Mutex($false,('Local\legal-cn-anonymizer-vault-'+$sid.Value))
 try{$held=$mutex.WaitOne(60000)}catch [Threading.AbandonedMutexException]{$held=$true}
 if(-not $held){throw 'vault_security_busy'}
 $marker=Join-Path $root '.vault-security-v1'
 $allowed=@($sid.Value,'S-1-5-18','S-1-5-32-544')
 $acl=Get-Acl -LiteralPath $root
 $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
 $needsMigration=(-not $acl.AreAccessRulesProtected) -or @($rules|Where-Object {$_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $allowed}).Count -gt 0 -or (-not (Test-Path -LiteralPath $marker))
 if($needsMigration) {
  $items=New-Object 'Collections.Generic.List[IO.FileSystemInfo]'
  $queue=New-Object 'Collections.Generic.Queue[IO.DirectoryInfo]'
  $queue.Enqueue((Get-Item -Force -LiteralPath $root))
  while($queue.Count -gt 0) {
   $dir=$queue.Dequeue();$items.Add($dir)
   foreach($item in Get-ChildItem -Force -LiteralPath $dir.FullName) {
    if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'vault_reparsepoint_not_supported'}
    if($item.PSIsContainer){$queue.Enqueue($item)}else{$items.Add($item)}
   }
  }
  foreach($item in $items) {
   $before=Get-Acl -LiteralPath $item.FullName
   $denies=@($before.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object {$_.AccessControlType -eq 'Deny'})
   if($item.PSIsContainer){$private=New-Object Security.AccessControl.DirectorySecurity;$inherit=[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'}else{$private=New-Object Security.AccessControl.FileSecurity;$inherit=[Security.AccessControl.InheritanceFlags]::None}
   $private.SetOwner($sid);$private.SetAccessRuleProtection($true,$false)
   foreach($deny in $denies){$private.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($deny.IdentityReference,$deny.FileSystemRights,$deny.InheritanceFlags,$deny.PropagationFlags,'Deny')))}
   foreach($identity in $allowed){$private.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($identity)),'FullControl',$inherit,'None','Allow')))}
   Set-Acl -LiteralPath $item.FullName -AclObject $private
  }
 }
 $checked=Get-Acl -LiteralPath $root
 if(-not $checked.AreAccessRulesProtected -or @($checked.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object {$_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $allowed}).Count -gt 0){throw 'vault_acl_not_private'}
 if(-not (Test-Path -LiteralPath $marker)) {
  $temporary=$marker+'.'+$PID+'.'+[Guid]::NewGuid().ToString()+'.tmp'
  try{[IO.File]::WriteAllText($temporary,'private-vault-v1',(New-Object Text.UTF8Encoding($false)));[IO.File]::Move($temporary,$marker)}finally{if(Test-Path -LiteralPath $temporary){Remove-Item -LiteralPath $temporary}}
 }
 exit 0
} catch {exit 1} finally {if($held){$mutex.ReleaseMutex()};if($null -ne $mutex){$mutex.Dispose()}}
`;

// Resolve only our own desktop host beside bundled Node. Source and engine-only
// builds use the original PowerShell path. Failure is never a migration signal.
function verifiedByDesktop(root:string):boolean {
 const kit=dirname(process.execPath);
 if(relative(kit,import.meta.dirname).toLowerCase()!==join('app','dist','ledger') ||
    !existsSync(join(kit,'DESKTOP.json')))return false;
 const result=spawnSync(join(kit,'LCA.exe'),['--check-private-vault'],{
  input:root,encoding:'utf8',windowsHide:true,timeout:60000
 });
 if(!result.error && result.status===41)return true;
 if(!result.error && result.status===42)return false;
 throw new Error('vault_security_initialization_failed');
}

/** Harden only an application-owned vault, before a transaction writes secrets. */
export function ensurePrivateVault(vaultRoot:string):void {
 const root=resolve(vaultRoot),checked=checkedVaultPath(root,root);if(initialized.has(root)) return;
 if(dirname(root)===root) throw new Error('vault_root_not_exclusive');
 if(existsSync(root)) {
  if(lstatSync(root).isSymbolicLink()||readdirSync(root).some(name=>!ownedEntries.has(name.toLowerCase())&&!/^\.vault-security-v1\.\d+\.[a-f0-9-]{36}\.tmp$/i.test(name)&&!/^dsh-[a-z0-9]+-[a-z0-9]+\.(?:map\.json|report\.md)$/i.test(name))) throw new Error('vault_root_not_exclusive');
 } else mkdirSync(root,{recursive:true,mode:0o700});
 const marker=join(root,'.vault-security-v1');
 if(existsSync(marker))assertVaultPath(root,marker);
 if(existsSync(marker)&&readFileSync(marker,'utf8')!=='private-vault-v1') throw new Error('vault_security_marker_invalid');
 if(process.platform==='win32') {
  // Recheck newly made directories. Never follow an unchecked reparse
  // point just to normalize a path for the desktop host.
  const physical=checked??checkedVaultPath(root,root);
  if(!physical)throw new Error('vault_security_initialization_failed');
  if(verifiedByDesktop(physical)){initialized.add(root);return;}
  const shell=join(process.env.SystemRoot!,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result=spawnSync(shell,['-NoProfile','-NonInteractive','-Command',script],{input:JSON.stringify({root}),encoding:'utf8',env:{...process.env,PSModulePath:join(process.env.SystemRoot!,'System32/WindowsPowerShell/v1.0/Modules')},windowsHide:true,timeout:60000});
  if(result.status!==0||result.error) throw new Error('vault_security_initialization_failed');
 } else {chmodSync(root,0o700);if(!existsSync(marker)) atomicWriteFileSync(marker,'private-vault-v1');}
 initialized.add(root);
}
