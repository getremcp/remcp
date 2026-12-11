// Shared local Windows grant storage. Callers must pin a private location.
import path from 'node:path';
import {realpath,lstat,open} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {createE2eeVault} from '../e2ee-vault.mjs';
import {openWindowsE2eeVaultCiphertext} from './grant-dpapi.mjs';
import {withE2eeVaultMutation} from '../e2ee-vault-lock.mjs';
import {e2eeFingerprint} from '../../agent-e2ee-crypto.mjs';
import {captureWindowsRoot} from './provider.mjs';
import {rootValid,validDigest as fingerprint,validGrantId,exact} from './contract.mjs';
const deny=()=>{throw Error('windows_file_grant_unavailable');};
const TYPE='remcp-experimental-windows-files-read-v3',MAX_AGE=24*60*60*1000;
const directoryIdentity=s=>[s.dev,s.ino,s.birthtimeNs].map(String).join(':');
async function validate(g,now=Date.now()){
 if(!exact(g,'type,grantId,root,rootIdentity,deviceId,deviceFingerprint,pairing,clientPublicKey,clientFingerprint,issuedAt,expiresAt')||g.type!==TYPE||!validGrantId(g.grantId)||!rootValid(g.root)||!fingerprint(g.rootIdentity)||typeof g.deviceId!=='string'||g.deviceId.length<5||g.deviceId.length>128||/[^A-Za-z0-9:_-]/.test(g.deviceId)||!fingerprint(g.deviceFingerprint)||!fingerprint(g.pairing)||!fingerprint(g.clientFingerprint)||typeof g.clientPublicKey!=='string'||!Number.isSafeInteger(g.issuedAt)||!Number.isSafeInteger(g.expiresAt)||g.issuedAt>now||g.expiresAt<=now||g.expiresAt-g.issuedAt>MAX_AGE||g.expiresAt<=g.issuedAt)deny();
 if(await e2eeFingerprint(g.clientPublicKey)!==g.clientFingerprint)deny();return Object.freeze({...g});
}
export async function createWindowsGrantStorage(directory,{anchor,checkLocation}){
 if(process.platform!=='win32'||process.arch!=='x64'||typeof directory!=='string'||!path.isAbsolute(directory)||typeof checkLocation!=='function'||!anchor)deny();
 await checkLocation();
 const stat=await lstat(directory,{bigint:true});if(!stat.isDirectory()||stat.isSymbolicLink()||await realpath(directory)!==directory)deny();
 const pinnedDirectory=directoryIdentity(stat);
 const vault=createE2eeVault({directory,profile:'device'});
 const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
 const checkDirectory=async()=>{await checkLocation();const current=await lstat(directory,{bigint:true});if(!current.isDirectory()||current.isSymbolicLink()||directoryIdentity(current)!==pinnedDirectory||await realpath(directory)!==directory)deny();};
 const file=path.join(directory,'e2ee-device.dpapi'),limit=128*1024;
 // Only cache public authorization metadata, not private keys. Re-read the
 // bounded ciphertext from disk on EVERY check; no TTL/stat-only shortcut.
 // Exact bytes must match. A failed/missing read invalidates the cache.
 let cached=null;
 const stamp=s=>[directoryIdentity(s),String(s.size),String(s.mtimeNs),String(s.ctimeNs)].join(':');
 const readCipher=async()=>{
  await checkDirectory();const before=await lstat(file,{bigint:true});
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.size<1n||before.size>BigInt(limit))deny();
  const h=await open(file,'r');try{
   const first=await h.stat({bigint:true});if(stamp(first)!==stamp(before))deny();
   const bytes=Buffer.alloc(Number(first.size)+1);let n=0;
   while(n<bytes.length){const r=await h.read(bytes,n,bytes.length-n,n);if(!r.bytesRead)break;n+=r.bytesRead;}
   if(n!==Number(first.size)||stamp(await h.stat({bigint:true}))!==stamp(first)||stamp(await lstat(file,{bigint:true}))!==stamp(first))deny();
   await checkDirectory();return bytes.subarray(0,n);
  }finally{await h.close();}
 };
 // Serialize local readers so two cache misses cannot publish stale metadata
 // out of order. Cross-process writes are observed through exact byte reads.
 let readTail=Promise.resolve();
 const load=()=>{
  const job=readTail.then(async()=>{try{
   const expected=await anchor.read(),cipher=await readCipher();
   if(expected!==digest(cipher))deny();
   const grant=cached?.cipher.equals(cipher)?await validate(cached.grant):await validate(await openWindowsE2eeVaultCiphertext({directory,ciphertext:cipher.toString('utf8')}));
   if(!(await readCipher()).equals(cipher)||await anchor.read()!==expected)deny();
   cached={cipher,grant};return grant;
  }catch{cached=null;deny();}});
  readTail=job.catch(()=>{});return job;
 };
 const save=async(record,beforeActivate)=>{
  cached=null;await checkDirectory();
  // Invalidate prior authority BEFORE mutating the DPAPI file. A crash or
  // interrupted approval between the two stores must leave a blocked grant.
  await anchor.block();
  await vault.write(record);
  const cipher=await readCipher();
  const saved=await openWindowsE2eeVaultCiphertext({directory,ciphertext:cipher.toString('utf8')});
  if(JSON.stringify(saved)!==JSON.stringify(record)||!(await readCipher()).equals(cipher))deny();
  if(record.revoked!==true){
   await beforeActivate?.(record);
   if(!(await readCipher()).equals(cipher))deny();
   await anchor.commit(digest(cipher));
  }
  cached=null;
 };
 return Object.freeze({load,assertCurrent:async expected=>{
  const current=await load();if(JSON.stringify(current)!==JSON.stringify(expected))deny();
 },approve:async({root,deviceId,deviceFingerprint,pairing,clientPublicKey,clientFingerprint,ttlMs=MAX_AGE},beforeActivate)=>{
  if(beforeActivate!==undefined&&typeof beforeActivate!=='function')deny();
  if(!rootValid(root)||!Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>MAX_AGE||!fingerprint(deviceFingerprint)||!fingerprint(pairing)||!fingerprint(clientFingerprint)||await e2eeFingerprint(clientPublicKey)!==clientFingerprint)deny();
  return withE2eeVaultMutation(directory,async()=>{
   await checkDirectory();const rootIdentity=await captureWindowsRoot(root),issuedAt=Date.now();
   const record=await validate({type:TYPE,grantId:randomUUID(),root,rootIdentity,deviceId,deviceFingerprint,pairing,clientPublicKey,clientFingerprint,issuedAt,expiresAt:issuedAt+ttlMs});
   await save(record,beforeActivate);return record;
  });
 },revoke:async()=>withE2eeVaultMutation(directory,async()=>{
  // Revocation persists as a tombstone; only a new local approval can replace it.
  await save({type:TYPE,revoked:true,revocationId:randomUUID()});
 })});
}
