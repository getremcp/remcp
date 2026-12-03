import path from 'node:path';
import {createMaintenanceRecovery,recoveryIdentity} from './maintenance-recovery.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {lstat,mkdir,open,opendir,rename,rmdir} from 'node:fs/promises';
import {openDirectoryFromFilesystemRoot,openDirectoryPath,READ_NOFOLLOW_NONBLOCK,WRITE_CREATE_NOFOLLOW} from './files-secure-paths.mjs';

const TTL=300000,DAY=86400000,MAX=20,MAX_FILE_BYTES=64n*1024n*1024n;
const goodName=/^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,119}\.(?:tmp|temp)$/iu;
const protectedName=/(?:password|credential|secret|token|id_rsa|\.env|\.\.)/i;
const blocked=/^\/(?:etc|proc|sys|dev|root|run|boot|usr|var\/lib|var\/run)(?:\/|$)/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const strict=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys;
const reject=()=>{throw Error('maintenance_cleanup_refused');};
const inside=(root,base)=>{const rel=path.relative(base,root);return rel===''||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('../'));};
const validRoot=root=>typeof root==='string'&&root.length<=300&&root===path.resolve(root)&&root!=='/'&&
 !blocked.test(root)&&!['/home','/var','/tmp','/mnt','/media','/opt'].includes(root)&&!/\p{C}/u.test(root);
export function cleanupRoots(raw=process.env.REMCP_RUNTIME_MAINTENANCE_CLEANUP_ROOTS||'[]'){
 try{const values=JSON.parse(raw);return Array.isArray(values)&&values.length<=12&&values.every(validRoot)&&
 new Set(values).size===values.length?Object.freeze(values):Object.freeze([]);}catch{return Object.freeze([]);}
}
export function cleanupAvailable({localRoots,allowedRoots,unrestricted=false,platform=process.platform}){
 return platform==='linux'&&!unrestricted&&typeof process.getuid==='function'&&process.getuid()!==0&&
 Array.isArray(localRoots)&&Array.isArray(allowedRoots)&&localRoots.some(root=>validRoot(root)&&
 allowedRoots.some(base=>typeof base==='string'&&path.isAbsolute(base)&&inside(root,base)));
}
const identity=info=>[info.dev,info.ino,info.uid,info.mode,info.nlink,info.size,info.mtimeNs,info.ctimeNs].map(String);
const stableIdentity=info=>identity(info).slice(0,-1).join(':');
const fingerprint=(info,root)=>createHash('sha256').update([String(root.dev),String(root.ino),...identity(info)].join(':')).digest('hex');
const isPrivate=(info,uid)=>info.isDirectory()&&info.uid===BigInt(uid)&&(info.mode&0o077n)===0n;
const isCandidate=(info,root,uid,now)=>info.isFile()&&info.dev===root.dev&&info.uid===BigInt(uid)&&info.nlink===1n&&
 (info.mode&0o022n)===0n&&info.size<=MAX_FILE_BYTES&&
 BigInt(now)*1000000n-info.mtimeNs>=BigInt(7*DAY)*1000000n;
const safeName=n=>typeof n==='string'&&goodName.test(n)&&!protectedName.test(n);

