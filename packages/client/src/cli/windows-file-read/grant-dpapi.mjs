// Private experimental read-only DPAPI adapter. Decrypt the exact verified
// ciphertext bytes, never reopen the file. Production client stays unchanged.
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
const LIMIT=128*1024;
const unavailable=()=>Error('windows_file_grant_unavailable');
const script=String.raw`$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false,$true)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false,$true)
Add-Type -AssemblyName System.Security
try {
 $r=[Console]::In.ReadToEnd()|ConvertFrom-Json
 $entropy=[Text.Encoding]::UTF8.GetBytes('site.remcp.e2ee:'+ $r.account)
 $raw=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($r.ciphertext),$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 try{[Console]::Out.Write([Text.UTF8Encoding]::new($false,$true).GetString($raw))}finally{[Array]::Clear($raw,0,$raw.Length)}
} catch {exit 1}`;
export async function openWindowsE2eeVaultCiphertext({directory,ciphertext}){
 if(process.platform!=='win32'||process.arch!=='x64'||typeof directory!=='string'||!path.isAbsolute(directory)||typeof ciphertext!=='string'||!ciphertext.length||Buffer.byteLength(ciphertext)>LIMIT||/[^A-Za-z0-9+/=]/.test(ciphertext)||Buffer.from(ciphertext,'base64').toString('base64')!==ciphertext)throw unavailable();
 const account=createHash('sha256').update(path.resolve(directory)+':device').digest('hex');
 const exe=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return new Promise((resolve,reject)=>{
  const child=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{stdio:['pipe','pipe','ignore'],shell:false,windowsHide:true});
  let done=false,size=0;const chunks=[];
  const fail=()=>{if(done)return;done=true;clearTimeout(timer);child.kill();reject(unavailable());};
  const timer=setTimeout(fail,15000);timer.unref?.();
  child.on('error',fail);child.stdin.on('error',fail);child.stdout.on('error',fail);
  child.stdout.on('data',chunk=>{size+=chunk.length;if(size>LIMIT)return fail();chunks.push(chunk);});
  child.on('close',code=>{if(done)return;done=true;clearTimeout(timer);try{if(code!==0||!size)throw unavailable();resolve(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))));}catch{reject(unavailable());}});
  child.stdin.end(JSON.stringify({account,ciphertext}));
 });
}
