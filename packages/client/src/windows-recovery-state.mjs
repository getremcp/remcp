import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const directory=()=>process.env.REMCP_CONFIG_DIR||path.join(os.homedir(),'.config','remcp');
const stateFile=root=>path.join(root,'windows-recovery-hold.json');
export function recoveryTargetHeld(target, root=directory()){
 try{
  const stat=fs.lstatSync(stateFile(root));if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096)return true;
  const state=JSON.parse(fs.readFileSync(stateFile(root),'utf8'));
  if(typeof state.target!=='string'||state.reason!=='payload-validation-failed')return true;
  return state.target===target;
 }catch(error){return error.code==='ENOENT'?false:true;}
}
export function holdRecoveryTarget(target,root=directory()){
 if(typeof target!=='string'||target.length>256)throw new Error('Invalid recovery target');
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 const temporary=stateFile(root)+'.'+process.pid+'.tmp';
 fs.writeFileSync(temporary,JSON.stringify({target,reason:'payload-validation-failed',at:new Date().toISOString()})+'\n',{flag:'wx',mode:0o600});
 try{fs.renameSync(temporary,stateFile(root));}finally{try{fs.unlinkSync(temporary);}catch{}}
}
export function clearRecoveryHold(root=directory()){
 try{fs.unlinkSync(stateFile(root));}catch(error){if(error.code!=='ENOENT')throw error;}
}

// Independent per-stream detector; never truncate a security marker before
// checking the incoming chunk or allow another pipe to complete its prefix.
const BLOCK_MARKERS=Object.freeze(['REMCP_WINDOWS_PAYLOAD_BLOCKED','REMCP_WINDOWS_SOURCE_BLOCKED']);
const MARKER_OVERLAP=Math.max(...BLOCK_MARKERS.map(marker=>marker.length))-1;
export function createWindowsBlockMarkerDetector(){
 let tail='',blocked=false;
 return chunk=>{
  if(blocked)return true;
  const combined=tail+String(chunk);
  blocked=BLOCK_MARKERS.some(marker=>combined.includes(marker));
  tail=combined.slice(-MARKER_OVERLAP);
  return blocked;
 };
}
