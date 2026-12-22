// Non-enabled, experimental dispatch adapter for #3348 M3.
// Maps already-decrypted HPKE write tool-call arguments to write-session calls
// with strict preflight checks before any session method is invoked. There is
// no route registration, no tool registry/catalog exposure, no agent dispatch
// wiring and no CLI command; nothing in the runtime imports this module and no
// write capability is enabled. Errors map to fixed bounded codes and never echo
// paths, inputs or underlying exception text.
import path from 'node:path';
import {exact,validDigest} from './cli/windows-file-read/contract.mjs';
import {
  FILE_WRITE_MAX_BYTES,FILE_WRITE_MAX_CHUNK_BASE64,FILE_WRITE_MAX_PATH,FILE_WRITE_MAX_TITLE,
  FILE_WRITE_MODE,FILE_WRITE_PROTOCOL_TOOLS,validFileWriteTools,validOpId,validRuntimeGeneration,
  validUploadId,validWriteChunkBase64,validWriteVersion,validateWriteAbortRequest,
  validateWriteBeginRequest,validateWriteCommitRequest,writeReceipt,
} from './e2ee-file-write-protocol.mjs';

export const FILE_WRITE_CAPABILITY=FILE_WRITE_MODE;
export const WRITE_DISPATCH_CODES=Object.freeze({
  CAPABILITY_REQUIRED:'capability_required',
  TOOL_NOT_ALLOWED:'tool_not_allowed',
  INVALID_ARGUMENTS:'invalid_arguments',
  PAYLOAD_TOO_LARGE:'payload_too_large',
  POLICY_DENIED:'policy_denied',
  POLICY_DISABLED:'policy_disabled',
  POLICY_REVISION_EXPIRED:'policy_revision_expired',
  PEER_DENIED:'peer_denied',
  ROOT_MISMATCH:'root_mismatch',
  SCOPE_UNAVAILABLE:'scope_unavailable',
  PROTOCOL_REFUSED:'protocol_refused',
  IDEMPOTENCY_CONFLICT:'idempotency_conflict',
  INVALID_RESULT:'invalid_result',
  WRITE_FAILED:'write_failed',
});
const CODES=WRITE_DISPATCH_CODES;
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const fail=code=>Object.freeze({ok:false,code});
const boundedToken=value=>typeof value==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(value);
const validRoot=value=>typeof value==='string'&&value.length>1&&value.length<=4096&&
  path.isAbsolute(value)&&path.resolve(value)===value&&!value.includes('\0');

function validInjection(injected){
  if(!isObject(injected))return false;
  const manager=injected.sessionManager;
  if(!isObject(manager)||!FILE_WRITE_PROTOCOL_TOOLS.every(name=>typeof manager[
    {files_write_begin:'begin',files_write_chunk:'chunk',files_write_commit:'commit',files_write_abort:'abort'}[name]
  ]==='function'))return false;
  if(typeof injected.peerFingerprint!=='string'||!validDigest(injected.peerFingerprint))return false;
  if(!validRoot(injected.root))return false;
  if(!validDigest(injected.expectedRootIdentity))return false;
  if(!Number.isSafeInteger(injected.now)||injected.now<0)return false;
  if(injected.runtimeGeneration!==undefined&&!validRuntimeGeneration(injected.runtimeGeneration))return false;
  return true;
}
function policyReasonCode(reason){
  if(['revoked','browser_not_allowed','remember_disabled','invalid_fingerprint'].includes(reason))
    return CODES.PEER_DENIED;
  if(['disabled','not_configured'].includes(reason))return CODES.POLICY_DISABLED;
  if(reason==='root_mismatch')return CODES.ROOT_MISMATCH;
  if(reason==='revision_expired')return CODES.POLICY_REVISION_EXPIRED;
  if(['policy_unavailable','invalid_runtime_generation'].includes(reason))return CODES.SCOPE_UNAVAILABLE;
  return CODES.POLICY_DENIED;
}
// Accepts a writePolicyDecision result or a raw configured policy object from
// readWritePolicy. Denied/revoked decisions are rejected before session use.
function checkPolicy(policy,{peerFingerprint,root,expectedRootIdentity}){
  if(!isObject(policy))return CODES.POLICY_DENIED;
  if(policy.configured===false)return CODES.POLICY_DISABLED;
  if(policy.allowed===false)return policyReasonCode(policy.reason);
  if(policy.allowed!==true){
    if(policy.configured!==true)return CODES.POLICY_DENIED;
    if(policy.enabled!==true)return CODES.POLICY_DISABLED;
    if(policy.rememberBrowser!==true)return CODES.PEER_DENIED;
    if(!Array.isArray(policy.allowedBrowsers)||!policy.allowedBrowsers.includes(peerFingerprint))
      return CODES.PEER_DENIED;
    if(policy.allowedBrowsers.length>256||new Set(policy.allowedBrowsers).size!==policy.allowedBrowsers.length||
      policy.allowedBrowsers.some(fp=>typeof fp!=='string'||!validDigest(fp)))return CODES.SCOPE_UNAVAILABLE;
  }
  if(policy.mode!==FILE_WRITE_MODE||!validFileWriteTools(policy.tools)||!validDigest(policy.rootIdentity)||
    !Number.isSafeInteger(policy.revision)||policy.revision<1||!validRoot(policy.root))
    return CODES.SCOPE_UNAVAILABLE;
  if(policy.root!==root||policy.rootIdentity!==expectedRootIdentity)return CODES.ROOT_MISMATCH;
  if(policy.peerFingerprint!==undefined&&policy.peerFingerprint!==peerFingerprint)return CODES.PEER_DENIED;
  return null;
}

