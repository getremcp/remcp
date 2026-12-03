import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {lstat,open,opendir,link,unlink,mkdir,rename,rmdir} from 'node:fs/promises';
import {openDirectoryPath,READ_NOFOLLOW_NONBLOCK} from './files-secure-paths.mjs';

const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const HASH=/^[a-f0-9]{64}$/;
const TTL=300000,DAY=86400000,MAX=20;
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===k;
const fail=()=>{throw Error('maintenance_recovery_refused');};
const absent=async p=>{try{await lstat(p);return false;}catch(e){if(e.code==='ENOENT')return true;throw e;}};
// ctime changes on rename or link; retain the inode, owner, mode, size and
// mtime. A separate fresh snapshot binds each recovery approval to ctime.
export const recoveryIdentity=(info,root,contentDigest)=>createHash('sha256').update(
 [root.dev,root.ino,info.dev,info.ino,info.uid,info.mode,info.size,info.mtimeNs,contentDigest].map(String).join(':')).digest('hex');

export function createMaintenanceRecovery({withRoot,fileSnapshot,isPrivate,safeName,now,uid,exclusive,purgeEnabled=false}){
 const plans=new Map();
 const sweep=()=>{for(const [id,p] of plans)if(p.expiresAt<=now())plans.delete(id);};
 const validOperation=op=>op==='restore'||op==='purge'&&purgeEnabled;
 async function withQuarantine(dir,rootInfo,fn){
  const q=await openDirectoryPath(path.join(dir.anchor,'.remcp-quarantine'));
  try{const qi=await q.handle.stat({bigint:true});if(!isPrivate(qi,uid)||qi.dev!==rootInfo.dev)fail();return await fn(q);}
  finally{await q.close();}
 }
 async function manifest(batch,quarantineId){
  const file=await open(path.join(batch.anchor,'manifest.json'),READ_NOFOLLOW_NONBLOCK);
  try{
   const i=await file.stat({bigint:true});
   if(!i.isFile()||i.uid!==BigInt(uid)||i.nlink!==1n||(i.mode&0o077n)!==0n||i.size<1n||i.size>32768n)fail();
   const buffer=Buffer.alloc(32769),{bytesRead}=await file.read(buffer,0,buffer.length,0);
   if(bytesRead!==Number(i.size)||bytesRead>32768)fail();
   const m=JSON.parse(buffer.subarray(0,bytesRead).toString('utf8'));
   if(!exact(m,'actions,createdAt,planId,version')||m.version!==3||m.planId!==quarantineId||!Number.isSafeInteger(m.createdAt)||!Array.isArray(m.actions)||!m.actions.length||m.actions.length>MAX)fail();
   const ids=new Set(),names=new Set();
   for(const a of m.actions){
    if(!exact(a,'bytes,id,identity,path,snapshot')||!UUID.test(a.id)||!safeName(a.path)||!HASH.test(a.identity)||!HASH.test(a.snapshot)||!Number.isSafeInteger(a.bytes)||a.bytes<0||ids.has(a.id)||names.has(a.path))fail();
    ids.add(a.id);names.add(a.path);
   }
   return m;
  }finally{await file.close();}
 }
 async function withBatch(q,rootInfo,id,fn){
  if(typeof id!=='string'||!UUID.test(id))fail();
  const batch=await openDirectoryPath(path.join(q.anchor,id));
  try{
   const i=await batch.handle.stat({bigint:true});if(!isPrivate(i,uid)||i.dev!==rootInfo.dev)fail();
   return await fn(batch,await manifest(batch,id));
  }finally{await batch.close();}
 }
 async function candidate(batch,rootInfo,a,signal){
  const {info,snapshot,contentDigest}=await fileSnapshot(batch,rootInfo,a.path,signal);
  if(recoveryIdentity(info,rootInfo,contentDigest)!==a.identity||Number(info.size)!==a.bytes)fail();
  return {id:a.id,path:a.path,bytes:a.bytes,ageDays:Math.floor((now()-Number(info.mtimeNs/1000000n))/DAY),snapshot};
 }
 async function inventory(batch,rootInfo,m,signal){
  const actions=[];let unverified=0;
  for(const a of m.actions){
   try{signal?.throwIfAborted();actions.push(await candidate(batch,rootInfo,a,signal));}
   catch{signal?.throwIfAborted();if(!await absent(path.join(batch.anchor,a.path)))unverified++;}
  }
  // A crash between staging and unlink must never appear to be a
  // completed purge. Do not recurse into or mutate these tombstones.
  const entries=await opendir(batch.anchor,{bufferSize:32});let count=0;
  try{for await(const entry of entries){
   signal?.throwIfAborted();if(++count>100){unverified++;break;}
   if(entry.name.startsWith('.purge-'))unverified++;
  }}finally{await entries.close().catch(()=>{});}
  return {actions,unverified};
 }
 async function listRecovery(args,{signal}={}){
  if(!exact(args,'root'))fail();
  return withRoot(args.root,async(dir,rootInfo)=>{
   const batches=[];let truncated=false,unverified=0,visited=0;
   if(await absent(path.join(dir.anchor,'.remcp-quarantine')))return {batches,truncated,unverified,purgeEnabled};
   await withQuarantine(dir,rootInfo,async q=>{
    const stream=await opendir(q.anchor,{bufferSize:32});
    try{
     for await(const entry of stream){
      signal?.throwIfAborted();if(++visited>200||batches.length>=MAX){truncated=true;break;}
      if(!entry.isDirectory()||!UUID.test(entry.name))continue;
      try{await withBatch(q,rootInfo,entry.name,async(batch,m)=>{
       const v=await inventory(batch,rootInfo,m,signal);unverified+=v.unverified;
       if(v.actions.length)batches.push({quarantineId:entry.name,createdAt:m.createdAt,count:v.actions.length,bytes:v.actions.reduce((n,a)=>Math.min(Number.MAX_SAFE_INTEGER,n+a.bytes),0)});
      });}catch{signal?.throwIfAborted();unverified++;}
     }
    }finally{await stream.close().catch(()=>{});}
   });
   return {batches:batches.sort((a,b)=>b.createdAt-a.createdAt),truncated,unverified,purgeEnabled};
  });
 }
 async function prepareRecovery(args,{signal}={}){
  if(!exact(args,'operation,quarantineId,root')||!validOperation(args.operation)||!UUID.test(args.quarantineId))fail();
  sweep();if(plans.size>=8)fail();
  const {root,operation,quarantineId}=args,planId=randomUUID();
  const {actions,unverified}=await withRoot(root,(dir,ri)=>withQuarantine(dir,ri,q=>withBatch(q,ri,quarantineId,(batch,m)=>inventory(batch,ri,m,signal))));
  signal?.throwIfAborted();
  const expiresAt=now()+TTL;
  if(actions.length){sweep();if(plans.size>=8)fail();plans.set(planId,{root,operation,quarantineId,expiresAt,actions:structuredClone(actions)});}
  return {planId,expiresAt,actions,truncated:unverified>0,mutated:false};
 }
 async function applyRecovery(args,{signal}={}){
  if(!exact(args,'actions,operation,planId,quarantineId,root')||!validOperation(args.operation)||!UUID.test(args.planId)||!Array.isArray(args.actions)||!args.actions.length||args.actions.length>MAX)fail();
  sweep();const p=plans.get(args.planId);
  if(!p||p.root!==args.root||p.operation!==args.operation||p.quarantineId!==args.quarantineId||new Set(args.actions.map(a=>a?.id)).size!==args.actions.length)fail();
  const selected=args.actions.map(a=>{
   const original=p.actions.find(x=>x.id===a?.id);
   if(!original||!exact(a,'ageDays,bytes,id,path,snapshot')||Object.keys(original).some(k=>a[k]!==original[k]))fail();
   return original;
  });
  plans.delete(args.planId);
  return exclusive(p.root,(dir,ri)=>withQuarantine(dir,ri,q=>withBatch(q,ri,p.quarantineId,async(batch,m)=>{
   const status=p.operation==='restore'?'restored':'purged',receipts=[];
   async function validate(a){
    signal?.throwIfAborted();if(now()>=p.expiresAt)fail();
    const recorded=m.actions.find(x=>x.id===a.id&&x.path===a.path);
    if(!recorded||(await candidate(batch,ri,recorded,signal)).snapshot!==a.snapshot)fail();
    if(p.operation==='restore'&&!await absent(path.join(dir.anchor,a.path)))fail();
    return recorded;
   }
   for(const a of selected)await validate(a);
   for(const a of selected){
    const recorded=await validate(a),verified=await fileSnapshot(batch,ri,a.path,signal),source=path.join(batch.anchor,a.path),target=path.join(dir.anchor,a.path);
    if(verified.snapshot!==a.snapshot)fail();
    if(p.operation==='restore'){
     // link is atomic and refuses an occupied destination; no overwrite.
     await link(source,target);
     const [from,to]=await Promise.all([lstat(source,{bigint:true}),lstat(target,{bigint:true})]);
     // Link changes nlink/ctime. Compare both opened-name identities and the
     // freshly verified original metadata; no path overwrite is permitted.
     const same=(a,b)=>['dev','ino','uid','mode','size','mtimeNs'].every(k=>a[k]===b[k]);
     if(from.nlink!==2n||to.nlink!==2n||!same(from,to)||!same(from,verified.info)||recoveryIdentity(from,ri,verified.contentDigest)!==recorded.identity)fail();
     await dir.handle.sync();
    }
    signal?.throwIfAborted();if(now()>=p.expiresAt)fail();
    if(p.operation==='purge'){
     // Move into an exclusive private tombstone before irreversible unlink.
     // A wrong inode or interrupted operation remains recoverable for
     // manual inspection, never retried automatically.
     const stageName='.purge-'+p.planId+'-'+a.id;
     await mkdir(path.join(batch.anchor,stageName),{mode:0o700});
     const stage=await openDirectoryPath(path.join(batch.anchor,stageName));
     try{
      const si=await stage.handle.stat({bigint:true});
      if(!isPrivate(si,uid)||si.dev!==ri.dev)fail();
      const last=await fileSnapshot(batch,ri,a.path,signal);
      if(last.snapshot!==a.snapshot)fail();
      const staged=path.join(stage.anchor,a.path);
      if(!await absent(staged))fail();
      signal?.throwIfAborted();if(now()>=p.expiresAt)fail();
      await rename(source,staged);
      await stage.handle.sync();await batch.handle.sync();
      const checked=await fileSnapshot(stage,ri,a.path,signal);
      if(recoveryIdentity(checked.info,ri,checked.contentDigest)!==recorded.identity)fail();
      signal?.throwIfAborted();if(now()>=p.expiresAt)fail();
      const final=await fileSnapshot(stage,ri,a.path,signal);
      if(final.snapshot!==checked.snapshot)fail();
      signal?.throwIfAborted();if(now()>=p.expiresAt)fail();
      await unlink(staged);await stage.handle.sync();
     }finally{await stage.close();}
     await rmdir(path.join(batch.anchor,stageName));
    }else{
     // Recheck the two hardlinks immediately before removing the old name.
     const [from,to]=await Promise.all([lstat(source,{bigint:true}),lstat(target,{bigint:true})]);
     if(from.dev!==verified.info.dev||from.ino!==verified.info.ino||from.dev!==to.dev||from.ino!==to.ino||from.nlink!==2n||to.nlink!==2n)fail();
     signal?.throwIfAborted();if(now()>=p.expiresAt)fail();
     await unlink(source);
    }
    await batch.handle.sync();
    receipts.push({id:a.id,status});
   }
   return {planId:args.planId,status,actions:receipts};
  })));
 }
 return {listRecovery,prepareRecovery,applyRecovery};
}
