// Establish an OS-vault identity automatically; never silently replace one.
// First browser trust still requires independent owner-local consent.
import {initializeDeviceE2ee,loadDeviceE2eeProfile} from './e2ee-identity.mjs';
const vaultUnavailable=error=>/^E2EE OS vault unavailable or locked;/.test(String(error?.message||''));

// Wait for the signed-in owner to unlock the OS vault; never retry pairing
// mismatches, missing/corrupt identities, or authorization errors.
async function withOwnerVault(task,{report,delay}){
  let retries=0;
  for(;;){
    try{return await task();}catch(error){
      if(!vaultUnavailable(error))throw error;
      if(retries===0)report('ReMCP E2EE: owner OS vault unavailable or locked. '+
        (process.platform==='linux'
          ? 'Check Secret Service and unlock the login keyring in the owner session; automatic login may leave it locked. '
          : 'Check the signed-in owner session and unlock the OS vault. ')+
        'Retrying automatically with no unencrypted fallback.');
      const backoff=Math.min(30_000,3_000*2**Math.min(retries,4));
      retries++;
      await delay(backoff);
    }
  }
}
export async function prepareAgentE2eeProfile(config,{
  initialize=initializeDeviceE2ee,load=loadDeviceE2eeProfile,
  report=message=>console.error(message),
  delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
  environment=process.env,
}={}){
  if(config.e2eeIdentity!==undefined&&typeof config.e2eeIdentity!=='boolean')
    throw new Error('Invalid persisted E2EE identity: expected boolean');
  if(config.requireE2ee!==undefined&&typeof config.requireE2ee!=='boolean')
    throw new Error('Invalid persisted E2EE requirement: expected boolean');
  if(environment.REMCP_REQUIRE_E2EE!==undefined&&
      !['0','1'].includes(environment.REMCP_REQUIRE_E2EE))
    throw new Error('Invalid REMCP_REQUIRE_E2EE: expected 0 or 1');
  const retry={report,delay};
  const loadRequired=async cfg=>{
    const profile=await load(cfg);
    if(!profile)throw new Error('E2EE identity missing; refusing transport downgrade');
    return profile;
  };
  if(config.e2eeIdentity===true){
    // Autologin can start before Secret Service / Keychain is unlocked.
    // An established encrypted identity is mandatory and never regenerated.
    return withOwnerVault(()=>loadRequired(config),retry);
  }
  if(!config.deviceId||!config.deviceToken||!config.serverUrl)return null;
  const strict=config.requireE2ee===true||environment.REMCP_REQUIRE_E2EE==='1';
  let fenceStarted=false,fenceComplete=false;
  const beforeCommit=async()=>{
    if(fenceStarted)throw new Error('E2EE identity fence already entered');
    fenceStarted=true;
    if(typeof config.persistState!=='function')throw new Error('Persistent owner config is required for E2EE initialization');
    await config.persistState({e2eeIdentity:true});
    fenceComplete=true;
  };
  const establish=async()=>{
    try{
      await initialize(config,{beforeCommit});
      if(!fenceComplete)throw new Error('E2EE initializer did not establish its no-downgrade fence');
    }catch(error){
      // An uncertain write or failed marker persistence is not a pre-commit
      // vault lock. Do not retry initialization or return an unencrypted
      // profile after entering the fence. A restart may read the same key.
      if(fenceStarted)throw new Error('E2EE identity commit uncertain; refusing transport downgrade',{cause:error});
      throw error;
    }
  };
  if(strict){
    await withOwnerVault(establish,retry);
  }else{
    try{await establish();}catch(error){
      // Preserve legacy compatibility only before the identity write fence.
      if(!vaultUnavailable(error))throw error;
      report('Automatic encrypted connection unavailable: unlock the owner OS vault. No encryption identity was replaced.');
      return null;
    }
  }
  const next={...config,e2eeIdentity:true};
  return strict?withOwnerVault(()=>loadRequired(next),retry):loadRequired(next);
}
