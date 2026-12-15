// Owner-local policy for automatic encrypted Windows file-read approvals.
// The policy is the ONLY source of the approved NTFS root. The browser and
// relay cannot choose or widen the folder; the local Windows grant still
// backs every actual read and expires after its bounded lifetime.
import {randomUUID} from 'node:crypto';
import {chmodSync,closeSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import process from 'node:process';
import {configDir} from '../env.mjs';
import {readAutoApprove,denyAutoApprove} from '../e2ee-auto-approve.mjs';
import {WINDOWS_FILE_MODE,WINDOWS_FILE_TOOLS,rootValid,validDigest} from './contract.mjs';

export const WINDOWS_FILES_POLICY_FILE='e2ee-windows-files-policy.json';
export const WINDOWS_FILES_POLICY_VERSION=1;
const MAX_BYTES=65536,MAX_BROWSERS=256;
const fingerprintPattern=/^[a-f0-9]{64}$/;
const storedFields=['version','enabled','root','rootIdentity','mode','tools','allowedBrowsers','rememberBrowser'];
const unavailable=()=>{throw new Error('windows_files_policy_unavailable');};
const disabled=()=>{throw new Error('windows_files_policy_disabled');};
const filePath=directory=>join(directory,WINDOWS_FILES_POLICY_FILE);
const exactTools=tools=>Array.isArray(tools)&&tools.length===WINDOWS_FILE_TOOLS.length&&
  new Set(tools).size===tools.length&&WINDOWS_FILE_TOOLS.every(name=>tools.includes(name));
const unconfigured=()=>Object.freeze({configured:false,version:WINDOWS_FILES_POLICY_VERSION,enabled:false,
  root:null,rootIdentity:null,mode:WINDOWS_FILE_MODE,tools:Object.freeze([...WINDOWS_FILE_TOOLS]),
  allowedBrowsers:Object.freeze([]),rememberBrowser:false});

function privateFile(stat){
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size<=0||stat.size>MAX_BYTES)unavailable();
  if(process.platform!=='win32'){
    if((stat.mode&0o077)!==0)unavailable();
    const uid=process.getuid?.();
    if(Number.isSafeInteger(uid)&&stat.uid!==uid)unavailable();
  }
}
function parsePolicy(value,isRootValid){
  if(!value||typeof value!=='object'||Array.isArray(value)||
      Object.keys(value).sort().join(',')!==[...storedFields].sort().join(','))unavailable();
  if(value.version!==WINDOWS_FILES_POLICY_VERSION||typeof value.enabled!=='boolean'||
      value.mode!==WINDOWS_FILE_MODE||!isRootValid(value.root)||
      typeof value.rootIdentity!=='string'||!validDigest(value.rootIdentity)||
      !exactTools(value.tools)||!Array.isArray(value.allowedBrowsers)||
      value.allowedBrowsers.length>MAX_BROWSERS||
      new Set(value.allowedBrowsers).size!==value.allowedBrowsers.length||
      value.allowedBrowsers.some(fp=>typeof fp!=='string'||!fingerprintPattern.test(fp))||
      typeof value.rememberBrowser!=='boolean')unavailable();
  return Object.freeze({configured:true,version:WINDOWS_FILES_POLICY_VERSION,enabled:value.enabled,
    root:value.root,rootIdentity:value.rootIdentity,mode:WINDOWS_FILE_MODE,
    tools:Object.freeze([...WINDOWS_FILE_TOOLS]),
    allowedBrowsers:Object.freeze([...value.allowedBrowsers].sort()),
    rememberBrowser:value.rememberBrowser});
}
const stored=policy=>({version:WINDOWS_FILES_POLICY_VERSION,enabled:policy.enabled===true,root:policy.root,
  rootIdentity:policy.rootIdentity,mode:WINDOWS_FILE_MODE,tools:[...WINDOWS_FILE_TOOLS],
  allowedBrowsers:[...new Set(policy.allowedBrowsers||[])].filter(fp=>fingerprintPattern.test(fp)).sort(),
  rememberBrowser:policy.rememberBrowser===true});
