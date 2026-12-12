// Owner-local policy for automatic encrypted desktop-control approvals.
// The policy is the ONLY source of the screen/input/clipboard scope used for a
// desktop enrollment. The browser and relay can request desktop access, but
// cannot choose or widen any of these values. Reads fail closed on malformed
// JSON, an unsafe file mode or an invalid scope; the owner repairs it locally.
import {randomUUID} from 'node:crypto';
import {chmodSync,closeSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import process from 'node:process';
import {configDir} from './env.mjs';
import {readAutoApprove,denyAutoApprove} from './e2ee-auto-approve.mjs';

export const DESKTOP_POLICY_FILE='e2ee-desktop-policy.json';
export const DESKTOP_POLICY_VERSION=1;
// Screen viewing is the purpose of this policy and is never optional.
export const DESKTOP_VIEW_TOOLS=Object.freeze(['get_system_info','desktop_webrtc_offer',
  'desktop_webrtc_status','desktop_webrtc_heartbeat','desktop_webrtc_stop']);
// Native mouse/keyboard/text input is one encrypted RPC. The runtime maps it to
// the individual OS input handlers; those tool names are never granted here.
export const DESKTOP_CONTROL_TOOL='desktop_webrtc_control';

export const DESKTOP_FULL_SCOPE=Object.freeze({input:true,clipboard:true});
export const DESKTOP_VIEW_SCOPE=Object.freeze({input:false,clipboard:false});

const MAX_BYTES=65536,MAX_BROWSERS=256;
const fingerprintPattern=/^[a-f0-9]{64}$/;
const storedFields=['version','enabled','scope','allowedBrowsers','rememberBrowser'];
const unavailable=()=>{throw new Error('desktop_policy_unavailable');};
const disabled=()=>{throw new Error('desktop_policy_disabled');};
const filePath=directory=>join(directory,DESKTOP_POLICY_FILE);
const scopeOf=value=>Object.freeze({input:value.input===true,clipboard:value.clipboard===true});
const validScope=value=>Boolean(value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).sort().join(',')==='clipboard,input'&&
  typeof value.input==='boolean'&&typeof value.clipboard==='boolean');
const unconfigured=()=>Object.freeze({configured:false,version:DESKTOP_POLICY_VERSION,enabled:false,
  scope:DESKTOP_FULL_SCOPE,tools:Object.freeze([...desktopToolsForScope(DESKTOP_FULL_SCOPE)]),
  allowedBrowsers:Object.freeze([]),rememberBrowser:false});

// Device-selected tool scope. A view-only grant never exposes the input RPC.
export function desktopToolsForScope(scope){
  if(!validScope(scope))throw new Error('Invalid desktop-control scope');
  if(scope.input!==true)return Object.freeze([...DESKTOP_VIEW_TOOLS]);
  return Object.freeze([...DESKTOP_VIEW_TOOLS.slice(0,3),DESKTOP_CONTROL_TOOL,...DESKTOP_VIEW_TOOLS.slice(3)]);
}
// Human-readable scope used by local dialogs and CLI output.
export function desktopScopeLabel(scope){
  if(!validScope(scope))throw new Error('Invalid desktop-control scope');
  if(scope.input!==true)return 'view the screen only';
  return scope.clipboard===true
    ? 'view the screen and use the mouse, keyboard and clipboard'
    : 'view the screen and use the mouse and keyboard (no clipboard)';
}
function privateFile(stat){
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size<=0||stat.size>MAX_BYTES)unavailable();
  if(process.platform!=='win32'){
    // A group/world readable policy can be edited by another local account.
    if((stat.mode&0o077)!==0)unavailable();
    const uid=process.getuid?.();
    if(Number.isSafeInteger(uid)&&stat.uid!==uid)unavailable();
  }
}
function parsePolicy(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||
      Object.keys(value).sort().join(',')!==[...storedFields].sort().join(','))unavailable();
  if(value.version!==DESKTOP_POLICY_VERSION||typeof value.enabled!=='boolean'||
      !validScope(value.scope)||
      !Array.isArray(value.allowedBrowsers)||value.allowedBrowsers.length>MAX_BROWSERS||
      new Set(value.allowedBrowsers).size!==value.allowedBrowsers.length||
      value.allowedBrowsers.some(fp=>typeof fp!=='string'||!fingerprintPattern.test(fp))||
      typeof value.rememberBrowser!=='boolean')unavailable();
  const scope=scopeOf(value.scope);
  return Object.freeze({configured:true,version:DESKTOP_POLICY_VERSION,enabled:value.enabled,
    scope,tools:Object.freeze([...desktopToolsForScope(scope)]),
    allowedBrowsers:Object.freeze([...value.allowedBrowsers].sort()),
    rememberBrowser:value.rememberBrowser});
}
function stored(policy){
  const scope=scopeOf(policy.scope);
  return {version:DESKTOP_POLICY_VERSION,enabled:policy.enabled===true,scope,
    allowedBrowsers:[...new Set(policy.allowedBrowsers||[])].filter(fp=>fingerprintPattern.test(fp)).sort(),
    rememberBrowser:policy.rememberBrowser===true};
}
function writePolicy(policy,{directory=configDir}={}){
  const value=stored(policy);
  parsePolicy(value);
  mkdirSync(directory,{recursive:true,mode:0o700});
  const dest=filePath(directory);
  // Stage in the same directory with an exclusive 0600 file, then rename.
  // A failed write never truncates the current policy and never follows a
  // pre-existing symlink at the destination.
  const temporary=join(directory,'.remcp-desktop-policy-'+randomUUID()+'.tmp');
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
  return readDesktopPolicy({directory});
}

