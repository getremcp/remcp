// Durable, owner-private write-receipt journal for experimental M3 #3348.
// Stores only canonical writeReceipt shapes (opId, status, optional version) as
// strict canonical JSON lines: no paths, content, tokens, secrets or metadata.
// Append-only with fsync; bounded by maxEntries/maxBytes, deterministically
// pruning oldest receipts via atomic temp-file+fsync+rename compaction. Any
// malformed line, duplicate opId, partial trailing line or unsafe path fails
// closed. Recovery requires owner inspection/repair of the local journal; valid
// receipts are never silently discarded. Default-off; no runtime imports this.
import {randomUUID} from 'node:crypto';
import {
  chmodSync,closeSync,constants,fchmodSync,fstatSync,fsyncSync,lstatSync,mkdirSync,openSync,
  readSync,renameSync,unlinkSync,writeSync,
} from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {validOpId,writeReceipt} from './e2ee-file-write-protocol.mjs';

export const WRITE_RECEIPTS_FILE='e2ee-files-write-receipts.jsonl';
export const WRITE_RECEIPT_MAX_LINE_BYTES=1024;
export const WRITE_RECEIPTS_DEFAULT_MAX_ENTRIES=1024;
export const WRITE_RECEIPTS_DEFAULT_MAX_BYTES=512*1024;
const MAX_ENTRIES_LIMIT=100000,MAX_BYTES_LIMIT=16*1024*1024;
const UNAVAILABLE='file_write_receipt_store_unavailable';
const REFUSED='file_write_protocol_refused';
const IDEMPOTENCY='file_write_idempotency_conflict';
const FULL='file_write_receipt_store_full';
const unavailable=()=>{throw new Error(UNAVAILABLE);};
const refuse=()=>{throw new Error(REFUSED);};
const NOFOLLOW=constants.O_NOFOLLOW??0,NONBLOCK=constants.O_NONBLOCK??0,DIRECTORY=constants.O_DIRECTORY??0;
const READ_FLAGS=constants.O_RDONLY|NOFOLLOW|NONBLOCK;
const APPEND_FLAGS=constants.O_WRONLY|constants.O_APPEND|NOFOLLOW;
const EXCL_FLAGS=constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|NOFOLLOW;
const DIR_FLAGS=constants.O_RDONLY|NOFOLLOW|DIRECTORY;
const closeFd=fd=>{if(fd!==null&&fd!==undefined)try{closeSync(fd);}catch{}};
const stamp=st=>[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs,st.nlink].map(String).join(':');
const decoder=new TextDecoder('utf-8',{fatal:true});
const ownerUid=process.getuid?.();
function checkOwnerMode(st,expectedMode){
  if(process.platform==='win32')return;
  if((st.mode&0o777n)!==BigInt(expectedMode))unavailable();
  if(!Number.isSafeInteger(ownerUid)||Number(st.uid)!==ownerUid)unavailable();
}
function privateDirStat(st){
  if(!st.isDirectory()||st.isSymbolicLink())unavailable();
  checkOwnerMode(st,0o700);
  return st;
}
function privateFileStat(st){
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n)unavailable();
  checkOwnerMode(st,0o600);
  return st;
}
function fsyncDir(directory){
  let fd=null;
  try{fd=openSync(directory,DIR_FLAGS);fsyncSync(fd);}
  catch{unavailable();}
  finally{closeFd(fd);}
}
function ensureDirectory(directory){
  if(typeof directory!=='string'||!path.isAbsolute(directory)||directory.length>4096||
    directory.includes('\0'))unavailable();
  let st;
  try{st=lstatSync(directory,{bigint:true});}
  catch(error){
    if(error.code!=='ENOENT')unavailable();
    try{mkdirSync(directory,{recursive:true,mode:0o700});chmodSync(directory,0o700);}
    catch{unavailable();}
    try{st=lstatSync(directory,{bigint:true});}catch{unavailable();}
  }
  privateDirStat(st);
  return st;
}
function assertDirectory(directory,identity){
  let st;
  try{st=lstatSync(directory,{bigint:true});}catch{unavailable();}
  privateDirStat(st);
  if(String(st.dev)!==identity.dev||String(st.ino)!==identity.ino||
    String(st.birthtimeNs)!==identity.birthtimeNs)unavailable();
}
function ensureJournal(directory){
  const dest=path.join(directory,WRITE_RECEIPTS_FILE);
  let st=null;
  try{st=lstatSync(dest,{bigint:true});}
  catch(error){if(error.code!=='ENOENT')unavailable();}
  if(!st){
    let fd=null;
    try{
      fd=openSync(dest,EXCL_FLAGS,0o600);
      fchmodSync(fd,0o600);
      fsyncSync(fd);
      fsyncDir(directory);
    }catch(error){
      if(error.code!=='EEXIST')unavailable();
    }finally{closeFd(fd);}
  }
  try{st=lstatSync(dest,{bigint:true});}catch{unavailable();}
  privateFileStat(st);
  return dest;
}
function readJournal(dest,maxEntries,maxBytes){
  let before;
  try{before=lstatSync(dest,{bigint:true});}catch{unavailable();}
  privateFileStat(before);
  if(before.size>BigInt(maxBytes))unavailable();
  const size=Number(before.size);
  let fd=null,data;
  try{
    fd=openSync(dest,READ_FLAGS);
    const held=fstatSync(fd,{bigint:true});
    if(stamp(held)!==stamp(before))unavailable();
    privateFileStat(held);
    data=Buffer.alloc(size);
    let offset=0;
    while(offset<size){
      const count=readSync(fd,data,offset,size-offset,offset);
      if(count<1)unavailable();
      offset+=count;
    }
    const after=fstatSync(fd,{bigint:true});
    if(stamp(after)!==stamp(before))unavailable();
  }catch(error){if(error.message===UNAVAILABLE)throw error;unavailable();}
  finally{closeFd(fd);}
  const entries=[],byOpId=new Map();
  if(data.length){
    if(data[data.length-1]!==10)unavailable();
    let text;
    try{text=decoder.decode(data);}catch{unavailable();}
    const lines=text.slice(0,-1).split('\n');
    if(lines.length>maxEntries)unavailable();
    for(const line of lines){
      if(!line||Buffer.byteLength(line,'utf8')>WRITE_RECEIPT_MAX_LINE_BYTES)unavailable();
      let parsed,receipt;
      try{parsed=JSON.parse(line);receipt=writeReceipt(parsed);}
      catch{unavailable();}
      if(JSON.stringify(receipt)!==line||byOpId.has(receipt.opId))unavailable();
      entries.push(receipt);
      byOpId.set(receipt.opId,receipt);
    }
  }
  return {entries,byOpId,bytes:data.length};
}
function appendLine(dest,line,expectedBytes,expectedStat){
  const bytes=Buffer.from(line+'\n','utf8');
  let fd=null;
  try{
    const before=lstatSync(dest,{bigint:true});
    privateFileStat(before);
    if(expectedStat&&(before.dev!==expectedStat.dev||before.ino!==expectedStat.ino))unavailable();
    if(before.size!==BigInt(expectedBytes))unavailable();
    fd=openSync(dest,APPEND_FLAGS);
    const held=fstatSync(fd,{bigint:true});
    if(stamp(held)!==stamp(before))unavailable();
    privateFileStat(held);
    let written=0;
    while(written<bytes.length){
      const count=writeSync(fd,bytes,written,bytes.length-written,null);
      if(count<1)unavailable();
      written+=count;
    }
    fsyncSync(fd);
  }catch(error){if(error.message===UNAVAILABLE)throw error;unavailable();}
  finally{closeFd(fd);}
  let after;
  try{after=lstatSync(dest,{bigint:true});}catch{unavailable();}
  privateFileStat(after);
  if(after.size!==BigInt(expectedBytes+bytes.length))unavailable();
}
function compactJournal(directory,dest,lines,loadedStat){
  const temporary=path.join(directory,'.remcp-write-receipts-'+randomUUID()+'.tmp');
  const payload=Buffer.from(lines.join('\n')+'\n','utf8');
  let fd=null;
  try{
    try{
      fd=openSync(temporary,EXCL_FLAGS,0o600);
      fchmodSync(fd,0o600);
      let written=0;
      while(written<payload.length){
        const count=writeSync(fd,payload,written,payload.length-written,null);
        if(count<1)unavailable();
        written+=count;
      }
      fsyncSync(fd);
    }finally{closeFd(fd);}
    const temporaryStat=lstatSync(temporary,{bigint:true});
    privateFileStat(temporaryStat);
    const current=lstatSync(dest,{bigint:true});
    privateFileStat(current);
    if(loadedStat&&(current.dev!==loadedStat.dev||current.ino!==loadedStat.ino))unavailable();
    renameSync(temporary,dest);
    fsyncDir(directory);
    const after=lstatSync(dest,{bigint:true});
    privateFileStat(after);
    if(after.size!==BigInt(payload.length))unavailable();
  }catch(error){
    if(error.message===UNAVAILABLE)throw error;
    unavailable();
  }finally{
    try{unlinkSync(temporary);}catch(error){if(error.code!=='ENOENT'){/* best effort */}}
  }
}

