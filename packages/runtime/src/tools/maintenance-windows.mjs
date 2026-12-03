import path from 'node:path';
import {existsSync} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import {windowsInteropLoad} from '../extended/windows-interop.mjs';
import {createNativeMaintenancePlans} from './maintenance-native-plans.mjs';

const cap=65536,ps=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const reserved=/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const sensitive=/(?:password|credential|secret|token|id_rsa|\.env|\.\.)/i;
const system=/^(?:Windows|Program Files(?: \(x86\))?|ProgramData|System Volume Information|Recovery|PerfLogs|\$Recycle\.Bin)$/i;
const reject=()=>{throw Error('maintenance_windows_refused');};
export function validWindowsMaintenanceRoot(root){
 if(typeof root!=='string'||root.length>300||!(/^[a-zA-Z]:\\/).test(root)||path.win32.normalize(root)!==root||root.endsWith('\\'))return false;
 const parts=root.slice(3).split('\\');
 return parts.length>=2&&!system.test(parts[0])&&!(parts[0].toLowerCase()==='users'&&parts.length<=2)&&parts.every(p=>
  /^[A-Za-z0-9_][A-Za-z0-9_. -]{0,119}$/.test(p)&&!p.endsWith('.')&&!p.endsWith(' ')&&!reserved.test(p)&&!sensitive.test(p));
}
const inside=(r,b)=>validWindowsMaintenanceRoot(b)&&(r.toLowerCase()===b.toLowerCase()||r.toLowerCase().startsWith(b.toLowerCase()+'\\'));
export function windowsCleanupRoots(raw=process.env.REMCP_RUNTIME_MAINTENANCE_CLEANUP_ROOTS||'[]'){
 try{const values=JSON.parse(raw);return Array.isArray(values)&&values.length<=12&&values.every(validWindowsMaintenanceRoot)&&new Set(values.map(v=>v.toLowerCase())).size===values.length?Object.freeze(values):Object.freeze([]);}catch{return Object.freeze([]);}
}
function powershellArgs(probe=false){
 // Input JSON arrives only on stdin. The command contains exclusively the
 // immutable reviewed helper loader and constant serialization statements.
 const code=windowsInteropLoad('maintenance')+"\n[Console]::InputEncoding=[Text.UTF8Encoding]::new($false,$true);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false,$true);"+
  (probe?"if(-not [RM_Maintenance]::Probe()){exit 1};[Console]::WriteLine('{\"ready\":true}');":
   "$inputText=[Console]::In.ReadToEnd();if($inputText.Length -gt 65536){exit 1};try{[Console]::WriteLine([RM_Maintenance]::Run($inputText))}catch{[Console]::WriteLine('{\"error\":\"maintenance_windows_refused\"}');exit 1}");
 return ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')];
}
let probe;
export function windowsCleanupAvailable({localRoots,allowedRoots,unrestricted=false,enabled=false}={}){
 if(process.platform!=='win32'||process.arch!=='x64'||!enabled||unrestricted||!Array.isArray(localRoots)||!Array.isArray(allowedRoots)||!localRoots.some(r=>validWindowsMaintenanceRoot(r)&&allowedRoots.some(b=>inside(r,b))))return false;
 if(probe===undefined){
  try{if(!existsSync(ps))return probe=false;
   const p=spawnSync(ps,powershellArgs(true),{encoding:'utf8',timeout:7000,maxBuffer:4096,windowsHide:true});
   probe=p.status===0&&JSON.parse(p.stdout)?.ready===true;
  }catch{probe=false;}
 }
 return probe;
}
async function invoke(root,op,args,purgeEnabled,signal){
 signal?.throwIfAborted();
 const input=JSON.stringify({root,op,args,purgeEnabled});if(Buffer.byteLength(input)>cap)reject();
 return new Promise((resolve,rejectPromise)=>{
  const child=spawn(ps,powershellArgs(),{stdio:['pipe','pipe','ignore'],shell:false,windowsHide:true});
  let done=false,bytes=0;const chunks=[];
  const fail=()=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);child.kill();rejectPromise(Error('maintenance_windows_outcome_unconfirmed'));};
  const abort=()=>fail(),timer=setTimeout(fail,18000);timer.unref?.();
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)return fail();
  child.on('error',fail);child.stdin.on('error',fail);
  child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>cap)return fail();chunks.push(chunk);});
  child.on('close',code=>{
   if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
   try{if(code!==0)reject();const v=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!v||typeof v!=='object'||Array.isArray(v)||v.error)reject();resolve(v);}
   catch{rejectPromise(Error('maintenance_windows_outcome_unconfirmed'));}
  });
  child.stdin.end(input);
 });
}
export function createWindowsMaintenanceCleanup(config){
 return createNativeMaintenancePlans(config,{available:windowsCleanupAvailable,rootValid:validWindowsMaintenanceRoot,inside,invoke,normalizeName:name=>name.toLowerCase()});
}
