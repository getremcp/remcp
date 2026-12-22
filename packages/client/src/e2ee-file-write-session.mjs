// POSIX-only, experimental M3 write-session adapter for #3348 (default-off, no
// runtime/catalog wiring). Version checks are application-level, not kernel CAS;
// completed writes are never rolled back; Windows native replace is unimplemented.
import {
  closeSync,constants,fchmodSync,fstatSync,fsyncSync,linkSync,lstatSync,openSync,readSync,readdirSync,
  realpathSync,renameSync,unlinkSync,writeSync,
} from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {createHash,randomUUID} from 'node:crypto';
import {exact,validDigest} from './cli/windows-file-read/contract.mjs';
import {
  FILE_WRITE_MAX_BYTES,applyWriteChunk,assertWriteGrantUsable,createWriteReceiptStore,
  createWriteUploadState,evaluateWritePrecondition,validFileWriteGrant,validRuntimeGeneration,
  validateWriteAbortRequest,validateWriteBeginRequest,validateWriteChunkRequest,
  validateWriteCommitRequest,writeReceipt,
} from './e2ee-file-write-protocol.mjs';
import {createDurableWriteReceiptStore} from './e2ee-file-write-receipts.mjs';
export const WRITE_ROOT_SNAPSHOT_VERSION=1;
export const FILE_WRITE_TEMP_PREFIX='.remcp-upload-';
export const FILE_WRITE_MAX_SESSIONS=4;
export const STALE_WRITE_TEMP_AGE_MS=24*60*60*1000;
const STALE_TEMP_NAME=/^\.remcp-upload-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/;
const REFUSED='file_write_protocol_refused';
const UNAVAILABLE='file_write_scope_unavailable';
const IDEMPOTENCY='file_write_idempotency_conflict';
const refuse=()=>{throw new Error(REFUSED);};
const unavailable=()=>{throw new Error(UNAVAILABLE);};
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const NOFOLLOW=constants.O_NOFOLLOW??0,NONBLOCK=constants.O_NONBLOCK??0,DIRECTORY=constants.O_DIRECTORY??0;
const READ_FLAGS=constants.O_RDONLY|NOFOLLOW|NONBLOCK;
const DIR_FLAGS=constants.O_RDONLY|NOFOLLOW|DIRECTORY;
const TEMP_FLAGS=constants.O_RDWR|constants.O_CREAT|constants.O_EXCL|NOFOLLOW;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const stamp=st=>[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs,st.nlink].map(String).join(':');
const rootDigest=(realPath,dev,ino,birthtimeNs)=>
  digest(JSON.stringify(['remcp-file-write-root-v1',realPath,dev,ino,birthtimeNs]));
const canonicalRoot=value=>typeof value==='string'&&value.length>1&&value.length<=4096&&
  path.isAbsolute(value)&&!value.includes('\0')&&!value.endsWith(path.sep)&&path.resolve(value)===value;
// Project bigint mtime nanoseconds to a JSON-safe integer (microseconds).
const projectMtimeNs=value=>{const projected=Number(value/1000n);
  if(!Number.isSafeInteger(projected)||projected<0)unavailable();return projected;};
