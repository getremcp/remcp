// M3 versioned write protocol/policy primitives for #3348.
// Pure, non-enabled groundwork: nothing in the runtime imports or advertises
// these helpers yet, no live route or tool is registered and no write grant can
// be issued. Completed writes are never rolled back; for an uncertain outcome
// only the persisted receipt proves whether the final atomic replace happened.
import {createHash} from 'node:crypto';
import {exact,validComponent,validDigest,validGrantId} from './cli/windows-file-read/contract.mjs';

export const FILE_WRITE_MODE='files-write';
export const FILE_WRITE_PROTOCOL_TOOLS=Object.freeze([
  'files_write_begin','files_write_chunk','files_write_commit','files_write_abort',
]);
export const FILE_WRITE_DIRECT_TOOL='files_write';
export const FILE_WRITE_TOOLS=Object.freeze([...FILE_WRITE_PROTOCOL_TOOLS,FILE_WRITE_DIRECT_TOOL]);
export const FILE_WRITE_MAX_BYTES=8*1024*1024;
export const FILE_WRITE_MAX_CHUNK_BYTES=256*1024;
export const FILE_WRITE_MAX_OP_ID=36;
export const FILE_WRITE_MAX_UPLOAD_ID=128;
export const FILE_WRITE_MIN_UPLOAD_ID=16;
export const FILE_WRITE_MAX_PATH=300;
export const FILE_WRITE_MAX_TITLE=200;
export const FILE_WRITE_MAX_CHUNK_BASE64=Math.ceil(FILE_WRITE_MAX_CHUNK_BYTES/3)*4;
export const WRITE_OUTCOME_POLICY=Object.freeze({
  completedWritesAreNeverRolledBack:true,
  uncertainRequiresSameOpIdReceipt:true,
});

const REFUSED='file_write_protocol_refused';
const UNAVAILABLE='file_write_scope_unavailable';
const IDEMPOTENCY='file_write_idempotency_conflict';
const refuse=()=>{throw new Error(REFUSED);};
const unavailable=()=>{throw new Error(UNAVAILABLE);};
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const hasExactKeys=(value,required,optional=[])=>{
  if(!isObject(value))return false;
  const allowed=new Set([...required,...optional]);
  return required.every(key=>Object.hasOwn(value,key))&&
    Object.keys(value).every(key=>allowed.has(key));
};
const quiet=check=>(...args)=>{try{check(...args);return true;}catch{return false;}};

export const isFileWriteMode=mode=>mode===FILE_WRITE_MODE;

// Canonical UUIDs use the same lowercase hyphenated shape as local grant ids.
export const validOpId=value=>validGrantId(value);
export const isCanonicalUuid=validOpId;
const uploadIdPattern=/^[A-Za-z0-9_-]+$/;
export const validUploadId=value=>typeof value==='string'&&
  value.length>=FILE_WRITE_MIN_UPLOAD_ID&&value.length<=FILE_WRITE_MAX_UPLOAD_ID&&
  uploadIdPattern.test(value);
const rootIdPattern=/^[A-Za-z0-9._-]+$/;
export const validRootId=value=>typeof value==='string'&&value.length>=1&&value.length<=128&&
  value!=='.'&&value!=='..'&&rootIdPattern.test(value);
export const validRuntimeGeneration=value=>(
  typeof value==='string'&&value.length>=1&&value.length<=128&&/^[A-Za-z0-9._:-]+$/.test(value)
)||Number.isSafeInteger(value)&&value>=0;

