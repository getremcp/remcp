// The only installed-agent factory. No grant creation at startup.
import {localWindowsFileStorage} from './local-storage.mjs';
import {openPersistedWindowsFileAccess} from './provider.mjs';
import {e2eePairingBinding} from '../e2ee-identity.mjs';
import {validGrantId,validDigest} from './contract.mjs';
export async function prepareLocalWindowsFileAccess(config,profile,{report=message=>console.error(message)}={}){
 if(process.platform!=='win32'||process.arch!=='x64'||config?.e2eeIdentity!==true||!profile?.identity)return null;
 let provider,storage;
 try{
  storage=await localWindowsFileStorage(config);const {authority}=storage;
  const grant=await authority.load(),peer=await profile.getPeer(grant.clientFingerprint);
  if(!peer||peer.mode!=='windows-files-read'||!validGrantId(peer.fileGrantId)||!validDigest(peer.fileRootIdentity)||peer.fileGrantId!==grant.grantId||peer.fileRoot!==grant.root||peer.fileRootIdentity!==grant.rootIdentity||peer.publicKey!==grant.clientPublicKey)throw Error('owner grant mismatch');
  provider=await openPersistedWindowsFileAccess({identity:profile.identity,deviceId:config.deviceId,pairing:e2eePairingBinding(config),authority});
  return Object.freeze({...provider,close:()=>{try{provider.close();}finally{storage.close();}}});
 }catch(error){try{provider?.close();}finally{storage?.close();}if(error?.code!=='ENOENT')report('Windows E2EE file grant unavailable; dedicated file access remains disabled.');return null;}
}
