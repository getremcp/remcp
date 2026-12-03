import path from 'node:path';
import {constants} from 'node:fs';
import {lstat,open,opendir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {openDirectoryFromFilesystemRoot,openDirectoryPath,READ_NOFOLLOW_NONBLOCK} from './files-secure-paths.mjs';

// This feature requires descriptor-relative Linux directory handles. Never fall
// back to path traversal on another OS. Two independent local scope controls
// are mandatory: the explicit maintenance root and the general runtime roots.
const modes=new Set(['disk','cleanup','duplicates','organize']);
const PROTECTED=/^(?:\.|backups?$|node_modules$|credentials?$|secrets?$|private$|keys?$)|(?:\.env|password|credential|secret|token|id_rsa|\.pem$|\.key$|\.p12$|\.pfx$)/i;
const SAFE_NAME=/^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,119}$/u;
const FORBIDDEN=/^\/(?:etc|proc|sys|dev|root|run|boot|usr|var\/lib|var\/run)(?:\/|$)/;
const MIB=1024**2,DAY=86400000;
export const MAINTENANCE_SCAN_LIMITS=Object.freeze({
 maxEntries:2000,maxDepth:6,maxElapsedMs:12000,maxHashBytes:64*MIB,maxHashFileBytes:16*MIB,maxHashFiles:200,maxResults:20
});
const integer=(value,max)=>Number.isSafeInteger(value)&&value>0?Math.min(value,max):max;
const inside=(target,base)=>{const rel=path.relative(base,target);return rel===''||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('../'));};
const validRoot=value=>typeof value==='string'&&value.length<=300&&value===path.resolve(value)&&value!=='/'&&!FORBIDDEN.test(value)&&!['/home','/var','/tmp','/mnt','/media','/opt'].includes(value)&&!/[\u0000-\u001f\u007f]/.test(value);
export function maintenanceRoots(raw=process.env.REMCP_RUNTIME_MAINTENANCE_ROOTS||'[]'){
 try{const values=JSON.parse(raw);return Array.isArray(values)&&values.length<=12&&values.every(validRoot)&&new Set(values).size===values.length?Object.freeze(values):Object.freeze([])}
 catch{return Object.freeze([])}
}
export function maintenanceScanAvailable({localRoots,allowedRoots,unrestricted=false,platform=process.platform}){
 return platform==='linux'&&!!constants.O_NOFOLLOW&&!!constants.O_DIRECTORY&&!unrestricted&&Array.isArray(localRoots)&&Array.isArray(allowedRoots)&&localRoots.some(root=>validRoot(root)&&allowedRoots.some(base=>typeof base==='string'&&path.isAbsolute(base)&&inside(root,base)));
}
const nameSafe=name=>SAFE_NAME.test(name)&&!name.includes('..')&&!PROTECTED.test(name);
const fileInfo=(info)=>info.isFile()&&info.nlink===1&&Number.isSafeInteger(info.size)&&info.size>=0;
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
const categoryOf=name=>{
 const ext=path.extname(name).toLowerCase();
 if(['.jpg','.jpeg','.png','.heic','.webp','.gif','.tiff','.raw'].includes(ext))return 'photos';
 if(['.pdf','.txt','.doc','.docx','.odt','.xls','.xlsx','.csv','.ppt','.pptx','.md'].includes(ext))return 'documents';
 if(['.mp4','.mov','.mkv','.mp3','.wav','.flac','.m4a'].includes(ext))return 'media';
 if(['.zip','.tar','.gz','.7z','.rar'].includes(ext))return 'archives';
 if(['.tmp','.temp'].includes(ext))return 'temporary';
 return 'other';
};
export async function scanMaintenanceRoot(input,{localRoots,allowedRoots,unrestricted=false,signal,limits={}}={}){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).sort().join(',')!=='mode,root'||
   !modes.has(input.mode)||!validRoot(input.root)||
   !maintenanceScanAvailable({localRoots,allowedRoots,unrestricted})||
   !localRoots.includes(input.root)||!allowedRoots.some(base=>typeof base==='string'&&path.isAbsolute(base)&&inside(input.root,base)))
   throw Error('maintenance_scope_unavailable');
 const caps=Object.fromEntries(Object.entries(MAINTENANCE_SCAN_LIMITS).map(([k,v])=>[k,integer(limits[k],v)]));
 const started=performance.now(),now=Date.now();
 const result={mode:input.mode,mutated:false,entriesVisited:0,filesScanned:0,bytesScanned:0,skipped:0,truncated:false};
 const files=[],directories=new Map(),categories=new Map();
 function cancelled(){signal?.throwIfAborted();}
 function available(){
   cancelled();
   if(performance.now()-started>=caps.maxElapsedMs){result.truncated=true;return false;}
   return true;
 }
 function addBytes(total,bytes){
   if(!Number.isSafeInteger(total+bytes)){result.truncated=true;return total;}
   return total+bytes;
 }
 cancelled();
 const root=await openDirectoryFromFilesystemRoot(input.root);
 try{
  const rootInfo=await root.handle.stat();
  async function visit(directory,relative,depth){
    if(!available())return;
    if(depth>caps.maxDepth){result.truncated=true;return;}
    let stream;
    try{stream=await opendir(directory.anchor,{bufferSize:32});}
    catch{result.skipped++;result.truncated=true;return;}
    try{
     for await(const entry of stream){
      if(!available())break;
      if(result.entriesVisited>=caps.maxEntries){result.truncated=true;break;}
      result.entriesVisited++;
      if(!nameSafe(entry.name)){result.skipped++;continue;}
      const rel=relative?relative+'/'+entry.name:entry.name;
      if(rel.length>300){result.skipped++;result.truncated=true;continue;}
      const anchor=path.join(directory.anchor,entry.name);
      let info;try{info=await lstat(anchor);}catch{result.skipped++;result.truncated=true;continue;}
      if(info.dev!==rootInfo.dev||info.isSymbolicLink()){result.skipped++;continue;}
      if(info.isDirectory()){
       let child;
       try{
        child=await openDirectoryPath(anchor);
        const opened=await child.handle.stat();
        if(opened.dev!==rootInfo.dev||opened.ino!==info.ino){result.skipped++;continue;}
        await visit(child,rel,depth+1);
       }catch(error){cancelled();result.skipped++;result.truncated=true;}
       finally{await child?.close().catch(()=>{});}
       if(result.entriesVisited>=caps.maxEntries){result.truncated=true;break;}
       if(!available())break;
       continue;
      }
      if(!fileInfo(info)){result.skipped++;continue;}
      result.filesScanned++;
      result.bytesScanned=addBytes(result.bytesScanned,info.size);
      const kind=categoryOf(entry.name);
      const bucket=categories.get(kind)||{category:kind,files:0,bytes:0};
      bucket.files++;bucket.bytes=addBytes(bucket.bytes,info.size);categories.set(kind,bucket);
      for(let parent=path.posix.dirname(rel);parent!=='.';parent=path.posix.dirname(parent))
       directories.set(parent,addBytes(directories.get(parent)||0,info.size));
      files.push({path:rel,info,kind});
     }
    }finally{await stream.close().catch(()=>{});}
  }
  await visit(root,'',1);
  const bySize=(a,b)=>b.info.size-a.info.size||a.path.localeCompare(b.path);
  const publicFile=item=>({path:item.path,bytes:item.info.size});
  if(input.mode==='disk'){
   result.largestFiles=files.toSorted(bySize).slice(0,caps.maxResults).map(publicFile);
   result.largestDirectories=[...directories].map(([path,bytes])=>({path,bytes})).sort((a,b)=>b.bytes-a.bytes||a.path.localeCompare(b.path)).slice(0,caps.maxResults);
  }else if(input.mode==='cleanup'){
   const candidates=files.filter(item=>item.kind==='temporary'&&Number.isFinite(item.info.mtimeMs)&&now-item.info.mtimeMs>=7*DAY);
   result.candidateCount=candidates.length;
   result.candidateBytes=candidates.reduce((n,item)=>addBytes(n,item.info.size),0);
   result.temporaryCandidates=candidates.toSorted(bySize).slice(0,caps.maxResults).map(item=>({...publicFile(item),ageDays:Math.floor((now-item.info.mtimeMs)/DAY)}));
  }else if(input.mode==='organize'){
   result.categories=[...categories.values()].sort((a,b)=>b.bytes-a.bytes||a.category.localeCompare(b.category));
  }else{
   const sizes=new Map();
   for(const item of files){
    if(item.info.size===0||item.info.size>caps.maxHashFileBytes||item.kind==='temporary'){result.skipped++;continue;}
    const group=sizes.get(item.info.size)||[];group.push(item);sizes.set(item.info.size,group);
   }
   let hashedBytes=0,hashedFiles=0,verifiedFiles=0,verifiedBytes=0;
   const groups=[];
   for(const [size,items] of sizes){
    if(items.length<2)continue;
    const matches=new Map();
    for(const item of items){
     if(!available()||hashedBytes+size>caps.maxHashBytes||hashedFiles>=caps.maxHashFiles){result.truncated=true;break;}
     // Re-open by descriptor-relative, no-follow handles and verify the
     // original inode/size/time before and after the full, bounded local hash.
     let parent,handle;
     try{
      parent=await openDirectoryPath(path.join(root.anchor,path.posix.dirname(item.path)));
      handle=await open(path.join(parent.anchor,path.posix.basename(item.path)),READ_NOFOLLOW_NONBLOCK);
      const before=await handle.stat();
      if(!fileInfo(before)||!same(item.info,before))throw Error('changed');
      const hash=createHash('sha256'),buffer=Buffer.alloc(64*1024);
      let offset=0;
      hashedFiles++;
      while(offset<size){
       if(!available())throw Error('budget');
       const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,size-offset),offset);
       if(bytesRead<=0)throw Error('changed');
       offset+=bytesRead;hashedBytes+=bytesRead;hash.update(buffer.subarray(0,bytesRead));
      }
      if(!same(before,await handle.stat()))throw Error('changed');
      verifiedFiles++;verifiedBytes+=size;
      const digest=hash.digest('hex'),group=matches.get(digest)||[];
      group.push(item.path);matches.set(digest,group);
     }catch(error){cancelled();result.skipped++;result.truncated=true;}
     finally{await handle?.close().catch(()=>{});await parent?.close().catch(()=>{});}
    }
    for(const group of matches.values())if(group.length>1)groups.push({bytesEach:size,files:group.sort()});
    if(!available()||hashedBytes>=caps.maxHashBytes||hashedFiles>=caps.maxHashFiles)break;
   }
   result.duplicateGroups=groups.sort((a,b)=>b.bytesEach*(b.files.length-1)-a.bytesEach*(a.files.length-1)).slice(0,caps.maxResults);
   result.verifiedFiles=verifiedFiles;
   result.verifiedBytes=verifiedBytes;
  }
  cancelled();
  return result;
 }finally{await root.close().catch(()=>{});}
}
