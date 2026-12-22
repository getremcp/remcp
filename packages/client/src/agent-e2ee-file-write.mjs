// Experimental, default-OFF M3 file-write controller for #3348.
// Only active when REMCP_E2EE_FILES_WRITE_EXPERIMENT==='1' AND an owner-local
// write policy exists, is enabled, matches its live root identity and permits
// the authenticated peer fingerprint. The policy store is the sole authority
// for root, rootIdentity, tools, revision and remembered/revoked browsers.
// This module registers no catalog/tool/route; it is only reachable through the
// flag-gated endpoint hook for peers admitted in the separate 'files-write'
// mode. Errors/reasons are fixed bounded tokens and never echo paths or secrets.
import process from 'node:process';
import {configDir} from './cli/env.mjs';
import {readAutoApprove} from './cli/e2ee-auto-approve.mjs';
import {validDigest} from './cli/windows-file-read/contract.mjs';
import {
  FILE_WRITE_MODE,FILE_WRITE_PROTOCOL_TOOLS,validFileWriteTools,
} from './e2ee-file-write-protocol.mjs';
import {readWritePolicy,writePolicyDecision} from './e2ee-file-write-grant.mjs';
import {captureWriteRoot,createFileWriteSessionManager} from './e2ee-file-write-session.mjs';
import {FILE_WRITE_CAPABILITY,dispatchFileWriteCall} from './e2ee-file-write-dispatch.mjs';

export const FILE_WRITE_EXPERIMENT_ENV='REMCP_E2EE_FILES_WRITE_EXPERIMENT';
export const FILE_WRITE_EXPERIMENT_VALUE='1';
export const fileWriteExperimentEnabled=(env=process.env)=>
  Boolean(env&&env[FILE_WRITE_EXPERIMENT_ENV]===FILE_WRITE_EXPERIMENT_VALUE);
const RUNTIME_GENERATION='agent-e2ee-files-write-experiment-v1';
const fingerprintPattern=/^[a-f0-9]{64}$/;
const reasonPattern=/^[a-z][a-z0-9_]{0,63}$/;
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const boundedReason=value=>typeof value==='string'&&reasonPattern.test(value)?value:'policy_denied';
const denied=reason=>Object.freeze({allowed:false,reason:boundedReason(reason)});
const capabilityDisabled=reason=>Object.freeze({enabled:false,reason:boundedReason(reason)});
const exposedTools=tools=>FILE_WRITE_PROTOCOL_TOOLS.filter(name=>Array.isArray(tools)&&tools.includes(name));
const toolDescriptor=name=>Object.freeze({name,description:'Owner-approved versioned encrypted file write (experimental)',
  inputSchema:Object.freeze({type:'object'}),annotations:Object.freeze({readOnlyHint:false})});