function preflightArguments(name,args){
  if(!isObject(args))return {code:CODES.INVALID_ARGUMENTS};
  if(name==='files_write_begin'){
    if((typeof args.path==='string'&&args.path.length>FILE_WRITE_MAX_PATH)||
      (typeof args.title==='string'&&args.title.length>FILE_WRITE_MAX_TITLE))
      return {code:CODES.PAYLOAD_TOO_LARGE};
    try{return {value:validateWriteBeginRequest(args)};}
    catch{return {code:CODES.INVALID_ARGUMENTS};}
  }
  if(name==='files_write_chunk'){
    if(!exact(args,'uploadId,offset,dataBase64'))return {code:CODES.INVALID_ARGUMENTS};
    if(!validUploadId(args.uploadId)||!Number.isSafeInteger(args.offset)||args.offset<0)
      return {code:CODES.INVALID_ARGUMENTS};
    if(args.offset>FILE_WRITE_MAX_BYTES)return {code:CODES.PAYLOAD_TOO_LARGE};
    if(typeof args.dataBase64!=='string')return {code:CODES.INVALID_ARGUMENTS};
    if(args.dataBase64.length>FILE_WRITE_MAX_CHUNK_BASE64)return {code:CODES.PAYLOAD_TOO_LARGE};
    if(!validWriteChunkBase64(args.dataBase64))return {code:CODES.INVALID_ARGUMENTS};
    const bytes=Buffer.from(args.dataBase64,'base64').length;
    if(args.offset>FILE_WRITE_MAX_BYTES-bytes)return {code:CODES.PAYLOAD_TOO_LARGE};
    return {value:Object.freeze({uploadId:args.uploadId,offset:args.offset,dataBase64:args.dataBase64})};
  }
  if(name==='files_write_commit'){
    if(typeof args.totalBytes==='number'&&args.totalBytes>FILE_WRITE_MAX_BYTES)
      return {code:CODES.PAYLOAD_TOO_LARGE};
    try{return {value:validateWriteCommitRequest(args)};}
    catch{return {code:CODES.INVALID_ARGUMENTS};}
  }
  if(name==='files_write_abort'){
    try{return {value:validateWriteAbortRequest(args)};}
    catch{return {code:CODES.INVALID_ARGUMENTS};}
  }
  return {code:CODES.TOOL_NOT_ALLOWED};
}
const onlyKeys=(value,keys)=>Object.keys(value).every(key=>keys.includes(key));
function validBaseReceipt(result,status){
  if(!isObject(result)||!validOpId(result.opId)||result.status!==status)return false;
  try{const base=writeReceipt({opId:result.opId,status});return base.opId===result.opId&&base.status===status;}
  catch{return false;}
}
function validCommitResult(result){
  if(!isObject(result)||!validOpId(result.opId))return false;
  if(result.status==='committed'){
    try{
      const receipt=writeReceipt({opId:result.opId,status:'committed',version:result.version});
      return JSON.stringify(receipt)===JSON.stringify(result);
    }catch{return false;}
  }
  if(result.status==='conflict'){
    if(!validBaseReceipt(result,'conflict')||!Object.hasOwn(result,'currentVersion'))return false;
    if(result.currentVersion!==null&&!validWriteVersion(result.currentVersion))return false;
    if(result.precondition!=='conflict'&&result.precondition!=='mustNotExistFailed')return false;
    return onlyKeys(result,['opId','status','currentVersion','precondition']);
  }
  if(result.status==='denied'){
    if(!validBaseReceipt(result,'denied')||!boundedToken(result.reason))return false;
    return onlyKeys(result,['opId','status','reason']);
  }
  if(result.status==='uncertain'){
    if(!validBaseReceipt(result,'uncertain')||result.outcome!=='outcome_unknown')return false;
    return onlyKeys(result,['opId','status','outcome']);
  }
  return false;
}
function validResult(name,args,result){
  if(!isObject(result))return false;
  if(name==='files_write_begin')
    return exact(result,'uploadId,maxBytes')&&validUploadId(result.uploadId)&&result.maxBytes===FILE_WRITE_MAX_BYTES;
  if(name==='files_write_chunk')
    return exact(result,'received')&&Number.isSafeInteger(result.received)&&
      result.received>=1&&result.received<=FILE_WRITE_MAX_BYTES;
  if(name==='files_write_commit')return validCommitResult(result);
  if(name==='files_write_abort'){
    if(result.status==='aborted')
      return exact(result,'status,aborted,uploadId')&&result.aborted===true&&
        result.uploadId===args.uploadId&&validUploadId(result.uploadId);
    if(result.status==='denied')return exact(result,'status,reason')&&boundedToken(result.reason);
    return false;
  }
  return false;
}
function sessionErrorCode(error){
  const message=isObject(error)&&typeof error.message==='string'?error.message:'';
  if(message==='file_write_protocol_refused')return CODES.PROTOCOL_REFUSED;
  if(message==='file_write_scope_unavailable')return CODES.SCOPE_UNAVAILABLE;
  if(message==='file_write_idempotency_conflict')return CODES.IDEMPOTENCY_CONFLICT;
  return CODES.WRITE_FAILED;
}