// Missing policy means "not configured", which falls back to the existing
// per-browser comparison dialog. Any policy that exists must be private and
// exactly scoped; a malformed policy never falls back to a wider grant.
export function readDesktopPolicy({directory=configDir}={}){
  let stat;
  try{stat=lstatSync(filePath(directory));}
  catch(error){
    if(error.code==='ENOENT')return unconfigured();
    throw unavailable();
  }
  try{
    privateFile(stat);
    return parsePolicy(JSON.parse(readFileSync(filePath(directory),'utf8')));
  }catch{unavailable();}
}
export function setDesktopPolicy({scope,allowedBrowsers=[],rememberBrowser=false,enabled=true},
{directory=configDir}={}){
  if(typeof enabled!=='boolean'||typeof rememberBrowser!=='boolean'||!validScope(scope)||
      !Array.isArray(allowedBrowsers)||allowedBrowsers.length>MAX_BROWSERS||
      allowedBrowsers.some(fp=>typeof fp!=='string'||!fingerprintPattern.test(fp)))
    throw new Error('Invalid desktop-control policy scope');
  return writePolicy({enabled,scope,allowedBrowsers:[...new Set(allowedBrowsers)],rememberBrowser},{directory});
}
export function disableDesktopPolicy({directory=configDir}={}){
  let current;
  try{current=readDesktopPolicy({directory});}
  catch{return {configured:false,enabled:false,invalid:true};}
  if(!current.configured)return {...unconfigured(),enabled:false};
  // Preserve the approved browsers and scope so a later explicit desktop-allow
  // can re-enable the same scope; existing OS-vault grants are untouched.
  return writePolicy({...current,enabled:false},{directory});
}
export async function requireDesktopPolicy({directory=configDir}={}){
  const policy=readDesktopPolicy({directory});
  if(!policy.configured||!policy.enabled)disabled();
  return policy;
}
export async function desktopPolicyDecision(fingerprint,{directory=configDir}={}){
  let policy;
  try{policy=await requireDesktopPolicy({directory});}
  catch(error){
    return {allowed:false,enabled:false,reason:error.message==='desktop_policy_disabled'?'disabled':'policy_unavailable'};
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
export function rememberDesktopBrowser(fingerprint,{directory=configDir}={}){
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))throw new Error('Invalid browser fingerprint');
  const policy=readDesktopPolicy({directory});
  if(!policy.configured||!policy.enabled)disabled();
  if(policy.allowedBrowsers.includes(fp))
    return {added:false,count:policy.allowedBrowsers.length};
  if(policy.allowedBrowsers.length>=MAX_BROWSERS)
    throw new Error('The desktop browser allowlist is full');
  const next=writePolicy({...policy,allowedBrowsers:[...policy.allowedBrowsers,fp]},{directory});
  return {added:true,count:next.allowedBrowsers.length};
}
export function forgetDesktopBrowser(fingerprint,{directory=configDir}={}){
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))throw new Error('Invalid browser fingerprint');
  const policy=readDesktopPolicy({directory});
  if(!policy.configured)return {removed:false,count:0};
  if(!policy.allowedBrowsers.includes(fp))
    return {removed:false,count:policy.allowedBrowsers.length};
  const next=writePolicy({...policy,
    allowedBrowsers:policy.allowedBrowsers.filter(item=>item!==fp)},{directory});
  return {removed:true,count:next.allowedBrowsers.length};
}
// Revocation is a local owner action. It removes the remembered browser and
// records the denial so an automatic policy can never reclaim the grant.
export function revokeDesktopBrowser(fingerprint,{directory=configDir}={}){
  let desktop;
  try{desktop=forgetDesktopBrowser(fingerprint,{directory});}
  catch{desktop={removed:false,count:0,policyInvalid:true};}
  const state=denyAutoApprove(fingerprint,{directory});
  const fp=String(fingerprint).toLowerCase();
  return {...desktop,denied:state.denied.includes(fp),deniedCount:state.denied.length};
}
