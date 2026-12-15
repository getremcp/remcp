// Linux descriptor identity and mount checks for the isolated file worker.
// No privileged operations. Never follow a caller-provided procfs path.
import {lstat,readlink,readFile,realpath} from 'node:fs/promises';
const refused=()=>{throw Error('Isolated file binding changed or unavailable');};
const identity=s=>[s.dev,s.ino,s.birthtimeNs].map(String).join(':');
const snapshot=s=>[identity(s),s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');
async function mountId(handle){
 if(!Number.isSafeInteger(handle?.fd)||handle.fd<0)refused();
 const info=await readFile('/proc/self/fdinfo/'+handle.fd,'utf8');
 const matches=[...info.matchAll(/^mnt_id:\s*([0-9]+)$/gm)];
 if(matches.length!==1)refused();
 return matches[0][1];
}
async function inspectLinux(path,handle){
 if(!Number.isSafeInteger(handle?.fd)||handle.fd<0)refused();
 const before=await handle.stat({bigint:true});
 if(!before.isDirectory()&&!before.isFile()||before.isFile()&&before.nlink!==1n)refused();
 const logical=await lstat(path,{bigint:true});
 if(snapshot(logical)!==snapshot(before)||await realpath(path)!==path||
  await readlink('/proc/self/fd/'+handle.fd)!==path)refused();
 const mount=await mountId(handle),after=await handle.stat({bigint:true});
 if(snapshot(after)!==snapshot(before))refused();
 return {identity:identity(after),snapshot:snapshot(after),mount};
}
async function inspectDarwin(path,handle){
 if(!Number.isSafeInteger(handle?.fd)||handle.fd<0)refused();
 const before=await handle.stat({bigint:true});
 if(!before.isDirectory()&&!before.isFile()||before.isFile()&&before.nlink!==1n)refused();
 const logical=await lstat(path,{bigint:true});
 if(snapshot(logical)!==snapshot(before)||await realpath(path)!==path)refused();
 const after=await handle.stat({bigint:true});
 if(snapshot(after)!==snapshot(before))refused();
 // The root and leaf must stay on one filesystem; macOS exposes no procfs
 // mount id, so the st_dev value is the available mount identity.
 return {identity:identity(after),snapshot:snapshot(after),mount:'dev:'+String(after.dev)};
}
const inspect=(path,handle)=>process.platform==='darwin'?inspectDarwin(path,handle):inspectLinux(path,handle);
export async function assertIsolatedBinding(path,handle,root,rootHandle,expected){
 try{
  if(!['linux','darwin'].includes(process.platform)||typeof root!=='string'||root==='/'||
   !(path===root||path.startsWith(root+'/')))refused();
  const base=await inspect(root,rootHandle),leaf=await inspect(path,handle);
  const end=await inspect(root,rootHandle);
  const latest=await inspect(path,handle);
  // A normal unrelated sibling update may change the root's timestamps.
  // Root identity and mount must remain fixed; leaf snapshots must match.
  if(base.identity!==end.identity||base.mount!==end.mount||leaf.mount!==base.mount||latest.mount!==leaf.mount||latest.snapshot!==leaf.snapshot||
   expected!==undefined&&leaf.snapshot!==expected)refused();
  return leaf.snapshot;
 }catch{refused();}
}
