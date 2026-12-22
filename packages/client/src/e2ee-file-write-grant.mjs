// Owner-local write-grant policy for #3348 M3. Separate from the read files
// policy: this file can only ever enable the separate 'files-write' mode and
// write-protocol tools, never read/terminal/desktop tools, and it never
// inherits or upgrades a read grant. The policy is inert until a write-capable
// worker/adapter is wired with explicit owner consent; nothing in the runtime
// imports it today. Owner-local approval is the sole authority for root,
// root identity, tools and remembered browsers; the browser and relay cannot
// choose or widen these values.
import {randomUUID} from 'node:crypto';
import {chmodSync,closeSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {configDir} from './cli/env.mjs';
import {readAutoApprove,denyAutoApprove} from './cli/e2ee-auto-approve.mjs';
import {validDigest} from './cli/windows-file-read/contract.mjs';
import {
  FILE_WRITE_MODE,FILE_WRITE_PROTOCOL_TOOLS,FILE_WRITE_TOOLS,isFileWriteMode,
  validFileWriteTools,validRuntimeGeneration,
} from './e2ee-file-write-protocol.mjs';
import {captureWriteRoot} from './e2ee-file-write-session.mjs';

export const WRITE_POLICY_FILE='e2ee-files-write-policy.json';
export const WRITE_POLICY_VERSION=1;
export const DEFAULT_WRITE_POLICY_TOOLS=FILE_WRITE_PROTOCOL_TOOLS;
export const WRITE_POLICY_MAX_BROWSERS=256;
export const WRITE_POLICY_MAX_DENIED=256;
const MAX_BYTES=65536;
const fingerprintPattern=/^[a-f0-9]{64}$/;
const storedFields=['version','enabled','root','rootIdentity','mode','tools','allowedBrowsers','rememberBrowser','revision'];
const unavailable=()=>{throw new Error('write_policy_unavailable');};
const disabled=()=>{throw new Error('write_policy_disabled');};
const filePath=directory=>path.join(directory,WRITE_POLICY_FILE);
const unconfigured=()=>Object.freeze({configured:false,version:WRITE_POLICY_VERSION,enabled:false,
  root:null,rootIdentity:null,mode:FILE_WRITE_MODE,tools:Object.freeze([...DEFAULT_WRITE_POLICY_TOOLS]),
  allowedBrowsers:Object.freeze([]),rememberBrowser:false,revision:0});

// Canonical absolute root path; device/inode/identity capture stays injected.
export const validFileWriteRoot=value=>typeof value==='string'&&value.length>1&&value.length<=4096&&
  path.isAbsolute(value)&&path.resolve(value)===value&&!value.includes('\0')&&
  !/[\x00-\x1f\x7f]/.test(value)&&value!==path.parse(value).root;

function identityFromCapture(captured,root){
  if(typeof captured==='string'&&fingerprintPattern.test(captured))return captured;
  if(captured&&typeof captured==='object'&&fingerprintPattern.test(captured.identity)&&
    (captured.realPath===undefined||captured.realPath===root))return captured.identity;
  unavailable();
}
async function defaultCaptureRoot(root){return captureWriteRoot(root).identity;}
function privateDirectory(directory){
  let st;
  try{st=lstatSync(directory);}
  catch(error){if(error.code==='ENOENT')return false;unavailable();}
  if(!st.isDirectory()||st.isSymbolicLink())unavailable();
  if(process.platform!=='win32'){
    if((st.mode&0o077)!==0)unavailable();
    const uid=process.getuid?.();
    if(Number.isSafeInteger(uid)&&st.uid!==uid)unavailable();
  }
  return true;
}
function privateFile(stat){
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size<=0||stat.size>MAX_BYTES)unavailable();
  if(process.platform!=='win32'){
    if((stat.mode&0o077)!==0)unavailable();
    const uid=process.getuid?.();
    if(Number.isSafeInteger(uid)&&stat.uid!==uid)unavailable();
  }
}
const canonicalTools=tools=>FILE_WRITE_TOOLS.filter(name=>tools.includes(name));
function parsePolicy(value,isRootValid){
  if(!value||typeof value!=='object'||Array.isArray(value)||
    Object.keys(value).sort().join(',')!==[...storedFields].sort().join(','))unavailable();
  if(value.version!==WRITE_POLICY_VERSION||typeof value.enabled!=='boolean'||
    !isRootValid(value.root)||typeof value.rootIdentity!=='string'||!validDigest(value.rootIdentity)||
    value.mode!==FILE_WRITE_MODE||!validFileWriteTools(value.tools)||
    !Array.isArray(value.allowedBrowsers)||value.allowedBrowsers.length>WRITE_POLICY_MAX_BROWSERS||
    new Set(value.allowedBrowsers).size!==value.allowedBrowsers.length||
    value.allowedBrowsers.some(fp=>typeof fp!=='string'||!fingerprintPattern.test(fp))||
    typeof value.rememberBrowser!=='boolean'||!Number.isSafeInteger(value.revision)||value.revision<1)unavailable();
  return Object.freeze({configured:true,version:WRITE_POLICY_VERSION,enabled:value.enabled,
    root:value.root,rootIdentity:value.rootIdentity,mode:FILE_WRITE_MODE,
    tools:Object.freeze(canonicalTools(value.tools)),
    allowedBrowsers:Object.freeze([...value.allowedBrowsers].sort()),
    rememberBrowser:value.rememberBrowser,revision:value.revision});
}
function stored(policy){
  return {version:WRITE_POLICY_VERSION,enabled:policy.enabled===true,root:policy.root,
    rootIdentity:policy.rootIdentity,mode:FILE_WRITE_MODE,tools:canonicalTools(policy.tools),
    allowedBrowsers:[...new Set(policy.allowedBrowsers||[])].sort(),
    rememberBrowser:policy.rememberBrowser===true,revision:policy.revision};
}
function writePolicy(policy,{directory=configDir,isRootValid=validFileWriteRoot}={}){
  const value=stored(policy);
  parsePolicy(value,isRootValid);
  if(!privateDirectory(directory)){
    mkdirSync(directory,{recursive:true,mode:0o700});
    if(!privateDirectory(directory))unavailable();
  }
  const dest=filePath(directory);
  try{privateFile(lstatSync(dest));}
  catch(error){if(error.code!=='ENOENT'){if(error.message==='write_policy_unavailable')throw error;unavailable();}}
  const temporary=path.join(directory,'.remcp-write-policy-'+randomUUID()+'.tmp');
  const fd=openSync(temporary,'wx',0o600);
  try{
    try{
      writeFileSync(fd,Buffer.from(JSON.stringify(value)+'\n'));
      fsyncSync(fd);
      chmodSync(temporary,0o600);
    }finally{closeSync(fd);}
    renameSync(temporary,dest);
  }finally{
    try{unlinkSync(temporary);}catch(error){if(error.code!=='ENOENT')throw error;}
  }
  try{chmodSync(dest,0o600);}catch{}
  return readWritePolicy({directory,isRootValid});
}
export function readWritePolicy({directory=configDir,isRootValid=validFileWriteRoot}={}){
  let present;
  try{present=privateDirectory(directory);}catch{unavailable();}
  if(!present)return unconfigured();
  const target=filePath(directory);
  let stat;
  try{stat=lstatSync(target);}
  catch(error){if(error.code==='ENOENT')return unconfigured();unavailable();}
  try{privateFile(stat);return parsePolicy(JSON.parse(readFileSync(target,'utf8')),isRootValid);}
  catch(error){if(error.message==='write_policy_unavailable')throw error;unavailable();}
}
export async function setWritePolicy({
  root,rootIdentity,enabled=true,tools=[...DEFAULT_WRITE_POLICY_TOOLS],allowedBrowsers=[],
  rememberBrowser=false,mode=FILE_WRITE_MODE,
},{directory=configDir,isRootValid=validFileWriteRoot,captureRoot=defaultCaptureRoot}={}){
  if(enabled!==true)throw new Error('Invalid write policy scope: explicit enabled true is required');
  if(mode!==FILE_WRITE_MODE||!isRootValid(root)||typeof rootIdentity!=='string'||
    !fingerprintPattern.test(rootIdentity)||!validFileWriteTools(tools)||
    !Array.isArray(allowedBrowsers)||allowedBrowsers.length>WRITE_POLICY_MAX_BROWSERS||
    new Set(allowedBrowsers).size!==allowedBrowsers.length||
    allowedBrowsers.some(fp=>typeof fp!=='string'||!fingerprintPattern.test(fp))||
    typeof rememberBrowser!=='boolean')throw new Error('Invalid write policy scope');
  const current=readWritePolicy({directory,isRootValid});
  let captured;
  try{captured=identityFromCapture(await captureRoot(root),root);}
  catch{throw new Error('The approved write root is unavailable or is a symlink');}
  if(captured!==rootIdentity)throw new Error('The approved write root identity changed; rerun the local approval');
  const revision=current.configured?current.revision+1:1;
  return writePolicy({enabled:true,root,rootIdentity,tools,allowedBrowsers,rememberBrowser,revision},
    {directory,isRootValid});
}
export function disableWritePolicy({directory=configDir,isRootValid=validFileWriteRoot}={}){
  let current;
  try{current=readWritePolicy({directory,isRootValid});}
  catch{return {configured:false,enabled:false,invalid:true};}
  if(!current.configured)return {...unconfigured(),enabled:false};
  return writePolicy({...current,enabled:false,revision:current.revision+1},{directory,isRootValid});
}
export function rememberWriteBrowser(fingerprint,{directory=configDir,isRootValid=validFileWriteRoot}={}){
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))throw new Error('Invalid browser fingerprint');
  const policy=readWritePolicy({directory,isRootValid});
  if(!policy.configured||!policy.enabled)disabled();
  if(readAutoApprove({directory}).denied.includes(fp))
    return {added:false,denied:true,count:policy.allowedBrowsers.length};
  if(policy.allowedBrowsers.includes(fp))
    return {added:false,count:policy.allowedBrowsers.length};
  if(policy.allowedBrowsers.length>=WRITE_POLICY_MAX_BROWSERS)
    throw new Error('The write browser allowlist is full');
  const next=writePolicy({...policy,allowedBrowsers:[...policy.allowedBrowsers,fp],
    revision:policy.revision+1},{directory,isRootValid});
  return {added:true,count:next.allowedBrowsers.length};
}
export function forgetWriteBrowser(fingerprint,{directory=configDir,isRootValid=validFileWriteRoot}={}){
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))throw new Error('Invalid browser fingerprint');
  const policy=readWritePolicy({directory,isRootValid});
  if(!policy.configured)return {removed:false,count:0};
  if(!policy.allowedBrowsers.includes(fp))return {removed:false,count:policy.allowedBrowsers.length};
  const next=writePolicy({...policy,
    allowedBrowsers:policy.allowedBrowsers.filter(item=>item!==fp),
    revision:policy.revision+1},{directory,isRootValid});
  return {removed:true,count:next.allowedBrowsers.length};
}
// Owner revocation removes any remembered approval and records the browser in
// the local denied set so remember cannot recreate it. Both sets are bounded.
export function revokeWriteBrowser(fingerprint,{directory=configDir,isRootValid=validFileWriteRoot}={}){
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))throw new Error('Invalid browser fingerprint');
  const deniedBefore=readAutoApprove({directory}).denied;
  if(!deniedBefore.includes(fp)&&deniedBefore.length>=WRITE_POLICY_MAX_DENIED)
    throw new Error('The write browser denial list is full');
  let files;
  try{files=forgetWriteBrowser(fp,{directory,isRootValid});}
  catch{files={removed:false,count:0,policyInvalid:true};}
  const state=denyAutoApprove(fp,{directory});
  return {...files,denied:state.denied.includes(fp),deniedCount:state.denied.length};
}
const denyDecision=reason=>Object.freeze({allowed:false,reason});
export async function writePolicyDecision(fingerprint,{
  directory=configDir,isRootValid=validFileWriteRoot,captureRoot=defaultCaptureRoot,
  expectedRootIdentity,runtimeGeneration,expectedRevision,minimumRevision,minRevision,
}={}){
  let policy;
  try{policy=readWritePolicy({directory,isRootValid});}
  catch{return denyDecision('policy_unavailable');}
  if(!policy.configured)return denyDecision('not_configured');
  if(!policy.enabled)return denyDecision('disabled');
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))return denyDecision('invalid_fingerprint');
  if(readAutoApprove({directory}).denied.includes(fp))return denyDecision('revoked');
  if(!policy.rememberBrowser)return denyDecision('remember_disabled');
  if(!policy.allowedBrowsers.includes(fp))return denyDecision('browser_not_allowed');
  if(expectedRootIdentity!==undefined&&
    (typeof expectedRootIdentity!=='string'||!fingerprintPattern.test(expectedRootIdentity)||
      expectedRootIdentity!==policy.rootIdentity))return denyDecision('root_mismatch');
  let captured;
  try{captured=identityFromCapture(await captureRoot(policy.root),policy.root);}
  catch{return denyDecision('root_mismatch');}
  if(captured!==policy.rootIdentity)return denyDecision('root_mismatch');
  const minimum=minimumRevision??minRevision;
  if(minimum!==undefined&&(!Number.isSafeInteger(minimum)||minimum<1||policy.revision<minimum))
    return denyDecision('revision_expired');
  if(expectedRevision!==undefined&&
    (!Number.isSafeInteger(expectedRevision)||expectedRevision<1||policy.revision!==expectedRevision))
    return denyDecision('revision_expired');
  if(runtimeGeneration!==undefined&&!validRuntimeGeneration(runtimeGeneration))
    return denyDecision('invalid_runtime_generation');
  if(!isFileWriteMode(policy.mode)||!validFileWriteTools(policy.tools)||!validDigest(policy.rootIdentity))
    return denyDecision('policy_unavailable');
  const result={allowed:true,mode:FILE_WRITE_MODE,root:policy.root,rootIdentity:policy.rootIdentity,
    revision:policy.revision,tools:Object.freeze(canonicalTools(policy.tools))};
  if(runtimeGeneration!==undefined)result.runtimeGeneration=runtimeGeneration;
  return Object.freeze(result);
}