// Write mode/catalog validation. A write grant is a separate scope: it never
// derives from a read grant and its tool list is a non-empty unique subset of
// the write protocol tools only.
export function validFileWriteTools(tools){
  return Array.isArray(tools)&&tools.length>=1&&tools.length<=FILE_WRITE_TOOLS.length&&
    tools.every(name=>typeof name==='string'&&FILE_WRITE_TOOLS.includes(name))&&
    new Set(tools).size===tools.length;
}
export function validFileWriteGrant(grant){
  if(!isObject(grant))return false;
  const allowed=new Set(['mode','tools','rootIdentity','runtimeGeneration','expiresAt','revoked','fileGrantId']);
  if(Object.keys(grant).some(key=>!allowed.has(key)))return false;
  if(grant.mode!==FILE_WRITE_MODE||!validFileWriteTools(grant.tools)||
    !validDigest(grant.rootIdentity)||!validRuntimeGeneration(grant.runtimeGeneration)||
    !Number.isSafeInteger(grant.expiresAt)||grant.expiresAt<0||typeof grant.revoked!=='boolean')return false;
  if(Object.hasOwn(grant,'fileGrantId')&&!validGrantId(grant.fileGrantId))return false;
  return true;
}
function catalogToolNames(catalog){
  if(!isObject(catalog)||catalog.mode!==FILE_WRITE_MODE||!Array.isArray(catalog.tools))return null;
  const names=[];
  for(const entry of catalog.tools){
    let name,annotations;
    if(typeof entry==='string')name=entry;
    else if(isObject(entry)&&typeof entry.name==='string'){
      name=entry.name;annotations=entry.annotations;
    }else return null;
    if(!FILE_WRITE_TOOLS.includes(name))return null;
    if(annotations!==undefined&&(!isObject(annotations)||annotations.readOnlyHint===true))return null;
    names.push(name);
  }
  if(names.length<1||names.length>FILE_WRITE_TOOLS.length||new Set(names).size!==names.length)return null;
  return Object.freeze(names);
}
export const validFileWriteCatalog=catalog=>catalogToolNames(catalog)!==null;
export function assertFileWriteCatalog(catalog){
  const names=catalogToolNames(catalog);
  if(!names)unavailable();
  return names;
}

// Paths are canonical relative paths using '/' separators. Backslashes,
// absolute/UNC/device forms, traversal, ADS, reserved devices and case-fold
// aliases are rejected before any native open. validComponent already rejects
// separators, ':', controls, non-ASCII and trailing dot/space; the wrapper also
// closes reserved names with spaces before an extension (e.g. "CON .txt").
const reservedWindowsName=/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
function validWriteComponent(part){
  if(typeof part!=='string'||part.length<1||part.length>120||!validComponent(part))return false;
  const base=part.split('.')[0].replace(/ +$/,'');
  return !reservedWindowsName.test(base);
}
export function validWritePath(value){
  if(typeof value!=='string'||value.length<1||value.length>FILE_WRITE_MAX_PATH)return false;
  if(/[^\x20-\x7e]/.test(value)||/[\\:]/.test(value))return false;
  if(value.startsWith('/')||value.endsWith('/'))return false;
  const parts=value.split('/');
  if(!parts.every(validWriteComponent))return false;
  const seen=new Map();
  for(const part of parts){
    const folded=part.toLowerCase();
    if(seen.has(folded)&&seen.get(folded)!==part)return false;
    if(!seen.has(folded))seen.set(folded,part);
  }
  return true;
}
const unsafeTitle=/[\p{Cc}\p{Cs}\p{Bidi_Control}\ufffd]/u;
export const validWriteTitle=value=>typeof value==='string'&&value.length>=1&&
  value.length<=FILE_WRITE_MAX_TITLE&&value.trim().length>0&&!unsafeTitle.test(value);

// Versions and preconditions are strict JSON shapes with no extra keys.
export function canonicalWriteVersion(version){
  if(!exact(version,'size,mtimeNs,contentSha256'))refuse();
  if(!Number.isSafeInteger(version.size)||version.size<0)refuse();
  if(!Number.isSafeInteger(version.mtimeNs)||version.mtimeNs<0)refuse();
  if(!validDigest(version.contentSha256))refuse();
  return Object.freeze({size:version.size,mtimeNs:version.mtimeNs,contentSha256:version.contentSha256});
}
export const validWriteVersion=quiet(canonicalWriteVersion);
export function canonicalWritePrecondition(precondition){
  if(exact(precondition,'mustNotExist')){
    if(precondition.mustNotExist!==true)refuse();
    return Object.freeze({mustNotExist:true});
  }
  if(exact(precondition,'version')){
    return Object.freeze({version:canonicalWriteVersion(precondition.version)});
  }
  refuse();
}
export const validWritePrecondition=quiet(canonicalWritePrecondition);

// Returns ok, conflict (current metadata only, never content) or
// mustNotExistFailed. null currentVersion means the target is absent.
export function evaluateWritePrecondition(currentVersion,precondition){
  const pre=canonicalWritePrecondition(precondition);
  const current=currentVersion===null?null:canonicalWriteVersion(currentVersion);
  if(Object.hasOwn(pre,'mustNotExist')){
    if(current===null)return Object.freeze({status:'ok'});
    return Object.freeze({status:'mustNotExistFailed',currentVersion:current});
  }
  if(current===null)return Object.freeze({status:'conflict',currentVersion:null});
  const expected=pre.version;
  if(current.size===expected.size&&current.mtimeNs===expected.mtimeNs&&
    current.contentSha256===expected.contentSha256)return Object.freeze({status:'ok'});
  return Object.freeze({status:'conflict',currentVersion:current});
}