export function captureWriteRoot(root){
  if(!canonicalRoot(root))unavailable();
  let real,before,after;
  try{real=realpathSync(root);}catch{unavailable();}
  if(real!==root)unavailable();
  try{
    before=lstatSync(root,{bigint:true});
    if(!before.isDirectory()||before.isSymbolicLink())unavailable();
    after=lstatSync(root,{bigint:true});
  }catch(error){if(error.message===UNAVAILABLE)throw error;unavailable();}
  if(!after.isDirectory()||after.isSymbolicLink()||after.dev!==before.dev||
    after.ino!==before.ino||after.birthtimeNs!==before.birthtimeNs)unavailable();
  const dev=String(before.dev),ino=String(before.ino),birthtimeNs=String(before.birthtimeNs);
  return Object.freeze({version:WRITE_ROOT_SNAPSHOT_VERSION,realPath:real,dev,ino,birthtimeNs,
    identity:rootDigest(real,dev,ino,birthtimeNs)});
}
export function assertWriteRoot(snapshot){
  if(!exact(snapshot,'version,realPath,dev,ino,birthtimeNs,identity')||
    snapshot.version!==WRITE_ROOT_SNAPSHOT_VERSION||!canonicalRoot(snapshot.realPath)||
    typeof snapshot.dev!=='string'||!/^[0-9]+$/.test(snapshot.dev)||
    typeof snapshot.ino!=='string'||!/^[0-9]+$/.test(snapshot.ino)||
    typeof snapshot.birthtimeNs!=='string'||!/^[0-9]+$/.test(snapshot.birthtimeNs)||
    !validDigest(snapshot.identity)||
    rootDigest(snapshot.realPath,snapshot.dev,snapshot.ino,snapshot.birthtimeNs)!==snapshot.identity)unavailable();
  let real,current;
  try{real=realpathSync(snapshot.realPath);current=lstatSync(snapshot.realPath,{bigint:true});}catch{unavailable();}
  if(real!==snapshot.realPath||!current.isDirectory()||current.isSymbolicLink()||
    String(current.dev)!==snapshot.dev||String(current.ino)!==snapshot.ino||
    String(current.birthtimeNs)!==snapshot.birthtimeNs)unavailable();
  return current;
}

