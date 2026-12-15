// Owner-local policy for automatic encrypted terminal approvals.
// The policy is the only source of the fixed terminal tool scope. It grants
// command execution as the local user when explicitly enabled; the browser
// and relay cannot widen the scope or enable it remotely.
import {randomUUID} from 'node:crypto';
import {chmodSync,closeSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import process from 'node:process';
import {configDir} from './env.mjs';
import {readAutoApprove,denyAutoApprove} from './e2ee-auto-approve.mjs';
import {TERMINAL_E2EE_TOOLS,exactTerminalTools} from '../e2ee-terminal-scope.mjs';

export {TERMINAL_E2EE_TOOLS};
export const TERMINAL_POLICY_FILE='e2ee-terminal-policy.json';
export const TERMINAL_POLICY_VERSION=1;
const MAX_BYTES=65536,MAX_BROWSERS=256;
const fingerprintPattern=/^[a-f0-9]{64}$/;
const storedFields=['version','enabled','tools','allowedBrowsers','rememberBrowser'];
const unavailable=()=>{throw new Error('terminal_policy_unavailable');};
const disabled=()=>{throw new Error('terminal_policy_disabled');};
const filePath=directory=>join(directory,TERMINAL_POLICY_FILE);
const exactTools=exactTerminalTools;
const unconfigured=()=>Object.freeze({configured:false,version:TERMINAL_POLICY_VERSION,enabled:false,
  tools:Object.freeze([...TERMINAL_E2EE_TOOLS]),allowedBrowsers:Object.freeze([]),rememberBrowser:false});
function privateFile(stat){
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size<=0||stat.size>MAX_BYTES)unavailable();
  if(process.platform!=='win32'){
    if((stat.mode&0o077)!==0)unavailable();
    const uid=process.getuid?.();
    if(Number.isSafeInteger(uid)&&stat.uid!==uid)unavailable();
  }
}
function parsePolicy(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||
      Object.keys(value).sort().join(',')!==[...storedFields].sort().join(','))unavailable();
  if(value.version!==TERMINAL_POLICY_VERSION||typeof value.enabled!=='boolean'||
      !exactTools(value.tools)||!Array.isArray(value.allowedBrowsers)||
      value.allowedBrowsers.length>MAX_BROWSERS||
      new Set(value.allowedBrowsers).size!==value.allowedBrowsers.length||
      value.allowedBrowsers.some(fp=>typeof fp!=='string'||!fingerprintPattern.test(fp))||
      typeof value.rememberBrowser!=='boolean')unavailable();
  return Object.freeze({configured:true,version:TERMINAL_POLICY_VERSION,enabled:value.enabled,
    tools:Object.freeze([...TERMINAL_E2EE_TOOLS]),
    allowedBrowsers:Object.freeze([...value.allowedBrowsers].sort()),
    rememberBrowser:value.rememberBrowser});
}
const stored=policy=>({version:TERMINAL_POLICY_VERSION,enabled:policy.enabled===true,tools:[...TERMINAL_E2EE_TOOLS],
  allowedBrowsers:[...new Set(policy.allowedBrowsers||[])].filter(fp=>fingerprintPattern.test(fp)).sort(),
  rememberBrowser:policy.rememberBrowser===true});
function writePolicy(policy,{directory=configDir}={}){
  const value=stored(policy);
  parsePolicy(value);
  mkdirSync(directory,{recursive:true,mode:0o700});
  const dest=filePath(directory),temporary=join(directory,'.remcp-terminal-policy-'+randomUUID()+'.tmp');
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
  return readTerminalPolicy({directory});
}
export function readTerminalPolicy({directory=configDir}={}){
  let stat;
  try{stat=lstatSync(filePath(directory));}
  catch(error){if(error.code==='ENOENT')return unconfigured();throw unavailable();}
  try{privateFile(stat);return parsePolicy(JSON.parse(readFileSync(filePath(directory),'utf8')));}
  catch{unavailable();}
}
export function setTerminalPolicy({allowedBrowsers=[],rememberBrowser=false,enabled=true},{directory=configDir}={}){
  if(typeof enabled!=='boolean'||typeof rememberBrowser!=='boolean'||
      !Array.isArray(allowedBrowsers)||allowedBrowsers.length>MAX_BROWSERS||
      allowedBrowsers.some(fp=>typeof fp!=='string'||!fingerprintPattern.test(fp)))
    throw new Error('Invalid terminal policy scope');
  return writePolicy({enabled,allowedBrowsers:[...new Set(allowedBrowsers)],rememberBrowser},{directory});
}
export function disableTerminalPolicy({directory=configDir}={}){
  let current;
  try{current=readTerminalPolicy({directory});}catch{return {configured:false,enabled:false,invalid:true};}
  if(!current.configured)return {...unconfigured(),enabled:false};
  return writePolicy({...current,enabled:false},{directory});
}
export async function requireTerminalPolicy({directory=configDir}={}){
  const policy=readTerminalPolicy({directory});
  if(!policy.configured||!policy.enabled)disabled();
  return policy;
}
export async function terminalPolicyDecision(fingerprint,{directory=configDir}={}){
  let policy;
  try{policy=await requireTerminalPolicy({directory});}
  catch(error){return {allowed:false,enabled:false,reason:error.message==='terminal_policy_disabled'?'disabled':'policy_unavailable'};}
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))return {allowed:false,enabled:true,reason:'invalid_fingerprint',policy};
  if(readAutoApprove({directory}).denied.includes(fp))return {allowed:false,enabled:true,denied:true,reason:'denied',policy};
  if(!policy.rememberBrowser)return {allowed:false,enabled:true,denied:false,reason:'remember_disabled',policy};
  if(!policy.allowedBrowsers.includes(fp))return {allowed:false,enabled:true,denied:false,reason:'browser_not_allowed',policy};
  return {allowed:true,enabled:true,denied:false,reason:'remembered',policy};
}
export function rememberTerminalBrowser(fingerprint,{directory=configDir}={}){
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))throw new Error('Invalid browser fingerprint');
  const policy=readTerminalPolicy({directory});
  if(!policy.configured||!policy.enabled)disabled();
  if(policy.allowedBrowsers.includes(fp))return {added:false,count:policy.allowedBrowsers.length};
  if(policy.allowedBrowsers.length>=MAX_BROWSERS)throw new Error('The terminal browser allowlist is full');
  const next=writePolicy({...policy,allowedBrowsers:[...policy.allowedBrowsers,fp]},{directory});
  return {added:true,count:next.allowedBrowsers.length};
}
export function forgetTerminalBrowser(fingerprint,{directory=configDir}={}){
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!fingerprintPattern.test(fp))throw new Error('Invalid browser fingerprint');
  const policy=readTerminalPolicy({directory});
  if(!policy.configured)return {removed:false,count:0};
  if(!policy.allowedBrowsers.includes(fp))return {removed:false,count:policy.allowedBrowsers.length};
  const next=writePolicy({...policy,allowedBrowsers:policy.allowedBrowsers.filter(item=>item!==fp)},{directory});
  return {removed:true,count:next.allowedBrowsers.length};
}
export function revokeTerminalBrowser(fingerprint,{directory=configDir}={}){
  let terminal;
  try{terminal=forgetTerminalBrowser(fingerprint,{directory});}
  catch{terminal={removed:false,count:0,policyInvalid:true};}
  const state=denyAutoApprove(fingerprint,{directory});
  return {...terminal,denied:state.denied.includes(String(fingerprint).toLowerCase()),deniedCount:state.denied.length};
}
