// A small, bounded request/reply transport. No ACL decision is cached.
import {randomBytes} from 'node:crypto';
const refused=()=>Error('windows_file_storage_acl_refused');
export function createAclLineVerifier(child,{timeoutMs=15000}={}){
 let closed=false,pending=null,buffer='';
 const settle=(error,result)=>{
  const job=pending;if(!job)return;
  pending=null;clearTimeout(job.timer);
  if(error)job.reject(error);else job.resolve(result);
 };
 const close=()=>{
  if(closed)return;closed=true;settle(refused());
  buffer='';child.stdin.destroy();child.kill();
 };
 child.on('error',close);child.on('close',close);
 child.stdin.on('error',close);child.stdout.on('error',close);
 child.stdout.on('data',chunk=>{
  if(closed)return;
  buffer+=chunk.toString('utf8');
  if(buffer.length>128)return close();
  const end=buffer.indexOf('\n');if(end<0)return;
  const line=buffer.slice(0,end).replace(/\r$/,'');
  buffer=buffer.slice(end+1);
  if(!pending||buffer)return close();
  const reply=/^([a-f0-9]{32}) (ACL_OK|ACL_DENIED)(?: ([a-f0-9]{64}))?$/.exec(line);
  if(!reply||reply[1]!==pending.id)return close();
  if(reply[2]==='ACL_DENIED'){
   if(reply[3]!==undefined)return close();
   settle(refused());return;
  }
  if(pending.readAnchor){
   if(reply[3]===undefined)return close();
   settle(null,reply[3]);
  }else if(reply[3]===undefined)settle(null,true);else close();
 });
 const check=input=>{
  if(closed||pending||!input||typeof input!=='object'||Array.isArray(input)||Object.hasOwn(input,'requestId'))return Promise.reject(refused());
  const id=randomBytes(16).toString('hex');
  let body;try{body=JSON.stringify({...input,requestId:id});}catch{return Promise.reject(refused());}
  if(typeof body!=='string'||Buffer.byteLength(body)>8192)return Promise.reject(refused());
  return new Promise((resolve,reject)=>{
   pending={id,resolve,reject,readAnchor:input.readAnchor===true,timer:setTimeout(close,timeoutMs)};
   try{child.stdin.write(body+'\n',error=>{if(error)close();});}catch{close();}
  });
 };
 return Object.freeze({check,close});
}