function entryPath(parent,name){return `${parent.anchor??parent.parentDir}/${name}`;}
function closeFd(fd){if(fd!==null&&fd!==undefined)try{closeSync(fd);}catch{}}
function openParent(parentDir){
  let before,real;
  try{real=realpathSync(parentDir);before=lstatSync(parentDir,{bigint:true});}catch{unavailable();}
  if(real!==parentDir||!before.isDirectory()||before.isSymbolicLink())unavailable();
  let fd=null;
  try{
    fd=openSync(parentDir,DIR_FLAGS);
    const after=fstatSync(fd,{bigint:true});
    if(!after.isDirectory()||after.dev!==before.dev||after.ino!==before.ino||
      after.birthtimeNs!==before.birthtimeNs)unavailable();
    return {fd,parentDir,dev:String(after.dev),ino:String(after.ino),
      birthtimeNs:String(after.birthtimeNs),anchor:process.platform==='linux'?`/proc/self/fd/${fd}`:null};
  }catch(error){closeFd(fd);throw error.message===UNAVAILABLE?error:new Error(UNAVAILABLE);}
}
function assertParent(parent){
  if(!parent||parent.fd===null)unavailable();
  let real,current;
  try{real=realpathSync(parent.parentDir);current=lstatSync(parent.parentDir,{bigint:true});}catch{unavailable();}
  if(real!==parent.parentDir||!current.isDirectory()||current.isSymbolicLink()||
    String(current.dev)!==parent.dev||String(current.ino)!==parent.ino||
    String(current.birthtimeNs)!==parent.birthtimeNs)unavailable();
  const held=fstatSync(parent.fd,{bigint:true});
  if(!held.isDirectory()||String(held.dev)!==parent.dev||String(held.ino)!==parent.ino)unavailable();
}
function inspectLeaf(parent,leaf){
  let st;
  try{st=lstatSync(entryPath(parent,leaf),{bigint:true});}
  catch(error){if(error.code==='ENOENT')return null;unavailable();}
  if(st.isSymbolicLink()||!st.isFile()||st.nlink!==1n)unavailable();
  return st;
}
function readFd(fd){
  const before=fstatSync(fd,{bigint:true});
  if(!before.isFile()||before.nlink!==1n||before.size<0n||before.size>BigInt(FILE_WRITE_MAX_BYTES))unavailable();
  const size=Number(before.size),bytes=Buffer.alloc(size);
  let offset=0;
  while(offset<size){const count=readSync(fd,bytes,offset,size-offset,offset);if(count<1)unavailable();offset+=count;}
  const after=fstatSync(fd,{bigint:true});
  if(stamp(after)!==stamp(before))unavailable();
  return {info:after,sha256:digest(bytes)};
}
function hashEntry(parent,leaf,expected){
  const filePath=entryPath(parent,leaf);
  let before;
  try{before=lstatSync(filePath,{bigint:true});}catch{unavailable();}
  if(before.isSymbolicLink()||!before.isFile()||before.nlink!==1n||
    before.size<0n||before.size>BigInt(FILE_WRITE_MAX_BYTES))unavailable();
  if(expected&&(String(before.dev)!==expected.dev||String(before.ino)!==expected.ino))unavailable();
  let fd=null,result;
  try{
    fd=openSync(filePath,READ_FLAGS);
    const first=fstatSync(fd,{bigint:true});
    if(!first.isFile()||first.nlink!==1n||first.dev!==before.dev||first.ino!==before.ino||
      first.size!==before.size||first.mtimeNs!==before.mtimeNs)unavailable();
    result=readFd(fd);
    const after=lstatSync(filePath,{bigint:true});
    if(after.dev!==before.dev||after.ino!==before.ino||after.size!==before.size||
      after.mtimeNs!==before.mtimeNs||after.nlink!==1n)unavailable();
    return result;
  }catch(error){throw error.message===UNAVAILABLE?error:new Error(UNAVAILABLE);}
  finally{closeFd(fd);}
}
function currentVersion(parent,leaf){
  const before=inspectLeaf(parent,leaf);
  if(!before)return null;
  if(before.size>BigInt(FILE_WRITE_MAX_BYTES))unavailable();
  const {info,sha256}=hashEntry(parent,leaf,{dev:String(before.dev),ino:String(before.ino)});
  const size=Number(info.size);
  if(!Number.isSafeInteger(size)||size<0)unavailable();
  return {version:Object.freeze({size,mtimeNs:projectMtimeNs(info.mtimeNs),contentSha256:sha256}),info};
}
function prepareTarget(approvedRoot,relativePath){
  const parts=relativePath.split('/');
  let current=approvedRoot.realPath;
  for(const part of parts.slice(0,-1)){
    const next=`${current}/${part}`;
    let st;
    try{st=lstatSync(next,{bigint:true});}catch{unavailable();}
    if(!st.isDirectory()||st.isSymbolicLink()||realpathSync(next)!==next)unavailable();
    current=next;
  }
  const parent=openParent(current),leaf=parts[parts.length-1];
  try{inspectLeaf(parent,leaf);}catch(error){closeFd(parent.fd);throw error;}
  return {parent,leaf,targetPath:`${current}/${leaf}`};
}
function verifyTemp(session,totalBytes,contentSha256){
  if(session.fd===null)unavailable();
  const st=lstatSync(session.tempEntry,{bigint:true});
  if(st.isSymbolicLink()||!st.isFile()||st.nlink!==1n||String(st.dev)!==session.tempDev||
    String(st.ino)!==session.tempIno||st.size!==BigInt(totalBytes))unavailable();
  const {info,sha256}=readFd(session.fd);
  if((info.mode&0o777n)!==0o600n||info.nlink!==1n||String(info.dev)!==session.tempDev||
    String(info.ino)!==session.tempIno||info.size!==BigInt(totalBytes)||sha256!==contentSha256)unavailable();
  fsyncSync(session.fd);
}
const staleTempEligible=(st,{nowMs,minAgeMs,uid})=>{
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n||(st.mode&0o777n)!==0o600n||
    !Number.isSafeInteger(uid)||Number(st.uid)!==uid)return false;
  const mtimeMs=Number(st.mtimeNs/1000000n);
  return Number.isFinite(mtimeMs)&&nowMs-mtimeMs>=minAgeMs;
};
function sweepStaleDir(parent,depth,options,exclude,result){
  let names;try{names=readdirSync(parent.anchor??parent.parentDir);}catch{return;}
  for(const name of names.slice(0,4096)){
    const entry=entryPath(parent,name);let st;
    try{st=lstatSync(entry,{bigint:true});}catch{continue;}
    if(st.isDirectory()&&!st.isSymbolicLink()){
      if(depth>=8)continue;let fd=null;
      try{fd=openSync(entry,DIR_FLAGS);const held=fstatSync(fd,{bigint:true});
        if(held.isDirectory()&&held.dev===st.dev&&held.ino===st.ino)
          sweepStaleDir({fd,parentDir:entry,anchor:process.platform==='linux'?`/proc/self/fd/${fd}`:null},
            depth+1,options,exclude,result);
      }catch{}finally{closeFd(fd);}continue;
    }
    if(!STALE_TEMP_NAME.test(name)||exclude?.has(name)||!staleTempEligible(st,options))continue;
    let fd=null;
    try{fd=openSync(entry,READ_FLAGS);const held=fstatSync(fd,{bigint:true});
      if(!staleTempEligible(held,options)||held.dev!==st.dev||held.ino!==st.ino||
        held.size!==st.size||held.mtimeNs!==st.mtimeNs)continue;
      const again=lstatSync(entry,{bigint:true});
      if(again.dev!==st.dev||again.ino!==st.ino||again.nlink!==1n)continue;
      unlinkSync(entry);result.removed++;
    }catch{}finally{closeFd(fd);}
  }
}
// Remove only strict owner-private staging leftovers inside the approved root.
export function cleanupStaleWriteTemps(approvedRoot,{
  now=Date.now,staleTempAgeMs=STALE_WRITE_TEMP_AGE_MS,uid=process.getuid?.(),exclude,
}={}){
  let nowMs=now;try{if(typeof now==='function')nowMs=now();}catch{unavailable();}
  if(!Number.isSafeInteger(nowMs)||nowMs<0||!Number.isSafeInteger(staleTempAgeMs)||
    staleTempAgeMs<0||!Number.isSafeInteger(uid)||uid<0||
    (exclude!==undefined&&!(exclude instanceof Set)))unavailable();
  assertWriteRoot(approvedRoot);
  const root=openParent(approvedRoot.realPath),result={removed:0};
  try{sweepStaleDir(root,0,{nowMs,minAgeMs:staleTempAgeMs,uid},exclude,result);}
  finally{closeFd(root.fd);}
  return Object.freeze({removed:result.removed});
}
function durableReceiptsFor(receiptStore,receiptDirectory,clock){
  if(receiptStore!==undefined&&receiptDirectory!==undefined)unavailable();
  if(receiptStore!==undefined){if(!receiptStore||typeof receiptStore.get!=='function'||typeof receiptStore.record!=='function')unavailable();return receiptStore;}
  if(receiptDirectory===undefined)return null;
  try{return createDurableWriteReceiptStore({directory:receiptDirectory,now:clock});}catch{unavailable();}}