// Request validators. Every validator rejects unknown/extra keys.
export function validateWriteBeginRequest(value){
  if(!hasExactKeys(value,['opId','rootId','path','precondition'],['title']))refuse();
  if(!validOpId(value.opId)||!validRootId(value.rootId)||!validWritePath(value.path))refuse();
  const precondition=canonicalWritePrecondition(value.precondition);
  if(Object.hasOwn(value,'title')&&!validWriteTitle(value.title))refuse();
  const result={opId:value.opId,rootId:value.rootId,path:value.path,precondition};
  if(Object.hasOwn(value,'title'))result.title=value.title;
  return Object.freeze(result);
}
export const validWriteBeginRequest=quiet(validateWriteBeginRequest);

function chunkBytes(dataBase64){
  if(typeof dataBase64!=='string'||dataBase64.length<4||
    dataBase64.length>FILE_WRITE_MAX_CHUNK_BASE64)return -1;
  if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(dataBase64))return -1;
  const bytes=Buffer.from(dataBase64,'base64');
  if(bytes.length<1||bytes.length>FILE_WRITE_MAX_CHUNK_BYTES||
    bytes.toString('base64')!==dataBase64)return -1;
  return bytes.length;
}
export const validWriteChunkBase64=value=>chunkBytes(value)>0;
export function createWriteUploadState(uploadId){
  if(!validUploadId(uploadId))refuse();
  return Object.freeze({uploadId,offset:0,totalBytes:0,chunks:Object.freeze([])});
}
function validUploadState(state){
  if(!exact(state,'uploadId,offset,totalBytes,chunks')||!validUploadId(state.uploadId)||
    !Number.isSafeInteger(state.offset)||state.offset<0||state.offset>FILE_WRITE_MAX_BYTES||
    !Number.isSafeInteger(state.totalBytes)||state.totalBytes<0||state.totalBytes>FILE_WRITE_MAX_BYTES||
    state.offset!==state.totalBytes||!Array.isArray(state.chunks)||state.chunks.length>FILE_WRITE_MAX_BYTES)return false;
  let total=0;
  for(const chunk of state.chunks){
    const size=chunkBytes(chunk);
    if(size<1||total>FILE_WRITE_MAX_BYTES-size)return false;
    total+=size;
  }
  return total===state.totalBytes;
}
// Chunks must start at offset 0 and be strictly sequential. When state is
// omitted the request must begin at offset 0; with state, duplicates,
// reordering, upload mismatch and total overflow all fail closed.
export function validateWriteChunkRequest(value,state){
  if(!exact(value,'uploadId,offset,dataBase64')||!validUploadId(value.uploadId))refuse();
  if(!Number.isSafeInteger(value.offset)||value.offset<0||value.offset>FILE_WRITE_MAX_BYTES)refuse();
  const bytes=chunkBytes(value.dataBase64);
  if(bytes<1)refuse();
  if(state===undefined){
    if(value.offset!==0||bytes>FILE_WRITE_MAX_BYTES)refuse();
  }else{
    if(!validUploadState(state)||state.uploadId!==value.uploadId)refuse();
    if(value.offset!==state.offset)refuse();
    if(state.totalBytes>FILE_WRITE_MAX_BYTES-bytes)refuse();
  }
  return Object.freeze({uploadId:value.uploadId,offset:value.offset,dataBase64:value.dataBase64,bytes});
}
export const validWriteChunkRequest=quiet(validateWriteChunkRequest);
export function applyWriteChunk(state,value){
  if(!validUploadState(state))refuse();
  const request=validateWriteChunkRequest(value,state);
  const next=state.totalBytes+request.bytes;
  if(next>FILE_WRITE_MAX_BYTES)refuse();
  return Object.freeze({uploadId:state.uploadId,offset:next,totalBytes:next,
    chunks:Object.freeze([...state.chunks,request.dataBase64])});
}
// With upload state, verifies declared totalBytes, SHA-256 and byte sum of all
// staged chunks before commit may proceed.
export function validateWriteCommitRequest(value,state){
  if(!exact(value,'uploadId,contentSha256,totalBytes,precondition'))refuse();
  if(!validUploadId(value.uploadId)||!validDigest(value.contentSha256))refuse();
  if(!Number.isSafeInteger(value.totalBytes)||value.totalBytes<0||
    value.totalBytes>FILE_WRITE_MAX_BYTES)refuse();
  const precondition=canonicalWritePrecondition(value.precondition);
  if(state!==undefined){
    if(!validUploadState(state)||state.uploadId!==value.uploadId||
      state.totalBytes!==value.totalBytes||state.offset!==value.totalBytes)refuse();
    const hash=createHash('sha256');let total=0;
    for(const chunk of state.chunks){
      const size=chunkBytes(chunk);
      if(size<1||total>FILE_WRITE_MAX_BYTES-size)refuse();
      total+=size;
      hash.update(Buffer.from(chunk,'base64'));
    }
    if(total!==value.totalBytes||hash.digest('hex')!==value.contentSha256)refuse();
  }
  return Object.freeze({uploadId:value.uploadId,contentSha256:value.contentSha256,
    totalBytes:value.totalBytes,precondition});
}
export const validWriteCommitRequest=quiet(validateWriteCommitRequest);
export function validateWriteAbortRequest(value){
  if(!exact(value,'uploadId')||!validUploadId(value.uploadId))refuse();
  return Object.freeze({uploadId:value.uploadId});
}
export const validWriteAbortRequest=quiet(validateWriteAbortRequest);

