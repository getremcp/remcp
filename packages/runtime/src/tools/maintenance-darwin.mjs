import path from 'node:path';
import {existsSync,lstatSync} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createNativeMaintenancePlans} from './maintenance-native-plans.mjs';

const helper=fileURLToPath(new URL('../native/maintenance/darwin.py',import.meta.url));
const python='/usr/bin/python3',cap=65536;
const reject=()=>{throw Error('maintenance_darwin_refused');};
const env={PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'};
const rootValid=r=>typeof r==='string'&&r.length<=300&&r.startsWith('/')&&path.posix.normalize(r)===r&&
 !['/','/Users','/private','/private/var','/Volumes'].includes(r)&&
 !/^\/(?:System|Library|Applications|bin|sbin|usr|dev|etc)(?:\/|$)/.test(r)&&!/\p{C}/u.test(r);
const inside=(r,b)=>rootValid(b)&&(r===b||r.startsWith(b+'/'));
let probe;
export function darwinCleanupAvailable({localRoots,allowedRoots,unrestricted=false,enabled=false}={}){
 if(process.platform!=='darwin'||process.getuid?.()===0||!enabled||unrestricted||
  !Array.isArray(localRoots)||!Array.isArray(allowedRoots)||!localRoots.some(r=>rootValid(r)&&allowedRoots.some(b=>inside(r,b))))return false;
 if(probe===undefined){
  try{
   const st=lstatSync(helper);if(!st.isFile()||st.isSymbolicLink()||st.size>65536||!existsSync(python))return probe=false;
   const p=spawnSync(python,['-I','-S',helper,'--probe'],{env,encoding:'utf8',timeout:3000,maxBuffer:4096});
   probe=p.status===0&&JSON.parse(p.stdout)?.ready===true;
  }catch{probe=false;}
 }
 return probe;
}
async function invoke(root,op,args,purgeEnabled,signal){
 signal?.throwIfAborted();
 const input=JSON.stringify({root,op,args,purgeEnabled});if(Buffer.byteLength(input)>cap)reject();
 return new Promise((resolve,rejectPromise)=>{
  const child=spawn(python,['-I','-S',helper],{env,stdio:['pipe','pipe','ignore'],shell:false});
  let done=false,bytes=0;const chunks=[];
  const fail=()=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);child.kill('SIGKILL');rejectPromise(Error('maintenance_darwin_outcome_unconfirmed'));};
  const abort=()=>fail(),timer=setTimeout(fail,18000);timer.unref?.();
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)return fail();
  child.on('error',fail);child.stdin.on('error',fail);
  child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>cap)return fail();chunks.push(chunk);});
  child.on('close',code=>{
   if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
   try{if(code!==0)reject();const v=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!v||typeof v!=='object'||Array.isArray(v)||v.error)reject();resolve(v);}
   catch{rejectPromise(Error('maintenance_darwin_outcome_unconfirmed'));}
  });
  child.stdin.end(input);
 });
}
export function createDarwinMaintenanceCleanup(config){
 return createNativeMaintenancePlans(config,{available:darwinCleanupAvailable,rootValid,inside,invoke});
}