export function createMaintenanceCleanup({localRoots,allowedRoots,unrestricted=false,now=Date.now,purgeEnabled=false}={}){
 const settings={localRoots,allowedRoots,unrestricted};
 const plans=new Map(),busyRoots=new Set();
 async function exclusive(root,fn){
  if(busyRoots.has(root))reject();busyRoots.add(root);
  try{return await withRoot(root,async(dir,rootInfo)=>{
   const marker=path.join(dir.anchor,'.remcp-maintenance-lock');
   // Atomic creation across runtime processes. Never break a stale or foreign
   // lock automatically. A crash requires local operator inspection.
   await mkdir(marker,{mode:0o700});
   const lock=await openDirectoryPath(marker);
   try{
    const held=await lock.handle.stat({bigint:true});
    if(!isPrivate(held,uid)||held.dev!==rootInfo.dev)reject();
    try{return await fn(dir,rootInfo);}
    finally{
     const current=await lstat(marker,{bigint:true});
     if(!isPrivate(current,uid)||current.dev!==held.dev||current.ino!==held.ino)reject();
     await rmdir(marker);await dir.handle.sync();
    }
   }finally{await lock.close();}
  });}finally{busyRoots.delete(root);}
 }
 const uid=process.getuid?.();
 const sweep=()=>{for(const [id,p] of plans)if(p.expiresAt<=now())plans.delete(id);};
 const checkScope=root=>{
  if(!cleanupAvailable(settings)||!validRoot(root)||!localRoots.includes(root)||
    !allowedRoots.some(base=>path.isAbsolute(base)&&inside(root,base)))reject();
 };
 async function withRoot(root,fn){
  checkScope(root);
  const dir=await openDirectoryFromFilesystemRoot(root);
  try{
   const info=await dir.handle.stat({bigint:true});
   if(!isPrivate(info,uid))reject();
   return await fn(dir,info);
  }finally{await dir.close();}
 }
 async function fileSnapshot(dir,rootInfo,name,signal){
  if(!safeName(name))reject();
  const file=await open(path.join(dir.anchor,name),READ_NOFOLLOW_NONBLOCK);
  try{
   const info=await file.stat({bigint:true});
   if(!isCandidate(info,rootInfo,uid,now()))reject();
   const content=createHash('sha256'),buffer=Buffer.allocUnsafe(128*1024);
   let offset=0;
   while(offset<Number(info.size)){
    signal?.throwIfAborted();
    const length=Math.min(buffer.length,Number(info.size)-offset);
    const {bytesRead}=await file.read(buffer,0,length,offset);
    if(bytesRead<=0)reject();
    content.update(buffer.subarray(0,bytesRead));offset+=bytesRead;
   }
   const digest=content.digest('hex'),after=await file.stat({bigint:true});
   const linked=await lstat(path.join(dir.anchor,name),{bigint:true});
   if(fingerprint(info,rootInfo)!==fingerprint(after,rootInfo)||fingerprint(info,rootInfo)!==fingerprint(linked,rootInfo))reject();
   return {info,contentDigest:digest,snapshot:createHash('sha256').update(fingerprint(info,rootInfo)+':'+digest).digest('hex')};
  }finally{await file.close();}
 }
 async function prepare(args,{signal}={}){
  if(!strict(args,'root'))reject();
  sweep();if(plans.size>=8)reject();
  const planId=randomUUID(),actions=[],started=now();let visited=0,truncated=false;
  await withRoot(args.root,async(dir,rootInfo)=>{
   const stream=await opendir(dir.anchor,{bufferSize:32});
   try{
    for await(const entry of stream){
     signal?.throwIfAborted();
     if(++visited>2000||now()-started>12000||actions.length>=MAX){truncated=true;break;}
     if(!safeName(entry.name)||!entry.isFile())continue;
     try{
      const {info,snapshot}=await fileSnapshot(dir,rootInfo,entry.name,signal);
      actions.push({id:randomUUID(),path:entry.name,bytes:Number(info.size),
       ageDays:Math.floor((now()-Number(info.mtimeNs/1000000n))/DAY),snapshot});
     }catch{signal?.throwIfAborted();}
    }
   }finally{await stream.close().catch(()=>{});}
  });
  const expiresAt=now()+TTL;
  if(actions.length){
   // No caller-supplied path can become an action. Keep the authoritative
   // snapshot in the originating local runtime; a restart invalidates it.
   sweep();if(plans.size>=8)reject();
   plans.set(planId,{root:args.root,expiresAt,actions:structuredClone(actions)});
  }
  return {planId,expiresAt,actions,truncated,mutated:false};
 }
 async function apply(args,{signal}={}){
  if(!strict(args,'actions,planId,root')||!uuid.test(args.planId)||!Array.isArray(args.actions)||
   !args.actions.length||args.actions.length>MAX)reject();
  sweep();
  const plan=plans.get(args.planId);
  if(!plan||plan.root!==args.root||new Set(args.actions.map(a=>a?.id)).size!==args.actions.length)reject();
  const selected=args.actions.map(a=>{
   const original=plan.actions.find(x=>x.id===a?.id);
   if(!original||!strict(a,'ageDays,bytes,id,path,snapshot')||Object.keys(original).some(k=>a[k]!==original[k]))reject();
   return original;
  });
  // Consume before any await. Concurrent calls, reconnects and retries can
  // never execute the same plan twice in this runtime.
  plans.delete(args.planId);
  return exclusive(args.root,async(dir,rootInfo)=>{
   const identities=new Map();
   for(const action of selected){
    signal?.throwIfAborted();if(now()>=plan.expiresAt)reject();
    const before=await fileSnapshot(dir,rootInfo,action.path,signal);
    if(before.snapshot!==action.snapshot)reject();
    identities.set(action.id,recoveryIdentity(before.info,rootInfo,before.contentDigest));
   }
   const quarantineName='.remcp-quarantine';
   const qPath=path.join(dir.anchor,quarantineName);
   await mkdir(qPath,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
   const q=await openDirectoryPath(qPath);
   try{
    const qi=await q.handle.stat({bigint:true});
    if(!isPrivate(qi,uid)||qi.dev!==rootInfo.dev)reject();
    // Fresh, exclusive directory: never overwrite a previous quarantine.
    await mkdir(path.join(q.anchor,args.planId),{mode:0o700});
    const dest=await openDirectoryPath(path.join(q.anchor,args.planId));
    try{
     const di=await dest.handle.stat({bigint:true});
     if(!isPrivate(di,uid)||di.dev!==rootInfo.dev)reject();
     const manifest=await open(path.join(dest.anchor,'manifest.json'),WRITE_CREATE_NOFOLLOW,0o600);
     try{await manifest.writeFile(JSON.stringify({version:3,planId:args.planId,
      createdAt:now(),actions:selected.map(({id,path,bytes,snapshot})=>({id,path,bytes,snapshot,identity:identities.get(id)}))},null,2));await manifest.sync();}
     finally{await manifest.close();}
     await dest.handle.sync();await q.handle.sync();await dir.handle.sync();
     const receipts=[];
     for(const action of selected){
      signal?.throwIfAborted();if(now()>=plan.expiresAt)reject();
      const before=await fileSnapshot(dir,rootInfo,action.path,signal);
      if(before.snapshot!==action.snapshot)reject();
      // Same filesystem, private owner-only source and destination, no copy
      // or unlink fallback. Verify identity again after the atomic rename.
      const source=path.join(dir.anchor,action.path),target=path.join(dest.anchor,action.path);
      try{await lstat(target);reject();}catch(e){if(e.code!=='ENOENT')throw e;}
      signal?.throwIfAborted();if(now()>=plan.expiresAt)reject();
      await rename(source,target);
      const after=await fileSnapshot(dest,rootInfo,action.path,signal);
      if(stableIdentity(after.info)!==stableIdentity(before.info)||after.contentDigest!==before.contentDigest)reject();
      await dest.handle.sync();await dir.handle.sync();
      receipts.push({id:action.id,status:'quarantined'});
     }
     return {planId:args.planId,status:'quarantined',actions:receipts};
    }finally{await dest.close();}
   }finally{await q.close();}
  });
 }
 return {prepare,apply,...createMaintenanceRecovery({withRoot,fileSnapshot,isPrivate,safeName,now,uid,exclusive,purgeEnabled})};
}