// Idempotency/receipt model. Same opId always resolves to the same canonical
// receipt; a conflicting reuse throws instead of performing a second write.
const RECEIPT_STATUSES=Object.freeze(['committed','conflict','denied','uncertain']);
export function writeReceipt(input){
  if(!isObject(input))refuse();
  if(Object.keys(input).some(key=>!['opId','status','version'].includes(key)))refuse();
  if(!validOpId(input.opId)||!RECEIPT_STATUSES.includes(input.status))refuse();
  if(input.status==='committed'){
    const version=canonicalWriteVersion(input.version);
    return Object.freeze({opId:input.opId,status:'committed',version});
  }
  if(Object.hasOwn(input,'version'))refuse();
  return Object.freeze({opId:input.opId,status:input.status});
}
export function createWriteReceiptStore(){
  const receipts=new Map();
  return Object.freeze({
    record(input){
      const receipt=writeReceipt(input);
      const existing=receipts.get(receipt.opId);
      if(existing){
        if(JSON.stringify(existing)!==JSON.stringify(receipt))throw new Error(IDEMPOTENCY);
        return existing;
      }
      receipts.set(receipt.opId,receipt);
      return receipt;
    },
    get(opId){
      if(!validOpId(opId))refuse();
      return receipts.get(opId)??null;
    },
  });
}
// Outcome classification never claims a rollback. For 'uncertain' the commit
// may already have replaced the target, so the caller must retry the same opId
// to recover the persisted receipt instead of assuming the old file survived.
export function classifyWriteOutcome(outcome){
  const status=isObject(outcome)?outcome.status:undefined;
  if(status==='committed')return Object.freeze({status:'committed',committed:true,
    mayHaveCommitted:true,next:'read-receipt',freshPreconditionRequired:false});
  if(status==='conflict')return Object.freeze({status:'conflict',committed:false,
    mayHaveCommitted:false,next:'reload-and-reissue',freshPreconditionRequired:true});
  if(status==='denied')return Object.freeze({status:'denied',committed:false,
    mayHaveCommitted:false,next:'stop',freshPreconditionRequired:false});
  if(status==='uncertain')return Object.freeze({status:'uncertain',committed:null,
    mayHaveCommitted:true,next:'retry-same-op-id',freshPreconditionRequired:false});
  refuse();
}

// Revocation fence: checked before dispatch and before commit. Expiry is
// exclusive; revoked, malformed, mode/root/generation mismatches fail closed.
export function assertWriteGrantUsable({grant,now,requiredRootIdentity,runtimeGeneration}={}){
  if(!validFileWriteGrant(grant)||grant.revoked!==false)unavailable();
  if(!Number.isSafeInteger(now)||now<0)unavailable();
  if(grant.expiresAt<=now)unavailable();
  if(!validDigest(requiredRootIdentity)||grant.rootIdentity!==requiredRootIdentity)unavailable();
  if(!validRuntimeGeneration(runtimeGeneration)||grant.runtimeGeneration!==runtimeGeneration)unavailable();
  return true;
}