export function createDurableWriteReceiptStore({
  directory,maxEntries=WRITE_RECEIPTS_DEFAULT_MAX_ENTRIES,
  maxBytes=WRITE_RECEIPTS_DEFAULT_MAX_BYTES,now=Date.now,
}={}){
  if(!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>MAX_ENTRIES_LIMIT||
    !Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_BYTES_LIMIT)unavailable();
  let nowMs=now;try{if(typeof now==='function')nowMs=now();}catch{unavailable();}
  if(!Number.isSafeInteger(nowMs)||nowMs<0)unavailable();
  void nowMs;
  const dirStat=ensureDirectory(directory);
  const identity={dev:String(dirStat.dev),ino:String(dirStat.ino),birthtimeNs:String(dirStat.birthtimeNs)};
  const dest=ensureJournal(directory);
  assertDirectory(directory,identity);
  readJournal(dest,maxEntries,maxBytes);
  let closed=false;
  const load=()=>{if(closed)unavailable();assertDirectory(directory,identity);return readJournal(dest,maxEntries,maxBytes);};
  function record(input){
    if(closed)unavailable();
    let receipt;
    try{receipt=writeReceipt(input);}catch{refuse();}
    const line=JSON.stringify(receipt);
    if(Buffer.byteLength(line,'utf8')>WRITE_RECEIPT_MAX_LINE_BYTES)throw new Error(FULL);
    assertDirectory(directory,identity);
    let loaded,loadedStat;
    try{loaded=readJournal(dest,maxEntries,maxBytes);loadedStat=lstatSync(dest,{bigint:true});}
    catch{unavailable();}
    const existing=loaded.byOpId.get(receipt.opId);
    if(existing){
      if(JSON.stringify(existing)!==JSON.stringify(receipt))throw new Error(IDEMPOTENCY);
      return existing;
    }
    const lineBytes=Buffer.byteLength(line+'\n','utf8');
    if(lineBytes>maxBytes)throw new Error(FULL);
    const retained=loaded.entries.slice();
    let bytes=loaded.bytes;
    while(retained.length+1>maxEntries||bytes+lineBytes>maxBytes){
      const removed=retained.shift();
      if(!removed){unavailable();}
      bytes-=Buffer.byteLength(JSON.stringify(removed)+'\n','utf8');
    }
    if(retained.length===loaded.entries.length)appendLine(dest,line,loaded.bytes,loadedStat);
    else compactJournal(directory,dest,[...retained,receipt].map(JSON.stringify),loadedStat);
    return receipt;
  }
  function get(opId){
    if(!validOpId(opId))refuse();
    return load().byOpId.get(opId)??null;
  }
  function list({limit}={}){
    const loaded=load();
    if(limit===undefined)return Object.freeze([...loaded.entries]);
    if(!Number.isSafeInteger(limit)||limit<1||limit>maxEntries)refuse();
    return Object.freeze(loaded.entries.slice(-limit));
  }
  function close(){closed=true;}
  return Object.freeze({
    record,get,list,close,
    get size(){return load().entries.length;},
  });
}