export function dispatchFileWriteCall(injected,call){
  if(!validInjection(injected))return fail(CODES.SCOPE_UNAVAILABLE);
  if(!isObject(call)||!Object.hasOwn(call,'capability'))return fail(CODES.CAPABILITY_REQUIRED);
  if(call.capability!==FILE_WRITE_CAPABILITY)return fail(CODES.CAPABILITY_REQUIRED);
  if(Object.keys(call).some(key=>!['capability','name','arguments'].includes(key)))
    return fail(CODES.INVALID_ARGUMENTS);
  if(typeof call.name!=='string'||!FILE_WRITE_PROTOCOL_TOOLS.includes(call.name))
    return fail(CODES.TOOL_NOT_ALLOWED);
  const policyCode=checkPolicy(injected.policy,{
    peerFingerprint:injected.peerFingerprint,root:injected.root,
    expectedRootIdentity:injected.expectedRootIdentity,
  });
  if(policyCode)return fail(policyCode);
  if(!injected.policy.tools.includes(call.name))return fail(CODES.TOOL_NOT_ALLOWED);
  const preflight=preflightArguments(call.name,call.arguments);
  if(preflight.code)return fail(preflight.code);
  let result;
  try{
    const manager=injected.sessionManager;
    if(call.name==='files_write_begin')result=manager.begin(preflight.value);
    else if(call.name==='files_write_chunk')result=manager.chunk(preflight.value);
    else if(call.name==='files_write_commit')result=manager.commit(preflight.value);
    else result=manager.abort(preflight.value);
  }catch(error){return fail(sessionErrorCode(error));}
  if(!validResult(call.name,preflight.value,result))return fail(CODES.INVALID_RESULT);
  return Object.freeze({ok:true,result});
}
