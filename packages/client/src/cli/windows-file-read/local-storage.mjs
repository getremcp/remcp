// Fixed owner-local namespace. No remote request supplies a storage path.
import path from 'node:path';
import {lstat,realpath,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {configDir} from '../env.mjs';
import {createWindowsGrantStorage} from './grant-storage.mjs';
import {createOwnerCoordinator} from './owner-coordinator.mjs';
import {validDigest} from './contract.mjs';
import {createWindowsStorageAclVerifier} from './storage-acl.mjs';
const deny=()=>{throw Error('windows_file_local_storage_unavailable');};
const run=promisify(execFile);
const stamp=s=>[s.dev,s.ino,s.birthtimeNs].map(String).join(':');
export async function localWindowsFileStorage(config,{create=false}={}){
 if(process.platform!=='win32'||process.arch!=='x64'||config?.e2eeIdentity!==true)deny();
 const ownerDirectory=path.resolve(configDir),directory=path.join(ownerDirectory,'windows-file-read-v1');
 const checkDir=async p=>{const s=await lstat(p,{bigint:true});if(!s.isDirectory()||s.isSymbolicLink()||await realpath(p)!==p)deny();return stamp(s);};
 const ownerStamp=await checkDir(ownerDirectory);
 if(create){try{await mkdir(directory,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}}
 const grantStamp=await checkDir(directory);
 const checkLocation=async()=>{if(await checkDir(ownerDirectory)!==ownerStamp||await checkDir(directory)!==grantStamp)deny();};
 // Independent of the child directory inode: restoring an old file or replacing
 // the directory cannot select a fresh registry namespace.
 const key='HKCU\\Software\\ReMCP\\WindowsFileReadV1\\'+createHash('sha256').update(ownerDirectory.toLowerCase()).digest('hex');
 const verifier=createWindowsStorageAclVerifier();
 const verifyAcl=async(requireAnchor=false,readAnchor=false)=>{await checkLocation();const value=await verifier.check({owner:ownerDirectory,grant:directory,registry:key.slice(5),requireAnchor,readAnchor});await checkLocation();return value;};
 try{
 await verifyAcl();
 const exe=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','reg.exe');
 const command=async args=>{await checkLocation();try{return (await run(exe,[...args,'/reg:64'],{windowsHide:true,timeout:10000,maxBuffer:16384,encoding:'utf8'})).stdout;}catch{deny();}};
 const readRaw=async()=>{const states=(await command(['query',key,'/v','State'])).split(/\r?\n/).map(line=>/^\s*State\s+REG_SZ\s+(blocked|[a-f0-9]{64})\s*$/.exec(line)).filter(Boolean);if(states.length!==1)deny();return states[0][1];};
 const set=async value=>{if(value!=='blocked'&&!validDigest(value))deny();await command(['add',key,'/v','State','/t','REG_SZ','/d',value,'/f']);if(await readRaw()!==value)deny();};
 const anchor=Object.freeze({read:async()=>{const v=await verifyAcl(true,true);if(!validDigest(v))deny();return v;},block:async()=>{await verifyAcl();await set('blocked');await verifyAcl(true);},commit:async digest=>{if(!validDigest(digest)||await readRaw()!=='blocked')deny();await verifyAcl(true);await set(digest);await verifyAcl(true);}});
 const authority=await createWindowsGrantStorage(directory,{anchor,checkLocation});
 return Object.freeze({...await createOwnerCoordinator({ownerDirectory,authority,config,checkLocation}),close:verifier.close});
 }catch(error){verifier.close();throw error;}
}