function writePolicy(policy,{directory=configDir,isRootValid=rootValid}={}){
  const value=stored(policy);
  parsePolicy(value,isRootValid);
  mkdirSync(directory,{recursive:true,mode:0o700});
  const dest=filePath(directory),temporary=join(directory,'.remcp-windows-files-policy-'+randomUUID()+'.tmp');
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
  return readWindowsFilesPolicy({directory,isRootValid});
}
async function defaultCaptureRoot(root,{captureRoot}={}){
  if(typeof captureRoot==='function')return captureRoot(root);
  const {captureWindowsRoot}=await import('./provider.mjs');
  return captureWindowsRoot(root);
}
export function readWindowsFilesPolicy({directory=configDir,isRootValid=rootValid}={}){
  try{
    const stat=lstatSync(filePath(directory));
    privateFile(stat);
    return parsePolicy(JSON.parse(readFileSync(filePath(directory),'utf8')),isRootValid);
  }catch(error){
    if(error.code==='ENOENT')return unconfigured();
    if(error.message==='windows_files_policy_unavailable')throw error;
    throw unavailable();
  }
}
export async function setWindowsFilesPolicy({root,rootIdentity,allowedBrowsers=[],rememberBrowser=false,enabled=true},
{directory=configDir,isRootValid=rootValid,captureRoot}={}){
  if(typeof enabled!=='boolean'||typeof rememberBrowser!=='boolean'||!isRootValid(root)||
      !Array.isArray(allowedBrowsers)||allowedBrowsers.length>MAX_BROWSERS||
      allowedBrowsers.some(fp=>typeof fp!=='string'||!fingerprintPattern.test(fp)))throw new Error('Invalid Windows files policy scope');
  let captured;
  try{captured=await defaultCaptureRoot(root,{captureRoot});}
  catch{throw new Error('The approved Windows files root is unavailable or is a reparse point');}
  if(!validDigest(captured))throw new Error('The approved Windows files root identity is invalid');
  if(rootIdentity!==undefined&&rootIdentity!==captured)throw new Error('The approved Windows files root identity changed; rerun the local approval');
  return writePolicy({enabled,root,rootIdentity:captured,allowedBrowsers:[...new Set(allowedBrowsers)],rememberBrowser},{directory,isRootValid});
}
export function disableWindowsFilesPolicy({directory=configDir,isRootValid=rootValid}={}){
  let current;
  try{current=readWindowsFilesPolicy({directory,isRootValid});}
  catch{return {configured:false,enabled:false,invalid:true};}
  if(!current.configured)return {...unconfigured(),enabled:false};
  return writePolicy({...current,enabled:false},{directory,isRootValid});
}
export async function requireWindowsFilesPolicy({directory=configDir,isRootValid=rootValid,captureRoot}={}){
  const policy=readWindowsFilesPolicy({directory,isRootValid});
  if(!policy.configured||!policy.enabled)disabled();
  let current;
  try{current=await defaultCaptureRoot(policy.root,{captureRoot});}
  catch{throw new Error('windows_files_policy_root_unavailable');}
  if(current!==policy.rootIdentity)throw new Error('windows_files_policy_root_changed');
  return Object.freeze({...policy,currentRootIdentity:current});
}
export async function windowsFilesPolicyDecision(fingerprint,{directory=configDir,isRootValid=rootValid,captureRoot}={}){
  let policy;
  try{policy=await requireWindowsFilesPolicy({directory,isRootValid,captureRoot});}
  catch(error){return {allowed:false,enabled:false,reason:error.message==='windows_files_policy_disabled'?'disabled':'policy_unavailable'};}
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))return {allowed:false,enabled:true,reason:'invalid_fingerprint',policy};
  if(readAutoApprove({directory}).denied.includes(fp))return {allowed:false,enabled:true,denied:true,reason:'denied',policy};
  if(!policy.rememberBrowser)return {allowed:false,enabled:true,denied:false,reason:'remember_disabled',policy};
  if(!policy.allowedBrowsers.includes(fp))return {allowed:false,enabled:true,denied:false,reason:'browser_not_allowed',policy};
  return {allowed:true,enabled:true,denied:false,reason:'remembered',policy};
}
export function rememberWindowsFilesBrowser(fingerprint,{directory=configDir,isRootValid=rootValid}={}){
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))throw new Error('Invalid browser fingerprint');
  const policy=readWindowsFilesPolicy({directory,isRootValid});
  if(!policy.configured||!policy.enabled)disabled();
  if(policy.allowedBrowsers.includes(fp))return {added:false,count:policy.allowedBrowsers.length};
  if(policy.allowedBrowsers.length>=MAX_BROWSERS)throw new Error('The files browser allowlist is full');
  const next=writePolicy({...policy,allowedBrowsers:[...policy.allowedBrowsers,fp]},{directory,isRootValid});
  return {added:true,count:next.allowedBrowsers.length};
}
export function forgetWindowsFilesBrowser(fingerprint,{directory=configDir,isRootValid=rootValid}={}){
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))throw new Error('Invalid browser fingerprint');
  const policy=readWindowsFilesPolicy({directory,isRootValid});
  if(!policy.configured)return {removed:false,count:0};
  if(!policy.allowedBrowsers.includes(fp))return {removed:false,count:policy.allowedBrowsers.length};
  const next=writePolicy({...policy,allowedBrowsers:policy.allowedBrowsers.filter(item=>item!==fp)},{directory,isRootValid});
  return {removed:true,count:next.allowedBrowsers.length};
}
export function revokeWindowsFilesBrowser(fingerprint,{directory=configDir,isRootValid=rootValid}={}){
  let files;
  try{files=forgetWindowsFilesBrowser(fingerprint,{directory,isRootValid});}
  catch{files={removed:false,count:0,policyInvalid:true};}
  const state=denyAutoApprove(fingerprint,{directory});
  return {...files,denied:state.denied.includes(String(fingerprint).toLowerCase()),deniedCount:state.denied.length};
}
export {rootValid};
