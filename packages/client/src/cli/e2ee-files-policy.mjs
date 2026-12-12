// Owner-local policy for automatic encrypted-files approvals.
// The policy is the ONLY source of the root, mode and tool scope used for a
// files enrollment. The browser and relay can request the permission, but
// cannot choose any of these values. Reads fail closed on an unsafe file,
// malformed JSON or an invalid scope; the owner must repair it locally.
import {randomUUID} from 'node:crypto';
import {chmodSync,closeSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import process from 'node:process';
import {configDir} from './env.mjs';
import {readAutoApprove,denyAutoApprove} from './e2ee-auto-approve.mjs';
import {
  FILE_READ_TOOLS,ISOLATED_FILE_READ_MODE,isFileReadMode,validFileReadRoot,captureFileReadRootIdentity,
} from '../e2ee-file-read-policy.mjs';

export const FILES_POLICY_FILE='e2ee-files-policy.json';
export const FILES_POLICY_VERSION=1;
export const DEFAULT_FILES_POLICY_MODE=ISOLATED_FILE_READ_MODE;

const MAX_BYTES=65536,MAX_BROWSERS=256;
const fingerprintPattern=/^[a-f0-9]{64}$/;
const storedFields=['version','enabled','root','rootIdentity','mode','tools','allowedBrowsers','rememberBrowser'];
const unavailable=()=>{throw new Error('files_policy_unavailable');};
const disabled=()=>{throw new Error('files_policy_disabled');};
const filePath=directory=>join(directory,FILES_POLICY_FILE);
const unconfigured=()=>Object.freeze({configured:false,version:FILES_POLICY_VERSION,enabled:false,
  root:null,rootIdentity:null,mode:DEFAULT_FILES_POLICY_MODE,tools:Object.freeze([...FILE_READ_TOOLS]),
  allowedBrowsers:Object.freeze([]),rememberBrowser:false});

function privateFile(stat){
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size<=0||stat.size>MAX_BYTES)unavailable();
  if(process.platform!=='win32'){
    // A group/world readable policy can be edited by another local account.
    if((stat.mode&0o077)!==0)unavailable();
    const uid=process.getuid?.();
    if(Number.isSafeInteger(uid)&&stat.uid!==uid)unavailable();
  }
}
function exactTools(tools){
  return Array.isArray(tools)&&tools.length===FILE_READ_TOOLS.length&&
    new Set(tools).size===tools.length&&FILE_READ_TOOLS.every(name=>tools.includes(name));
}
function parsePolicy(value,isRootValid){
  if(!value||typeof value!=='object'||Array.isArray(value)||
      Object.keys(value).sort().join(',')!==[...storedFields].sort().join(','))unavailable();
  if(value.version!==FILES_POLICY_VERSION||typeof value.enabled!=='boolean'||
      !isFileReadMode(value.mode)||!isRootValid(value.root)||
      typeof value.rootIdentity!=='string'||!fingerprintPattern.test(value.rootIdentity)||
      !exactTools(value.tools)||!Array.isArray(value.allowedBrowsers)||
      value.allowedBrowsers.length>MAX_BROWSERS||
      new Set(value.allowedBrowsers).size!==value.allowedBrowsers.length||
      value.allowedBrowsers.some(fp=>typeof fp!=='string'||!fingerprintPattern.test(fp))||
      typeof value.rememberBrowser!=='boolean')unavailable();
  return Object.freeze({configured:true,version:FILES_POLICY_VERSION,enabled:value.enabled,
    root:value.root,rootIdentity:value.rootIdentity,mode:value.mode,
    tools:Object.freeze([...FILE_READ_TOOLS]),
    allowedBrowsers:Object.freeze([...value.allowedBrowsers].sort()),
    rememberBrowser:value.rememberBrowser});
}
function stored(policy){
  return {version:FILES_POLICY_VERSION,enabled:policy.enabled===true,root:policy.root,
    rootIdentity:policy.rootIdentity,mode:policy.mode,tools:[...FILE_READ_TOOLS],
    allowedBrowsers:[...new Set(policy.allowedBrowsers||[])].filter(fp=>fingerprintPattern.test(fp)).sort(),
    rememberBrowser:policy.rememberBrowser===true};
}
function writePolicy(policy,{directory=configDir,isRootValid=validFileReadRoot}={}){
  const value=stored(policy);
  parsePolicy(value,isRootValid);
  mkdirSync(directory,{recursive:true,mode:0o700});
  const dest=filePath(directory);
  // Stage in the same directory with an exclusive 0600 file, then rename.
  // A failed write never truncates the current policy and never follows a
  // pre-existing symlink at the destination.
  const temporary=join(directory,'.remcp-files-policy-'+randomUUID()+'.tmp');
  const fd=openSync(temporary,'wx',0o600);
  try{
    try{
      writeFileSync(fd,Buffer.from(JSON.stringify(value)+'\n'));
      fsyncSync(fd);
      chmodSync(temporary,0o600);
    }finally{closeSync(fd);}
    renameSync(temporary,dest);
  }finally{
    try{unlinkSync(temporary);}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  try{chmodSync(dest,0o600);}catch{}
  return readFilesPolicy({directory,isRootValid});
}

// Missing policy means "not configured", which denies every files request.
// Any policy that exists must be private, well formed and exactly scoped.
// `isRootValid` is a dependency seam for portable tests; production callers
// must omit it so the real Linux canonical-root contract is enforced.
export function readFilesPolicy({directory=configDir,isRootValid=validFileReadRoot}={}){
  let stat;
  try{stat=lstatSync(filePath(directory));}
  catch(error){
    if(error.code==='ENOENT')return unconfigured();
    throw unavailable();
  }
  try{
    privateFile(stat);
    return parsePolicy(JSON.parse(readFileSync(filePath(directory),'utf8')),isRootValid);
  }catch{unavailable();}
}
export async function setFilesPolicy({
  root,mode=DEFAULT_FILES_POLICY_MODE,rootIdentity,allowedBrowsers=[],rememberBrowser=false,enabled=true,
},{directory=configDir,isRootValid=validFileReadRoot,captureRoot=captureFileReadRootIdentity}={}){
  if(typeof enabled!=='boolean'||typeof rememberBrowser!=='boolean'||!isFileReadMode(mode)||
      !isRootValid(root)||!Array.isArray(allowedBrowsers)||allowedBrowsers.length>MAX_BROWSERS||
      allowedBrowsers.some(fp=>typeof fp!=='string'||!fingerprintPattern.test(fp)))
    throw new Error('Invalid files policy scope');
  // Capture the actual existing directory. An owner-supplied identity can
  // never outlive a replacement of the approved root.
  let captured;
  try{captured=await captureRoot(root);}
  catch{throw new Error('The approved files root is unavailable or is a symlink');}
  if(rootIdentity!==undefined&&rootIdentity!==captured)
    throw new Error('The approved files root identity changed; rerun the local approval');
  return writePolicy({enabled,root,rootIdentity:captured,mode,
    allowedBrowsers:[...new Set(allowedBrowsers)],rememberBrowser},{directory,isRootValid});
}
export function disableFilesPolicy({directory=configDir,isRootValid=validFileReadRoot}={}){
  let current;
  try{current=readFilesPolicy({directory,isRootValid});}
  catch{return {configured:false,enabled:false,invalid:true};}
  if(!current.configured)return {...unconfigured(),enabled:false};
  // Preserve the approved browsers and root so a later explicit files-allow
  // can re-enable the same scope; existing OS-vault grants are untouched.
  return writePolicy({...current,enabled:false},{directory,isRootValid});
}
// Root availability is checked for every decision, not only at approval time.
// A replaced directory therefore cannot authorize a remembered browser.
export async function requireFilesPolicy({directory=configDir,isRootValid=validFileReadRoot,
  captureRoot=captureFileReadRootIdentity}={}){
  const policy=readFilesPolicy({directory,isRootValid});
  if(!policy.configured||!policy.enabled)disabled();
  let current;
  try{current=await captureRoot(policy.root);}
  catch{throw new Error('files_policy_root_unavailable');}
  if(current!==policy.rootIdentity)throw new Error('files_policy_root_changed');
  return Object.freeze({...policy,currentRootIdentity:current});
}
export async function filesPolicyDecision(fingerprint,{directory=configDir,
  isRootValid=validFileReadRoot,captureRoot=captureFileReadRootIdentity}={}){
  let policy;
  try{policy=await requireFilesPolicy({directory,isRootValid,captureRoot});}
  catch(error){
    return {allowed:false,enabled:false,reason:error.message==='files_policy_disabled'?'disabled':'policy_unavailable'};
  }
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))return {allowed:false,enabled:true,reason:'invalid_fingerprint',policy};
  const denied=readAutoApprove({directory}).denied.includes(fp);
  if(denied)return {allowed:false,enabled:true,denied:true,reason:'denied',policy};
  if(!policy.rememberBrowser)
    return {allowed:false,enabled:true,denied:false,reason:'remember_disabled',policy};
  if(!policy.allowedBrowsers.includes(fp))
    return {allowed:false,enabled:true,denied:false,reason:'browser_not_allowed',policy};
  return {allowed:true,enabled:true,denied:false,reason:'remembered',policy};
}
export function rememberFilesBrowser(fingerprint,{directory=configDir,isRootValid=validFileReadRoot}={}){
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))throw new Error('Invalid browser fingerprint');
  const policy=readFilesPolicy({directory,isRootValid});
  if(!policy.configured||!policy.enabled)disabled();
  if(policy.allowedBrowsers.includes(fp))
    return {added:false,count:policy.allowedBrowsers.length};
  if(policy.allowedBrowsers.length>=MAX_BROWSERS)
    throw new Error('The files browser allowlist is full');
  const next=writePolicy({...policy,allowedBrowsers:[...policy.allowedBrowsers,fp]},
    {directory,isRootValid});
  return {added:true,count:next.allowedBrowsers.length};
}
export function forgetFilesBrowser(fingerprint,{directory=configDir,isRootValid=validFileReadRoot}={}){
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))throw new Error('Invalid browser fingerprint');
  const policy=readFilesPolicy({directory,isRootValid});
  if(!policy.configured)return {removed:false,count:0};
  if(!policy.allowedBrowsers.includes(fp))
    return {removed:false,count:policy.allowedBrowsers.length};
  const next=writePolicy({...policy,
    allowedBrowsers:policy.allowedBrowsers.filter(item=>item!==fp)},{directory,isRootValid});
  return {removed:true,count:next.allowedBrowsers.length};
}
// Revocation is a local owner action. It removes the remembered browser and
// records the denial so an automatic policy can never reclaim the grant.
export function revokeFilesBrowser(fingerprint,{directory=configDir,isRootValid=validFileReadRoot}={}){
  let files;
  try{files=forgetFilesBrowser(fingerprint,{directory,isRootValid});}
  catch{files={removed:false,count:0,policyInvalid:true};}
  const state=denyAutoApprove(fingerprint,{directory});
  const fp=String(fingerprint).toLowerCase();
  return {...files,denied:state.denied.includes(fp),deniedCount:state.denied.length};
}
