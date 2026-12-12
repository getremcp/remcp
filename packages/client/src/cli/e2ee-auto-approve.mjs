// Owner-selected automatic approval for the owner's own browser enrollments.
// Default off. The explicit local setting is the consent; AI assistant grants
// are never auto-approved and revoked browser fingerprints stay denied.
import {chmodSync,lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {configDir} from './env.mjs';

const FILE='e2ee-auto-approve.json',VERSION=1,MAX=65536,FP=/^[0-9a-f]{64}$/;
const filePath=directory=>join(directory,FILE);
const empty=()=>({enabled:false,denied:[]});
function valid(value){
  return value&&typeof value==='object'&&!Array.isArray(value)&&
    value.version===VERSION&&typeof value.enabled==='boolean'&&
    Array.isArray(value.denied)&&value.denied.length<=256&&
    value.denied.every(fp=>typeof fp==='string'&&FP.test(fp));
}
export function readAutoApprove({directory=configDir}={}){
  try{
    const path=filePath(directory),stat=lstatSync(path);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size<=0||stat.size>MAX||
        (process.platform!=='win32'&&(stat.mode&0o077)!==0))return empty();
    const value=JSON.parse(readFileSync(path,'utf8'));
    if(!valid(value))return empty();
    return {enabled:value.enabled,denied:[...new Set(value.denied)].sort()};
  }catch{return empty();}
}
function write(value,{directory=configDir}={}){
  mkdirSync(directory,{recursive:true,mode:0o700});
  const path=filePath(directory);
  const bytes=Buffer.from(JSON.stringify({version:VERSION,enabled:value.enabled===true,
    denied:[...new Set(value.denied)].filter(fp=>FP.test(fp)).sort()})+'\n');
  writeFileSync(path,bytes,{mode:0o600,flag:'w'});
  try{chmodSync(path,0o600);}catch{}
}
export function setAutoApprove(enabled,{directory=configDir}={}){
  if(typeof enabled!=='boolean')throw new Error('Invalid auto-approve setting');
  const current=readAutoApprove({directory});
  write({enabled,denied:current.denied},{directory});
  return {...readAutoApprove({directory}),path:filePath(directory)};
}
export function denyAutoApprove(fingerprint,{directory=configDir}={}){
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  if(!FP.test(fp))throw new Error('Invalid browser fingerprint');
  const current=readAutoApprove({directory});
  if(current.denied.includes(fp))return {...current,path:filePath(directory)};
  write({enabled:current.enabled,denied:[...current.denied,fp]},{directory});
  return {...readAutoApprove({directory}),path:filePath(directory)};
}
export function autoApproveDecision(fingerprint,{directory=configDir}={}){
  const state=readAutoApprove({directory});
  const fp=typeof fingerprint==='string'?fingerprint.toLowerCase():'';
  return {enabled:state.enabled&&FP.test(fp)&&!state.denied.includes(fp),state};
}
