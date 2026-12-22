// Owner-local CLI management for the separate experimental files-write policy.
// This module never advertises write tools in runtime/MCP catalogs and never
// enables the endpoint experiment flag. Even with an enabled policy, writes
// remain gated by REMCP_E2EE_FILES_WRITE_EXPERIMENT=1 on the agent endpoint.
// The write policy is separate from the read files policy and can only ever
// grant files-write protocol tools to owner-approved browser fingerprints.
import process from 'node:process';
import {createInterface} from 'node:readline/promises';
import {configDir} from './env.mjs';
import {readAutoApprove} from './e2ee-auto-approve.mjs';
import {
  DEFAULT_WRITE_POLICY_TOOLS,WRITE_POLICY_FILE,disableWritePolicy,readWritePolicy,
  rememberWriteBrowser,revokeWriteBrowser,setWritePolicy,validFileWriteRoot,
} from '../e2ee-file-write-grant.mjs';
import {FILE_WRITE_MODE,FILE_WRITE_TOOLS,validFileWriteTools} from '../e2ee-file-write-protocol.mjs';
import {captureWriteRoot} from '../e2ee-file-write-session.mjs';
import {
  FILE_WRITE_EXPERIMENT_ENV,FILE_WRITE_EXPERIMENT_VALUE,fileWriteExperimentEnabled,
} from '../agent-e2ee-file-write.mjs';

const fingerprintPattern=/^[a-f0-9]{64}$/;
const WRITE_POLICY_USAGE='Usage: remcp e2ee files-write-allow --root <canonical-dir> [--remember-browser <fingerprint>] [--tools <comma-list>]';

async function typedConfirmation(question,expected,{interactive=Boolean(process.stdin.isTTY&&process.stdout.isTTY),ask}={}){
  if(!interactive)throw new Error('Local interactive terminal required for this files-policy change');
  let reader=null;
  if(!ask){
    reader=createInterface({input:process.stdin,output:process.stdout,terminal:true});
    ask=value=>reader.question(value);
  }
  try{
    const answer=String(await ask(question)).trim();
    if(answer!==expected)throw new Error('Confirmation was not provided; nothing changed');
  }finally{reader?.close();}
}
const normalizeFingerprint=value=>{
  const fingerprint=typeof value==='string'?value.trim().toLowerCase():'';
  if(!fingerprintPattern.test(fingerprint))
    throw new Error('Provide a valid 64-character hex browser fingerprint');
  return fingerprint;
};
function parseRememberBrowsers(value){
  if(value===undefined)return [];
  if(typeof value!=='string'||!value.trim())
    throw new Error('--remember-browser requires a 64-character hex browser fingerprint');
  const browsers=[...new Set(value.split(',').map(part=>part.trim()).filter(Boolean).map(normalizeFingerprint))];
  if(!browsers.length)throw new Error('--remember-browser requires a 64-character hex browser fingerprint');
  return browsers;
}
function parseTools(value){
  if(value===undefined)return [...DEFAULT_WRITE_POLICY_TOOLS];
  if(typeof value!=='string')
    throw new Error('--tools requires a comma-separated list of write protocol tools');
  const tools=[...new Set(value.split(',').map(part=>part.trim()).filter(Boolean))];
  if(!validFileWriteTools(tools))
    throw new Error('Write policy tools must be a non-empty unique subset of: '+FILE_WRITE_TOOLS.join(', '));
  return tools;
}
async function captureRootIdentity(root,captureRoot){
  let captured;
  try{captured=await captureRoot(root);}
  catch{throw new Error('The --root must be an existing canonical directory without symlinks');}
  const identity=typeof captured==='string'?captured:captured?.identity;
  if(typeof identity!=='string'||!fingerprintPattern.test(identity))
    throw new Error('The approved write root identity is invalid');
  return identity;
}
function rejectExtraPositionals(positional,action){
  if(Array.isArray(positional)&&positional.length>1)
    throw new Error('Usage: remcp e2ee '+action+' takes flags only');
}
function commandFingerprint(action,flags,positional){
  const args=Array.isArray(positional)?positional:[];
  if(args.length>2)throw new Error('Usage: remcp e2ee '+action+' <fingerprint>');
  return normalizeFingerprint(args.length===2?args[1]:flags?.fingerprint);
}

