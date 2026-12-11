// Shared two-store coordinator; caller supplies a pinned local namespace.
import {realpath,lstat} from 'node:fs/promises';
import {createE2eeVault} from '../e2ee-vault.mjs';
import {withE2eeVaultMutation} from '../e2ee-vault-lock.mjs';
import {e2eePairingBinding} from '../e2ee-identity.mjs';
import {e2eeFingerprint} from '../../agent-e2ee-crypto.mjs';
import {WINDOWS_FILE_MODE,WINDOWS_FILE_TOOLS,validDigest} from './contract.mjs';
const deny=()=>{throw Error('windows_owner_coordination_refused');};
// Lock order is owner then grant; do not invoke owner mutation recursively.
export async function createOwnerCoordinator({ownerDirectory,authority,config,checkLocation}){
 if(process.platform!=='win32'||process.arch!=='x64'||config?.e2eeIdentity!==true||typeof ownerDirectory!=='string'||typeof checkLocation!=='function'||!authority)deny();
 await checkLocation();
 const pinned=await lstat(ownerDirectory,{bigint:true});if(!pinned.isDirectory()||pinned.isSymbolicLink())deny();
 const pairing=e2eePairingBinding(config),vault=createE2eeVault({directory:ownerDirectory});
 const checkDirectory=async()=>{await checkLocation();const s=await lstat(ownerDirectory,{bigint:true});if(!s.isDirectory()||s.isSymbolicLink()||s.dev!==pinned.dev||s.ino!==pinned.ino||s.birthtimeNs!==pinned.birthtimeNs||await realpath(ownerDirectory)!==ownerDirectory)deny();};
 const read=async()=>{await checkDirectory();const r=await vault.read();if(!r||r.version!==1||r.deviceId!==config.deviceId||r.pairing!==pairing||e2eePairingBinding(config)!==pairing||typeof r.identity?.publicKey!=='string'||!Array.isArray(r.peers)||r.peers.length>32||new Set(r.peers.map(p=>p?.fingerprint)).size!==r.peers.length)deny();return r;};
 const commit=async r=>{await checkDirectory();await vault.write(r);if(JSON.stringify(await read())!==JSON.stringify(r))deny();};
 const owned=(r,fp)=>{const windows=r.peers.filter(p=>p.mode===WINDOWS_FILE_MODE);if(windows.some(p=>p.fingerprint!==fp)||r.peers.some(p=>p.fingerprint===fp&&p.mode!==WINDOWS_FILE_MODE))deny();};
 return Object.freeze({authority:Object.freeze({load:authority.load,assertCurrent:authority.assertCurrent}),
  approve:async({root,clientPublicKey,clientFingerprint,ttlMs,signal})=>{
   if(!validDigest(clientFingerprint)||await e2eeFingerprint(clientPublicKey)!==clientFingerprint)deny();
   return withE2eeVaultMutation(ownerDirectory,async()=>{
    const record=await read();owned(record,clientFingerprint);if(record.peers.length>=32&&!record.peers.some(p=>p.fingerprint===clientFingerprint))deny();signal?.throwIfAborted();
    const deviceFingerprint=await e2eeFingerprint(record.identity.publicKey);
    // Grant anchor is blocked before the owner peer is written and verified.
    // Only then is the new grant activated. Interrupted writes cannot open it.
    return authority.approve({root,deviceId:config.deviceId,deviceFingerprint,pairing,clientPublicKey,clientFingerprint,ttlMs},async grant=>{
     signal?.throwIfAborted();const current=await read();if(JSON.stringify(current)!==JSON.stringify(record))deny();
     const peer={fingerprint:clientFingerprint,publicKey:clientPublicKey,mode:WINDOWS_FILE_MODE,tools:[...WINDOWS_FILE_TOOLS],fileRoot:grant.root,fileRootIdentity:grant.rootIdentity,fileGrantId:grant.grantId};
     await commit({...record,peers:[...record.peers.filter(p=>p.fingerprint!==clientFingerprint),peer]});signal?.throwIfAborted();
    });
   });
  },
  revokeAll:async()=>withE2eeVaultMutation(ownerDirectory,async()=>{
   // Block first even if owner peer was already removed or rolled back.
   await authority.revoke();const record=await read();await commit({...record,peers:record.peers.filter(p=>p.mode!==WINDOWS_FILE_MODE)});
  }),
  revoke:async fingerprint=>{
   if(!validDigest(fingerprint))deny();
   return withE2eeVaultMutation(ownerDirectory,async()=>{
    const record=await read();owned(record,fingerprint);
    // Block the independent anchor FIRST. Restoring owner ciphertext alone
    // must not resurrect access. If the owner write fails, report failure.
    await authority.revoke();await commit({...record,peers:record.peers.filter(p=>p.fingerprint!==fingerprint)});
   });
  }
 });
}