export function createFileWriteSessionManager({
  approvedRoot,grant,runtimeGeneration,now=Date.now,assertGrant,beforePublish,afterPublish,
  staleTempAgeMs=STALE_WRITE_TEMP_AGE_MS,uid=process.getuid?.(),receiptStore,receiptDirectory,
}={}){
  if(process.platform==='win32')unavailable();
  if(!validFileWriteGrant(grant))unavailable();
  assertWriteRoot(approvedRoot);
  if(typeof now!=='function'&&!Number.isSafeInteger(now))unavailable();
  if(now<0)unavailable();
  if(assertGrant!==undefined&&typeof assertGrant!=='function')unavailable();
  if(beforePublish!==undefined&&typeof beforePublish!=='function')unavailable();
  if(afterPublish!==undefined&&typeof afterPublish!=='function')unavailable();
  if(!Number.isSafeInteger(staleTempAgeMs)||staleTempAgeMs<0||!Number.isSafeInteger(uid)||uid<0)unavailable();
  const clock=typeof now==='function'?now:()=>now;
  const currentTime=()=>{try{return clock();}catch{return Number.NaN;}};
  const sessions=new Map(),ops=new Map(),uploadToOp=new Map();
  const receipts=createWriteReceiptStore();
  const durableReceipts=durableReceiptsFor(receiptStore,receiptDirectory,clock);
  function persistReceipt(receipt){
    if(durableReceipts){let saved;try{saved=durableReceipts.record(receipt);}catch{unavailable();}
      if(JSON.stringify(saved)!==JSON.stringify(receipt))unavailable();}
    return receipts.record(receipt);}
  const durableGet=opId=>{if(!durableReceipts)return null;try{return durableReceipts.get(opId);}catch{unavailable();}};
  cleanupStaleWriteTemps(approvedRoot,{now:clock,staleTempAgeMs,uid});
  const sweepStale=()=>cleanupStaleWriteTemps(approvedRoot,{now:clock,staleTempAgeMs,uid,
    exclude:new Set([...sessions.values()].map(session=>path.basename(session.tempEntry)))});
  const denialError=reason=>{const error=new Error(UNAVAILABLE);error.reason=reason;return error;};
  function grantReason(){
    if(!validFileWriteGrant(grant))return 'grant_invalid';
    if(grant.revoked!==false)return 'revoked';
    const time=currentTime();
    if(!Number.isSafeInteger(time)||time<0)return 'clock_invalid';
    if(grant.expiresAt<=time)return 'expired';
    if(!validDigest(approvedRoot.identity)||grant.rootIdentity!==approvedRoot.identity)return 'root_mismatch';
    if(!validRuntimeGeneration(runtimeGeneration)||grant.runtimeGeneration!==runtimeGeneration)return 'generation_mismatch';
    return 'grant_unavailable';
  }
  function authorityDenial(context){
    try{assertWriteRoot(approvedRoot);}catch{return 'root_unavailable';}
    if(assertGrant){
      try{
        if(assertGrant(Object.freeze({...context,rootIdentity:approvedRoot.identity,runtimeGeneration}))===false)
          return 'revocation_callback_denied';
      }catch{return 'revocation_callback_denied';}
    }
    try{assertWriteGrantUsable({grant,now:currentTime(),requiredRootIdentity:approvedRoot.identity,runtimeGeneration});}
    catch{return grantReason();}
    return null;
  }
  function cleanup(session){
    sessions.delete(session.uploadId);
    closeFd(session.fd);session.fd=null;
    if(session.tempEntry){
      try{unlinkSync(session.tempEntry);}catch(error){if(error.code!=='ENOENT'){/* best effort */}}
    }
    if(session.parent){closeFd(session.parent.fd);session.parent.fd=null;}
  }
  function finishCommitted(op,version){const receipt=persistReceipt(writeReceipt({opId:op.opId,status:'committed',version}));
    op.state='committed';op.result=receipt;return receipt;}
  function finishOutcome(op,status,extra){const receipt=persistReceipt(writeReceipt({opId:op.opId,status}));
    const result=Object.freeze({...receipt,...extra});op.state=status;op.result=result;return result;}
  function finishPrePublish(session,op,commitJson,outcome){
    cleanup(session);
    op.commitJson=commitJson;
    if(outcome.conflict)return finishOutcome(op,'conflict',{
      currentVersion:outcome.conflict.currentVersion,precondition:outcome.conflict.status});
    return finishOutcome(op,'denied',{reason:outcome.denied});
  }
  function checkBeforePublish(session,parsed){
    const denied=authorityDenial({action:'commit',opId:session.opId,uploadId:session.uploadId});
    if(denied)return {denied};
    try{assertParent(session.parent);}catch{return {denied:'directory_changed'};}
    let current;
    try{current=currentVersion(session.parent,session.leaf);}catch{return {denied:'target_unsafe'};}
    let evaluation;
    try{evaluation=evaluateWritePrecondition(current?current.version:null,parsed.precondition);}
    catch{refuse();}
    if(evaluation.status!=='ok')return {conflict:evaluation};
    try{verifyTemp(session,parsed.totalBytes,parsed.contentSha256);}
    catch{return {denied:'staging_invalid'};}
    return {current};
  }
  function begin(raw){
    const request=validateWriteBeginRequest(raw);
    const requestJson=JSON.stringify(request);
    const denied=authorityDenial({action:'begin',opId:request.opId});
    if(denied)unavailable();
    sweepStale();
    const existing=ops.get(request.opId);
    if(existing){
      if(existing.requestJson!==requestJson)throw new Error(IDEMPOTENCY);
      return existing.beginResult;
    }
    const persisted=durableGet(request.opId);if(persisted)return persisted;
    if(sessions.size>=FILE_WRITE_MAX_SESSIONS)unavailable();
    let prepared=null,fd=null,tempEntry=null;
    try{
      prepared=prepareTarget(approvedRoot,request.path);
      const uploadId=randomUUID();
      const tempName=`${FILE_WRITE_TEMP_PREFIX}${randomUUID()}.tmp`;
      tempEntry=entryPath(prepared.parent,tempName);
      fd=openSync(tempEntry,TEMP_FLAGS,0o600);
      fchmodSync(fd,0o600);
      const st=fstatSync(fd,{bigint:true});
      if(!st.isFile()||st.nlink!==1n||(st.mode&0o777n)!==0o600n)unavailable();
      const uploadState=createWriteUploadState(uploadId);
      const beginResult=Object.freeze({uploadId,maxBytes:FILE_WRITE_MAX_BYTES});
      sessions.set(uploadId,{uploadId,opId:request.opId,request,targetPath:prepared.targetPath,
        parent:prepared.parent,leaf:prepared.leaf,tempEntry,fd,uploadState,
        tempDev:String(st.dev),tempIno:String(st.ino)});
      uploadToOp.set(uploadId,request.opId);
      ops.set(request.opId,{opId:request.opId,requestJson,uploadId,state:'active',beginResult});
      return beginResult;
    }catch(error){
      closeFd(fd);
      if(tempEntry)try{unlinkSync(tempEntry);}catch{}
      if(prepared)closeFd(prepared.parent.fd);
      if(error.message===REFUSED||error.message===UNAVAILABLE)throw error;
      unavailable();
    }
  }
  function chunk(raw){
    const uploadId=isObject(raw)&&typeof raw.uploadId==='string'?raw.uploadId:null;
    const session=uploadId?sessions.get(uploadId):undefined;
    const denied=authorityDenial({action:'chunk',opId:session?.opId,uploadId});
    if(denied){
      if(session){cleanup(session);const op=ops.get(session.opId);if(op)finishOutcome(op,'denied',{reason:denied});}
      unavailable();
    }
    if(!session){
      validateWriteChunkRequest(raw);
      unavailable();
    }
    let parsed,next;
    try{
      parsed=validateWriteChunkRequest(raw,session.uploadState);
      next=applyWriteChunk(session.uploadState,raw);
    }catch(error){
      cleanup(session);
      const op=ops.get(session.opId);
      if(op&&op.state==='active')finishOutcome(op,'denied',{reason:'invalid_chunk'});
      throw error.message===REFUSED||error.message===UNAVAILABLE?error:new Error(REFUSED);
    }
    let bytes=null;
    try{
      const st=lstatSync(session.tempEntry,{bigint:true});
      if(st.isSymbolicLink()||!st.isFile()||st.nlink!==1n||String(st.dev)!==session.tempDev||
        String(st.ino)!==session.tempIno)unavailable();
      const before=fstatSync(session.fd,{bigint:true});
      if(!before.isFile()||before.nlink!==1n||(before.mode&0o777n)!==0o600n||
        String(before.dev)!==session.tempDev||String(before.ino)!==session.tempIno||
        before.size!==BigInt(parsed.offset))unavailable();
      bytes=Buffer.from(parsed.dataBase64,'base64');
      let written=0;
      while(written<bytes.length){
        const count=writeSync(session.fd,bytes,written,bytes.length-written,parsed.offset+written);
        if(count<1)unavailable();written+=count;
      }
      fsyncSync(session.fd);
      const after=fstatSync(session.fd,{bigint:true});
      if(after.size!==BigInt(next.totalBytes)||after.nlink!==1n)unavailable();
      session.uploadState=next;
      return Object.freeze({received:next.totalBytes});
    }catch(error){
      cleanup(session);
      const op=ops.get(session.opId);
      if(op&&op.state==='active')finishOutcome(op,'denied',{reason:'chunk_io_failed'});
      throw error.message===REFUSED||error.message===UNAVAILABLE?error:new Error(UNAVAILABLE);
    }
  }
  function publish(session,op,parsed,current){
    const parent=session.parent;
    const targetEntry=entryPath(parent,session.leaf);
    let published=false;
    try{
      if(current===null){
        try{linkSync(session.tempEntry,targetEntry);}
        catch(error){
          if(error.code!=='EEXIST'){
            cleanup(session);
            return finishOutcome(op,'denied',{reason:'publish_failed'});
          }
          let latest=null;
          try{latest=currentVersion(parent,session.leaf);}catch{}
          let evaluation;
          try{evaluation=evaluateWritePrecondition(latest?latest.version:null,parsed.precondition);}
          catch{evaluation={status:'conflict',currentVersion:latest?latest.version:null};}
          if(evaluation.status==='ok')evaluation={status:'conflict',currentVersion:latest?latest.version:null};
          cleanup(session);
          return finishOutcome(op,'conflict',{currentVersion:evaluation.currentVersion,precondition:evaluation.status});
        }
        published=true;
        unlinkSync(session.tempEntry);
      }else{
        renameSync(session.tempEntry,targetEntry);
        published=true;
      }
      if(afterPublish)afterPublish(Object.freeze({opId:op.opId,uploadId:session.uploadId,path:session.request.path}));
      fsyncSync(parent.fd);
      assertWriteRoot(approvedRoot);
      assertParent(parent);
      const {info,sha256}=hashEntry(parent,session.leaf,{dev:session.tempDev,ino:session.tempIno});
      if(info.size!==BigInt(parsed.totalBytes)||sha256!==parsed.contentSha256)unavailable();
      const canonical=lstatSync(session.targetPath,{bigint:true});
      if(canonical.isSymbolicLink()||!canonical.isFile()||canonical.nlink!==1n||
        String(canonical.dev)!==session.tempDev||String(canonical.ino)!==session.tempIno||
        canonical.size!==BigInt(parsed.totalBytes))unavailable();
      const version=Object.freeze({size:Number(info.size),mtimeNs:projectMtimeNs(info.mtimeNs),
        contentSha256:parsed.contentSha256});
      const receipt=finishCommitted(op,version);
      cleanup(session);
      return receipt;
    }catch(error){
      cleanup(session);
      if(published)return finishOutcome(op,'uncertain',{outcome:'outcome_unknown'});
      return finishOutcome(op,'denied',{reason:'publish_failed'});
    }
  }
  function commit(raw){
    if(!isObject(raw)||typeof raw.uploadId!=='string'||!uploadToOp.has(raw.uploadId)){
      validateWriteCommitRequest(raw);
      unavailable();
    }
    const opId=uploadToOp.get(raw.uploadId),op=ops.get(opId),session=sessions.get(raw.uploadId);
    if(!session){
      if(op.state==='aborted')return Object.freeze({...writeReceipt({opId:op.opId,status:'denied'}),reason:'aborted'});
      if(op.result){
        const canonical=validateWriteCommitRequest(raw);
        if(op.commitJson!==undefined&&JSON.stringify(canonical)!==op.commitJson)throw new Error(IDEMPOTENCY);
        return op.result;
      }
      validateWriteCommitRequest(raw);
      unavailable();
    }
    let parsed;
    try{parsed=validateWriteCommitRequest(raw,session.uploadState);}
    catch(error){
      cleanup(session);
      op.state='failed';
      throw error.message===REFUSED||error.message===UNAVAILABLE?error:new Error(REFUSED);
    }
    const commitJson=JSON.stringify(parsed);
    let check=checkBeforePublish(session,parsed);
    if(check.denied||check.conflict)return finishPrePublish(session,op,commitJson,check);
    if(beforePublish){
      try{beforePublish(Object.freeze({opId:op.opId,uploadId:session.uploadId,path:session.request.path}));}
      catch{return finishPrePublish(session,op,commitJson,{denied:'before_publish_failed'});}
      check=checkBeforePublish(session,parsed);
      if(check.denied||check.conflict)return finishPrePublish(session,op,commitJson,check);
    }
    op.commitJson=commitJson;
    return publish(session,op,parsed,check.current);
  }
  function abort(raw){
    const request=validateWriteAbortRequest(raw);
    const session=sessions.get(request.uploadId);
    if(session){
      const op=ops.get(session.opId);
      cleanup(session);
      const result=Object.freeze({status:'aborted',aborted:true,uploadId:request.uploadId});
      if(op&&op.state==='active'){op.state='aborted';op.result=result;op.commitJson=undefined;}
      return result;
    }
    const opId=uploadToOp.get(request.uploadId),op=opId?ops.get(opId):undefined;
    if(op&&op.state==='aborted'&&op.result)return op.result;
    return Object.freeze({status:'denied',reason:'session_unavailable'});
  }
  function close(){for(const session of [...sessions.values()])cleanup(session);
    try{cleanupStaleWriteTemps(approvedRoot,{now:clock,staleTempAgeMs,uid});}catch{}}
  function getReceipt(opId){return durableGet(opId)??receipts.get(opId);}
  return Object.freeze({begin,chunk,commit,abort,close,getReceipt});
}
