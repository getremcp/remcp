// The dedicated Windows capability must not trust an owner profile writable
// by another OS user. Administrators and SYSTEM remain trusted OS principals.
// This is an admission/mutation fence, not protection against the OS owner.
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createAclLineVerifier} from './storage-acl-worker.mjs';
const deny=()=>Error('windows_file_storage_acl_refused');
const script=String.raw`$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false,$true)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false,$true)
function CheckRequest($q) {
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 $trusted=@($sid,'S-1-5-18','S-1-5-32-544')
 function CheckAcl($acl,[bool]$registry) {
  if(-not $acl.AreAccessRulesCanonical){throw 'acl'}
  if($trusted -notcontains $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value){throw 'owner'}
  $rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
  if($rules.Count -lt 1){throw 'rules'}
  foreach($rule in $rules){
   if($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow){continue}
   if($trusted -contains $rule.IdentityReference.Value){continue}
   if(-not $registry){throw 'foreign file grant'}
   # Read-only registry access is harmless; no non-trusted principal may
   # set values, create subkeys, delete, change permissions or take ownership.
   $mask=[int64]$rule.RegistryRights
   if(($mask -band 0x500D0026) -ne 0){throw 'foreign registry mutation'}
  }
 }
 foreach($p in @($q.owner,$q.grant)) {
  $item=Get-Item -LiteralPath $p -Force
  if(-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'directory'}
  CheckAcl (Get-Acl -LiteralPath $p) $false
  $file=[IO.Path]::Combine($p,'e2ee-device.dpapi')
  if(Test-Path -LiteralPath $file){
   $item=Get-Item -LiteralPath $file -Force
   if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'file'}
   CheckAcl (Get-Acl -LiteralPath $file) $false
  }
 }
 $base=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser,[Microsoft.Win32.RegistryView]::Registry64)
 try {
  $state=$null
  foreach($name in @('Software','Software\ReMCP','Software\ReMCP\WindowsFileReadV1',$q.registry)) {
   $rights=[Security.AccessControl.RegistryRights]::ReadPermissions
   if($name -eq $q.registry -and $q.readAnchor){$rights=$rights -bor [Security.AccessControl.RegistryRights]::QueryValues}
   $key=$base.OpenSubKey($name,[Microsoft.Win32.RegistryKeyPermissionCheck]::ReadSubTree,$rights)
   if($null -eq $key){if($name -eq 'Software' -or ($name -eq $q.registry -and $q.requireAnchor)){throw 'missing registry key'};continue}
   try{
    CheckAcl ($key.GetAccessControl()) $true
    if($name -eq $q.registry -and $q.readAnchor){
     if($key.GetValueKind('State') -ne [Microsoft.Win32.RegistryValueKind]::String){throw 'anchor type'}
     $state=$key.GetValue('State',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
     if($state -cnotmatch '^[a-f0-9]{64}$'){throw 'anchor'}
    }
   }finally{$key.Dispose()}
  }
 } finally {$base.Dispose()}
 if($q.readAnchor){return 'ACL_OK '+$state}
 return 'ACL_OK'
}
while($null -ne ($line=[Console]::ReadLine())){
 $id=$null
 try{
  $q=$line|ConvertFrom-Json
  if($q.requestId -isnot [string] -or $q.requestId -cnotmatch '^[a-f0-9]{32}$'){throw 'request'}
  $id=$q.requestId
  [Console]::WriteLine(($id+' '+(CheckRequest $q)))
 }catch{
  if($null -eq $id){[Console]::WriteLine('ACL_DENIED');break}
  [Console]::WriteLine(($id+' ACL_DENIED'))
 }
}`;
export function validWindowsStorageAclRequest({owner,grant,registry,requireAnchor=false,readAnchor=false}={}){
 if(typeof owner!=='string'||typeof grant!=='string'||!path.win32.isAbsolute(owner)||!path.win32.isAbsolute(grant)||path.win32.dirname(grant)!==owner||typeof registry!=='string'||typeof requireAnchor!=='boolean'||typeof readAnchor!=='boolean'||readAnchor&&!requireAnchor)return false;
 const parts=registry.split(String.fromCharCode(92));
 return parts.length===4&&parts[0]==='Software'&&parts[1]==='ReMCP'&&parts[2]==='WindowsFileReadV1'&&/^[a-f0-9]{64}$/.test(parts[3]);
}
export function createWindowsStorageAclVerifier(){
 if(process.platform!=='win32'||process.arch!=='x64')throw deny();
 const exe=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const child=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']});
 const verifier=createAclLineVerifier(child);
 return Object.freeze({close:verifier.close,check:async({owner,grant,registry,requireAnchor=false,readAnchor=false})=>{
  if(!validWindowsStorageAclRequest({owner,grant,registry,requireAnchor,readAnchor}))throw deny();
  return verifier.check({owner,grant,registry,requireAnchor,readAnchor});
 }});
}
export async function assertWindowsStorageAcl(options){
 const verifier=createWindowsStorageAclVerifier();
 try{return await verifier.check(options);}finally{verifier.close();}
}