export function createAgentE2eeFileWrite({
  env=process.env,directory,now=Date.now,expectedRootIdentity,expectedRevision,minimumRevision,minRevision,
}={}){
  const clock=typeof now==='function'?now:()=>now;
  const currentTime=()=>{try{const value=clock();return Number.isSafeInteger(value)&&value>=0?value:null;}catch{return null;}};
  const policyDirectory=()=>directory??env?.REMCP_CONFIG_DIR??process.env.REMCP_CONFIG_DIR??configDir;
  const managers=new Map();
  let closed=false;
  function dropPeer(peerFingerprint){
    for(const [key,entry] of [...managers]){
      if(entry.peerFingerprint!==peerFingerprint)continue;
      try{entry.manager.close();}catch{}
      managers.delete(key);
    }
  }
  function managerFor(peerFingerprint,decision,snapshot){
    const key=JSON.stringify([peerFingerprint,decision.root,decision.rootIdentity,decision.revision,decision.tools]);
    for(const [otherKey,entry] of [...managers]){
      if(entry.peerFingerprint===peerFingerprint&&otherKey!==key){
        try{entry.manager.close();}catch{}
        managers.delete(otherKey);
      }
    }
    const existing=managers.get(key);
    if(existing)return existing;
    const policyTools=[...decision.tools];
    const grant=Object.freeze({mode:FILE_WRITE_MODE,tools:policyTools,rootIdentity:decision.rootIdentity,
      runtimeGeneration:RUNTIME_GENERATION,expiresAt:Number.MAX_SAFE_INTEGER,revoked:false});
    const assertGrant=()=>{
      if(closed||!fileWriteExperimentEnabled(env))throw new Error('file_write_scope_unavailable');
      const dir=policyDirectory();
      let current;
      try{current=readWritePolicy({directory:dir});}
      catch{throw new Error('file_write_scope_unavailable');}
      if(!current.configured||!current.enabled||current.mode!==FILE_WRITE_MODE||
        current.root!==decision.root||current.rootIdentity!==decision.rootIdentity||
        current.revision!==decision.revision||!current.rememberBrowser||
        !current.allowedBrowsers.includes(peerFingerprint)||
        JSON.stringify(current.tools)!==JSON.stringify(policyTools))throw new Error('file_write_scope_unavailable');
      if(readAutoApprove({directory:dir}).denied.includes(peerFingerprint))
        throw new Error('file_write_scope_unavailable');
      let live;
      try{live=captureWriteRoot(decision.root);}
      catch{throw new Error('file_write_scope_unavailable');}
      if(live.identity!==decision.rootIdentity)throw new Error('file_write_scope_unavailable');
    };
    const manager=createFileWriteSessionManager({approvedRoot:snapshot,grant,
      runtimeGeneration:RUNTIME_GENERATION,now:clock,assertGrant});
    const entry={manager,key,peerFingerprint,root:decision.root,rootIdentity:decision.rootIdentity,
      revision:decision.revision,policyTools};
    managers.set(key,entry);
    return entry;
  }
  async function resolve(peer){
    if(closed)return denied('controller_closed');
    if(!fileWriteExperimentEnabled(env))return denied('experiment_disabled');
    if(!isObject(peer)||typeof peer.fingerprint!=='string'||!fingerprintPattern.test(peer.fingerprint)||
      typeof peer.publicKey!=='string'||peer.publicKey.length<1||peer.publicKey.length>4096)
      return denied('invalid_peer');
    if(peer.mode!==FILE_WRITE_MODE)return denied('mode_mismatch');
    if(expectedRootIdentity!==undefined&&!validDigest(expectedRootIdentity))return denied('root_mismatch');
    let decision;
    try{
      decision=await writePolicyDecision(peer.fingerprint,{directory:policyDirectory(),
        ...(expectedRootIdentity===undefined?{}:{expectedRootIdentity}),
        ...(expectedRevision===undefined?{}:{expectedRevision}),
        ...(minimumRevision===undefined&&minRevision===undefined?{}:
          {minimumRevision:minimumRevision??minRevision}),
        runtimeGeneration:RUNTIME_GENERATION});
    }catch{dropPeer(peer.fingerprint);return denied('policy_unavailable');}
    if(!isObject(decision)||decision.allowed!==true){
      dropPeer(peer.fingerprint);
      return denied(decision?.reason);
    }
    const tools=exposedTools(decision.tools);
    if(decision.mode!==FILE_WRITE_MODE||!validFileWriteTools(decision.tools)||
      !validDigest(decision.rootIdentity)||!Number.isSafeInteger(decision.revision)||decision.revision<1||
      typeof decision.root!=='string'||!tools.length){
      dropPeer(peer.fingerprint);
      return denied(tools.length?'policy_unavailable':'tools_unavailable');
    }
    let snapshot;
    try{snapshot=captureWriteRoot(decision.root);}
    catch{dropPeer(peer.fingerprint);return denied('root_mismatch');}
    if(snapshot.identity!==decision.rootIdentity){dropPeer(peer.fingerprint);return denied('root_mismatch');}
    let entry;
    try{entry=managerFor(peer.fingerprint,decision,snapshot);}
    catch{dropPeer(peer.fingerprint);return denied('policy_unavailable');}
    return Object.freeze({allowed:true,mode:FILE_WRITE_MODE,root:decision.root,
      rootIdentity:decision.rootIdentity,revision:decision.revision,tools:Object.freeze(tools),
      decision:Object.freeze(decision),manager:entry.manager});
  }
  async function capability(){
    if(closed)return capabilityDisabled('controller_closed');
    if(!fileWriteExperimentEnabled(env))return capabilityDisabled('experiment_disabled');
    if(expectedRootIdentity!==undefined&&!validDigest(expectedRootIdentity))return capabilityDisabled('root_mismatch');
    let policy;
    try{policy=readWritePolicy({directory:policyDirectory()});}
    catch{return capabilityDisabled('policy_unavailable');}
    if(!policy.configured)return capabilityDisabled('not_configured');
    if(!policy.enabled)return capabilityDisabled('disabled');
    if(policy.mode!==FILE_WRITE_MODE||!validFileWriteTools(policy.tools))return capabilityDisabled('policy_unavailable');
    if(expectedRootIdentity!==undefined&&policy.rootIdentity!==expectedRootIdentity)
      return capabilityDisabled('root_mismatch');
    const minimum=minimumRevision??minRevision;
    if(minimum!==undefined&&(!Number.isSafeInteger(minimum)||minimum<1||policy.revision<minimum))
      return capabilityDisabled('revision_expired');
    if(expectedRevision!==undefined&&
      (!Number.isSafeInteger(expectedRevision)||expectedRevision<1||policy.revision!==expectedRevision))
      return capabilityDisabled('revision_expired');
    let snapshot;
    try{snapshot=captureWriteRoot(policy.root);}
    catch{return capabilityDisabled('root_mismatch');}
    if(snapshot.identity!==policy.rootIdentity)return capabilityDisabled('root_mismatch');
    const tools=exposedTools(policy.tools);
    if(!tools.length)return capabilityDisabled('tools_unavailable');
    return Object.freeze({enabled:true,mode:FILE_WRITE_MODE,root:policy.root,
      rootIdentity:policy.rootIdentity,revision:policy.revision,tools:Object.freeze(tools)});
  }
  async function tools(){
    const cap=await capability();
    return cap.enabled?cap.tools:Object.freeze([]);
  }
  async function authorize(peer){
    const resolved=await resolve(peer);
    if(!resolved.allowed)return resolved;
    return Object.freeze({allowed:true,mode:resolved.mode,root:resolved.root,
      rootIdentity:resolved.rootIdentity,revision:resolved.revision,tools:resolved.tools});
  }
  async function handle(peer,request){
    if(closed)throw new Error('e2ee_request_rejected');
    const resolved=await resolve(peer);
    if(!resolved.allowed)throw new Error('e2ee_request_rejected');
    if(!isObject(request)||Object.keys(request).some(key=>!['method','params'].includes(key)))
      throw new Error('e2ee_request_rejected');
    if(request.method==='tools/list'){
      if(!isObject(request.params)||Object.keys(request.params).length!==0)
        throw new Error('e2ee_request_rejected');
      return Object.freeze({tools:Object.freeze(resolved.tools.map(toolDescriptor)),
        filesWriteScope:Object.freeze({mode:FILE_WRITE_MODE,root:resolved.root,
          rootIdentity:resolved.rootIdentity,revision:resolved.revision,
          tools:resolved.tools})});
    }
    if(request.method!=='tools/call')throw new Error('tool_not_authorized');
    const params=request.params;
    if(!isObject(params)||typeof params.name!=='string'||
      Object.keys(params).some(key=>!['name','arguments'].includes(key))||
      !resolved.tools.includes(params.name))throw new Error('tool_not_authorized');
    return dispatchFileWriteCall({policy:resolved.decision,sessionManager:resolved.manager,
      peerFingerprint:peer.fingerprint,root:resolved.root,now:currentTime(),
      expectedRootIdentity:resolved.rootIdentity},{capability:FILE_WRITE_CAPABILITY,
      name:params.name,arguments:params.arguments});
  }
  function close(){
    closed=true;
    for(const entry of managers.values()){try{entry.manager.close();}catch{}}
    managers.clear();
  }
  return Object.freeze({capability,tools,authorize,handle,close,stop:close});
}