export async function manageFilesWritePolicy(action,flags={},{
  directory=configDir,positional=[],interactive,ask,print=console.log,env=process.env,
  captureRoot=async root=>captureWriteRoot(root).identity,isRootValid=validFileWriteRoot,
}={}){
  const mode=String(action||'').toLowerCase();
  const experimentEnabled=fileWriteExperimentEnabled(env);
  const experimentNotice=`Experimental file writes stay disabled unless ${FILE_WRITE_EXPERIMENT_ENV}=${FILE_WRITE_EXPERIMENT_VALUE} is set for the agent; no write tools are advertised in runtime/MCP catalogs.`;

  if(mode==='files-write-status'){
    rejectExtraPositionals(positional,mode);
    let policy=null,error=null;
    try{policy=readWritePolicy({directory,isRootValid});}catch{error='write_policy_unavailable';}
    const auto=readAutoApprove({directory});
    const configured=policy?.configured===true;
    const output={
      configured,
      enabled:policy?.enabled===true,
      root:configured?policy.root:null,
      mode:FILE_WRITE_MODE,
      revision:configured?policy.revision:0,
      tools:configured?[...policy.tools]:[...DEFAULT_WRITE_POLICY_TOOLS],
      allowedBrowsers:configured?policy.allowedBrowsers.length:0,
      allowedBrowserFingerprints:configured?[...policy.allowedBrowsers]:[],
      rememberBrowser:configured?policy.rememberBrowser===true:false,
      deniedBrowsers:auto.denied.length,
      policyFile:WRITE_POLICY_FILE,
      experimental:true,
      writesGated:true,
      experimentFlag:{name:FILE_WRITE_EXPERIMENT_ENV,value:FILE_WRITE_EXPERIMENT_VALUE,
        enabled:experimentEnabled},
      notice:experimentNotice,
      ...(error?{error}:{}),
    };
    print(JSON.stringify(output,null,2));
    return output;
  }

  if(mode==='files-write-allow'){
    rejectExtraPositionals(positional,mode);
    const root=flags.root;
    if(typeof root!=='string'||!isRootValid(root))
      throw new Error('Provide one canonical absolute non-root --root; symlinks and relative paths are refused');
    if(flags.mode!==undefined&&flags.mode!==FILE_WRITE_MODE)
      throw new Error('--mode must be files-write');
    const tools=parseTools(flags.tools);
    const requestedBrowsers=parseRememberBrowsers(flags['remember-browser']);
    const rememberBrowser=flags['remember-browser']!==undefined;
    const rootIdentity=await captureRootIdentity(root,captureRoot);
    let existing=null;
    try{existing=readWritePolicy({directory,isRootValid});}catch{/* fail closed in setWritePolicy */ }
    const sameRoot=existing?.configured===true&&existing.root===root;
    const allowedBrowsers=rememberBrowser
      ?[...new Set([...(sameRoot?existing.allowedBrowsers:[]),...requestedBrowsers])].sort()
      :[];
    print('File-write policy scope (experimental):');
    print('  root: '+root);
    print('  mode: '+FILE_WRITE_MODE);
    print('  write tools: '+tools.join(', '));
    print('  remembered browsers: '+allowedBrowsers.length);
    print('  remember newly approved browsers: '+(rememberBrowser?'yes':'no'));
    print('  experiment gate: '+experimentNotice);
    print('Writes can create or replace files under this root. Existing read, terminal and desktop policies are not changed.');
    await typedConfirmation('Type APPROVE to save this local file-write policy: ','APPROVE',{interactive,ask});
    const policy=await setWritePolicy({root,rootIdentity,enabled:true,mode:FILE_WRITE_MODE,tools,
      allowedBrowsers,rememberBrowser},{directory,isRootValid,captureRoot});
    const output={
      enabled:true,
      root:policy.root,
      mode:policy.mode,
      revision:policy.revision,
      tools:[...policy.tools],
      rememberBrowser:policy.rememberBrowser,
      allowedBrowsers:policy.allowedBrowsers.length,
      allowedBrowserFingerprints:[...policy.allowedBrowsers],
      experimental:true,
      experimentFlag:experimentEnabled,
      next:'Existing read, terminal and desktop policies were not changed. '+experimentNotice,
    };
    print(JSON.stringify(output,null,2));
    return output;
  }

  if(mode==='files-write-off'){
    rejectExtraPositionals(positional,mode);
    await typedConfirmation('Type DISABLE to disable new encrypted file-write approvals (existing allowlist is preserved): ','DISABLE',{interactive,ask});
    const result=disableWritePolicy({directory,isRootValid});
    const output={...result,experimental:true,experimentFlag:experimentEnabled,
      next:'The write policy is disabled but retained; allowed browsers were not silently deleted. '+experimentNotice};
    print(JSON.stringify(output,null,2));
    return output;
  }

  if(mode==='files-write-revoke'){
    const fingerprint=commandFingerprint(mode,flags,positional);
    const result=revokeWriteBrowser(fingerprint,{directory,isRootValid});
    const output={fingerprint,...result,experimental:true,experimentFlag:experimentEnabled,
      next:'The browser was removed from any remembered write allowlist and denied for automatic write approvals.'};
    print(JSON.stringify(output,null,2));
    return output;
  }

  if(mode==='files-write-remember'){
    const fingerprint=commandFingerprint(mode,flags,positional);
    let policy;
    try{policy=readWritePolicy({directory,isRootValid});}
    catch{throw new Error('write_policy_unavailable');}
    if(!policy.configured||!policy.enabled)
      throw new Error('Encrypted file-write policy is disabled or unavailable. Run remcp e2ee files-write-allow locally first.');
    if(readAutoApprove({directory}).denied.includes(fingerprint))
      throw new Error('Browser fingerprint is revoked for encrypted file writes and cannot be re-added');
    print('Remember browser for experimental file writes:');
    print('  root: '+policy.root);
    print('  revision: '+policy.revision);
    print('  fingerprint: '+fingerprint);
    print('  experiment gate: '+experimentNotice);
    await typedConfirmation('Type APPROVE to remember this browser for local file-write approvals: ','APPROVE',{interactive,ask});
    const result=rememberWriteBrowser(fingerprint,{directory,isRootValid});
    if(result.denied)throw new Error('Browser fingerprint is revoked for encrypted file writes and cannot be re-added');
    const current=readWritePolicy({directory,isRootValid});
    const output={remembered:true,added:result.added,count:result.count,revision:current.revision,
      fingerprint,root:current.root,mode:current.mode,experimental:true,experimentFlag:experimentEnabled};
    print(JSON.stringify(output,null,2));
    return output;
  }

  throw new Error('Unknown file-write policy action. '+WRITE_POLICY_USAGE);
}
