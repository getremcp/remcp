// Installed-agent factory for the dedicated Windows read-only provider.
// A grant may be created after the agent started (automatic files approval),
// so the provider is opened lazily from the local DPAPI grant store on demand.
import {localWindowsFileStorage} from './local-storage.mjs';
import {openPersistedWindowsFileAccess} from './provider.mjs';
import {bindWindowsFileAccess,e2eePairingBinding} from '../e2ee-identity.mjs';
import {WINDOWS_FILE_MODE,validGrantId,validDigest} from './contract.mjs';
const deny=()=>{throw Error('windows_file_access_unavailable');};
const fields=peer=>JSON.stringify([peer?.fingerprint,peer?.publicKey,peer?.mode,peer?.fileRoot,
  peer?.fileRootIdentity,peer?.fileGrantId,Array.isArray(peer?.tools)?[...peer.tools].sort():null]);
export async function prepareLocalWindowsFileAccess(config,profile,{report=message=>console.error(message)}={}){
 if(process.platform!=='win32'||process.arch!=='x64'||config?.e2eeIdentity!==true||!profile?.identity)return null;
 if(!config.deviceId||!config.deviceToken||!config.serverUrl)return null;
 let active=null,opening=null,closed=false;
 const closeActive=async()=>{
  const current=active;active=null;
  if(!current)return;
  try{current.close?.();}catch{}
 };
 async function loadBound(fingerprint,candidate){
  if(closed)return null;
  if(!candidate||candidate.mode!==WINDOWS_FILE_MODE){
   if(active?.peer?.fingerprint===fingerprint)await closeActive();
   return candidate;
  }
  if(!validGrantId(candidate.fileGrantId)||!validDigest(candidate.fileRootIdentity))return null;
  if(active&&fields(active.peer)===fields(candidate)){
   try{return await active.getPeer(fingerprint);}catch{await closeActive();return null;}
  }
  // Never hand one opening promise to a different fingerprint. After the
  // active open settles, retry against the latest vault state.
  if(opening){await opening.catch(()=>null);return loadBound(fingerprint,candidate);}
  opening=(async()=>{
   await closeActive();
   let storage,provider,bound=null,transferred=false;
   try{
    storage=await localWindowsFileStorage(config);
    const grant=await storage.authority.load();
    if(!grant||grant.clientFingerprint!==fingerprint)return null;
    provider=await openPersistedWindowsFileAccess({identity:profile.identity,deviceId:config.deviceId,
      pairing:e2eePairingBinding(config),authority:storage.authority});
    if(fields(provider.peer)!==fields(candidate))return null;
    const owned=await profile.getPeer(fingerprint);
    if(fields(owned)!==fields(provider.peer))return null;
    bound=bindWindowsFileAccess(config,profile,{
      ...provider,
      close:()=>{try{provider.close();}finally{try{storage.close?.();}catch{}}},
    });
    if(closed)return null;
    active=bound;transferred=true;
    try{return await bound.getPeer(fingerprint);}
    catch{await closeActive();return null;}
   }catch(error){
    if(error?.code)report('Windows E2EE file access unavailable; dedicated file access remains disabled.');
    return null;
   }finally{
    opening=null;
    if(!transferred){
     try{bound?.close?.();}catch{}
     if(!bound){
      try{provider?.close?.();}catch{}
      try{storage?.close?.();}catch{}
     }
    }
   }
  })();
  return opening;
 }
 const manager=Object.freeze({
  dynamic:true,
  pairing:e2eePairingBinding(config),
  deviceFingerprint:profile.identity.fingerprint,
  async getPeer(fingerprint){
   if(closed)return null;
   let peer;
   try{peer=await profile.getPeer(fingerprint);}catch{return null;}
   if(!peer)return null;
   if(peer.mode===WINDOWS_FILE_MODE)return loadBound(fingerprint,peer);
   if(active?.peer?.fingerprint===fingerprint)await closeActive();
   return peer;
  },
  access:Object.freeze({
   getRuntimeState(peer){
    if(closed||!active||fields(active.peer)!==fields(peer))return {mcp:null,runtimeDown:true};
    return active.access.getRuntimeState(peer);
   },
   async assertCurrent(peer,mcp){
    if(closed||!active||fields(active.peer)!==fields(peer))deny();
    const accepted=await active.access.assertCurrent(peer,mcp);
    if(accepted!==true)deny();
    return true;
   },
  }),
  async close(){closed=true;await closeActive();},
 });
 return manager;
}
