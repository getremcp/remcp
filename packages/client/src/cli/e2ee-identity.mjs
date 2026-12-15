import {createHash,randomUUID} from 'node:crypto';
import {createE2eeIdentity,exportE2eeIdentity,importE2eeIdentity,e2eeFingerprint} from '../agent-e2ee-crypto.mjs';
import {createE2eeVault} from './e2ee-vault.mjs';
import {withE2eeVaultMutation} from './e2ee-vault-lock.mjs';
import {configDir} from './env.mjs';
import {requireFilesPolicy,filesPolicyDecision} from './e2ee-files-policy.mjs';
import {requireDesktopPolicy,desktopPolicyDecision,desktopToolsForScope} from './e2ee-desktop-policy.mjs';
import {requireTerminalPolicy,terminalPolicyDecision,TERMINAL_E2EE_TOOLS} from './e2ee-terminal-policy.mjs';
import {isFileReadMode,FILE_READ_TOOLS,validFileReadRoot,captureFileReadRootIdentity,assertAutoFileGrant,validWindowsFileReadGrant,WINDOWS_FILE_READ_MODE} from '../e2ee-file-read-policy.mjs';
import {exactTerminalTools} from '../e2ee-terminal-scope.mjs';

export function e2eePairingBinding(config){
  if(!config?.deviceId||typeof config.deviceToken!=='string'||!config.deviceToken||!config.serverUrl)
    throw new Error('A complete local device pairing is required for E2EE');
  return createHash('sha256').update(JSON.stringify([
    'remcp-device-pairing-v1',config.deviceId,new URL(config.serverUrl).href,config.deviceToken,
  ])).digest('hex');
}
// Each record (secret key and pinned client grants) is stored together in the
// OS vault. A relay/database write cannot add an authorized encryption peer.
export async function loadDeviceE2eeProfile(config,{directory=configDir,vault=createE2eeVault({directory})}={}) {
  if(config?.e2eeIdentity!==true)return null;
  const record=await vault.read();
  if(!record?.identity||record.deviceId!==config.deviceId||record.pairing!==e2eePairingBinding(config)||!Array.isArray(record.peers))
    throw new Error('E2EE identity missing from OS vault; refusing transport downgrade');
  const identity=await importE2eeIdentity(record.identity);
  // Read-only and control peers can use the same Windows authorization reader:
  // it still re-reads and validates the ciphertext snapshot on every lookup and
  // only reuses decrypted authorization metadata while that ciphertext and its
  // directory identity are byte-for-byte unchanged. File scopes keep their
  // existing dedicated mode handling.
  const optimizedModes=new Set(['windows-files-read','control','read']);
  const windowsPeers=new Map(record.peers.filter(peer=>optimizedModes.has(peer?.mode)).map(peer=>[peer.fingerprint,peer.mode]));
  const binding=e2eePairingBinding(config);
  const valid=current=>current?.deviceId===config.deviceId&&current.pairing===binding&&
    current.identity?.publicKey===identity.publicKey;
  return {identity,getPeer:async fingerprint=>{
    const canOptimize=Boolean(vault.readAuthorization);
    let optimized=canOptimize&&windowsPeers.has(fingerprint);
    let current=await (optimized?vault.readAuthorization():vault.read());
    if(!valid(current))return null;
    let peer=current.peers?.find(peer=>peer.fingerprint===fingerprint)||null;
    if(optimized&&peer&&peer.mode!==windowsPeers.get(fingerprint)){
      // A peer mode change is a vault mutation; fail back to a full read so
      // the decision cannot inherit the previous mode's metadata path.
      current=await vault.read();
      if(!valid(current))return null;
      peer=current.peers?.find(peer=>peer.fingerprint===fingerprint)||null;
      optimized=false;
    }
    if(peer&&canOptimize&&optimizedModes.has(peer.mode))windowsPeers.set(fingerprint,peer.mode);
    return peer;
  }};
}
export async function initializeDeviceE2ee(config,{directory=configDir,rotate=false,
  vault=createE2eeVault({directory}),beforeCommit}={}) {
  if(!config?.deviceId)throw new Error('Pair this computer before initializing E2EE');
  return withE2eeVaultMutation(directory,async()=>{
    const existing=await vault.read();
    if(existing&&rotate&&existing.peers?.some(peer=>peer?.mode===WINDOWS_FILE_READ_MODE))
      throw new Error('Revoke Windows file grants through coordinated local revocation before rotating the device identity');
    if(existing&&!rotate){
      if(existing.deviceId!==config.deviceId||existing.pairing!==e2eePairingBinding(config))
        throw new Error('OS vault belongs to another pairing; use local remcp e2ee rotate to revoke old peers');
      const identity=await importE2eeIdentity(existing.identity);
      await beforeCommit?.();
      return {publicKey:identity.publicKey,fingerprint:identity.fingerprint};
    }
    const identity=await createE2eeIdentity();
    const record={version:1,deviceId:config.deviceId,pairing:e2eePairingBinding(config),
      identity:await exportE2eeIdentity(identity),peers:[]};
    // The automatic caller persists its no-downgrade fence under this same
    // lock before a new identity can become durable, even with a lost ACK.
    await beforeCommit?.();
    await vault.write(record);
    return {publicKey:identity.publicKey,fingerprint:identity.fingerprint};
  });
}
// An annotation supplied by a local tool server is not enough to grant
// read access. The device owner must independently name every allowed tool.
export function parseE2eePeerTools(mode,raw) {
  const tools=raw===undefined?undefined:String(raw).split(',');
  if((mode==='read'||isFileReadMode(mode))&&!tools)throw new Error('Read-only E2EE peers require an explicit --tools allowlist');
  if(tools&&(!tools.length||tools.length>64||
      tools.some(name=>!/^[_a-z0-9]{1,80}$/.test(name))||new Set(tools).size!==tools.length))
    throw new Error('Invalid tool allowlist');
  if(isFileReadMode(mode)&&tools.some(name=>!FILE_READ_TOOLS.includes(name)))throw new Error('Invalid encrypted file-read tool allowlist');
  return tools;
}
export async function manageE2eePeer(config,action,flags,{directory=configDir,expectedDeviceKey,
  expectedFileRootIdentity,requireFilesAutoApproval=false,desktopScope,
  requireDesktopPolicyAutoApproval=false,requireDesktopPolicyScope=false,
  requireTerminalPolicyAutoApproval=false,requireTerminalPolicyScope=false,
  signal,assertActive,beginCommit,
  vault=createE2eeVault({directory})}={}) {
  if(!['trust','peers','revoke'].includes(action))throw new Error('Unknown E2EE peer action');
  const perform=async()=>{
    const record=await vault.read();
    if(!record||record.deviceId!==config.deviceId||record.pairing!==e2eePairingBinding(config))
      throw new Error('Initialize E2EE for this local pairing first');
    // A one-time browser code authenticates a specific device public key.
    // Reject local approval after rotation instead of trusting a new identity.
    if(expectedDeviceKey!==undefined&&record.identity?.publicKey!==expectedDeviceKey)
      throw new Error('E2EE device identity changed; request a fresh local approval');
    if(action==='peers')return record.peers.map(({publicKey,...peer})=>({
      ...peer,
      // Old read grants without an owner-approved tool allowlist cannot call
      // tools under the hardened device policy. Report the denial; never
      // silently widen or persist the legacy grant.
      ...(peer.mode==='read'&&(!Array.isArray(peer.tools)||!peer.tools.length)
        ?{readToolsBlocked:true,remediation:'Reapprove this peer locally with an explicit --tools allowlist.'}
        :{}),
    }));
    const fingerprint=String(flags.fingerprint||'').toLowerCase();
    if(!/^[0-9a-f]{64}$/.test(fingerprint))throw new Error('An independently verified full fingerprint is required');
    if(record.peers.some(peer=>peer.fingerprint===fingerprint&&peer.mode===WINDOWS_FILE_READ_MODE))
      throw new Error('Windows file grants require coordinated local approval or revocation; generic peer mutation refused');
    if(action==='revoke'){
      record.peers=record.peers.filter(peer=>peer.fingerprint!==fingerprint);
    }else{
      const publicKey=String(flags['public-key']||''),mode=String(flags.mode||'read');
      if(await e2eeFingerprint(publicKey)!==fingerprint)throw new Error('Public key does not match confirmed fingerprint');
      if(!['read','control'].includes(mode)&&!isFileReadMode(mode))throw new Error('Peer mode must be read, control, files-read or files-read-isolated');
      const fileRoot=flags.root;
      if(isFileReadMode(mode)&&!validFileReadRoot(fileRoot))throw new Error('File-read mode requires one explicit non-root Linux --root');
      if(!isFileReadMode(mode)&&fileRoot!==undefined)throw new Error('--root requires a file-read mode');
      if(expectedFileRootIdentity!==undefined&&!isFileReadMode(mode))
        throw new Error('Automatic files approval requires a file-read mode');
      if(requireFilesAutoApproval&&expectedFileRootIdentity===undefined)
        throw new Error('Automatic files approval requires the expected root identity');
      if(desktopScope!==undefined){
        if(mode!=='control'||!desktopScope||typeof desktopScope!=='object'||Array.isArray(desktopScope)||
            Object.keys(desktopScope).sort().join(',')!=='clipboard,input'||
            typeof desktopScope.input!=='boolean'||typeof desktopScope.clipboard!=='boolean')
          throw new Error('Desktop scope requires an explicit control grant');
        if(desktopScope.input===false&&desktopScope.clipboard!==false)
          throw new Error('Clipboard requires desktop input scope');
      }
      if((requireDesktopPolicyAutoApproval||requireDesktopPolicyScope)&&desktopScope===undefined)
        throw new Error('Automatic desktop approval requires the expected scope');
      if(record.peers.length>=32&&!record.peers.some(peer=>peer.fingerprint===fingerprint))
        throw new Error('Maximum 32 encryption peers');
      const tools=parseE2eePeerTools(mode,flags.tools);
      let fileScope={};
      if(isFileReadMode(mode)){
        // Recapture under the vault mutation. Comparing after capture but
        // before write closes the replaced-directory race for automatic grants.
        const captured=await captureFileReadRootIdentity(fileRoot);
        if(expectedFileRootIdentity!==undefined){
          assertAutoFileGrant({expectedFileRootIdentity,capturedFileRootIdentity:captured,
            mode,root:fileRoot,tools});
          // Re-read the owner policy under the mutation. A disabled policy or
          // a changed mode/root must not inherit an earlier consent prompt.
          let policy;
          try{policy=await requireFilesPolicy({directory});}
          catch{throw new Error('files_policy_unavailable');}
          if(policy.mode!==mode||policy.root!==fileRoot||
              policy.rootIdentity!==captured||
              !FILE_READ_TOOLS.every(name=>policy.tools.includes(name)))
            throw new Error('files_policy_scope_changed');
          if(requireFilesAutoApproval){
            // A concurrent revoke removes the allowlist entry and records a
            // denial. An automatic grant must not recreate that access after
            // the owner revoked the browser.
            const decision=await filesPolicyDecision(fingerprint,{directory});
            if(decision?.allowed!==true)throw new Error('files_policy_auto_approval_revoked');
          }
        }
        fileScope={fileRoot,fileRootIdentity:captured,fileGrantId:randomUUID()};
      }
      if(requireDesktopPolicyAutoApproval||requireDesktopPolicyScope){
        // Re-read the device-local desktop policy under the vault mutation.
        // A concurrent desktop-off, scope change or revoke must not inherit an
        // earlier consent dialog or recreate a denied browser.
        let policy;
        try{policy=await requireDesktopPolicy({directory});}
        catch{throw new Error('desktop_policy_unavailable');}
        if(policy.scope.input!==desktopScope.input||policy.scope.clipboard!==desktopScope.clipboard)
          throw new Error('desktop_policy_scope_changed');
        const expectedTools=desktopToolsForScope(policy.scope).join(',');
        const actualTools=Array.isArray(tools)?tools.join(','):'';
        if(expectedTools!==actualTools)throw new Error('desktop_policy_scope_changed');
        const decision=await desktopPolicyDecision(fingerprint,{directory});
        // A denial always wins. Allowlist membership is required only for the
        // remembered-key path; auto-approve is its own explicit owner setting.
        if(decision?.denied===true)throw new Error('desktop_policy_auto_approval_revoked');
        if(requireDesktopPolicyAutoApproval&&decision?.allowed!==true)
          throw new Error('desktop_policy_auto_approval_revoked');
      }
      if(requireTerminalPolicyAutoApproval||requireTerminalPolicyScope){
        // Re-read the device-local terminal policy under the vault mutation.
        // A concurrent terminal-off, tool scope change or revoke must not
        // inherit an earlier dialog or recreate a denied browser.
        if(mode!=='control'||desktopScope!==undefined||!exactTerminalTools(tools))
          throw new Error('terminal_policy_scope_changed');
        let policy;
        try{policy=await requireTerminalPolicy({directory});}
        catch{throw new Error('terminal_policy_unavailable');}
        if(!exactTerminalTools(policy.tools)||policy.tools.join(',')!==TERMINAL_E2EE_TOOLS.join(','))
          throw new Error('terminal_policy_scope_changed');
        const decision=await terminalPolicyDecision(fingerprint,{directory});
        if(decision?.denied===true)throw new Error('terminal_policy_auto_approval_revoked');
        if(requireTerminalPolicyAutoApproval&&decision?.allowed!==true)
          throw new Error('terminal_policy_auto_approval_revoked');
      }
      const peer={fingerprint,publicKey,mode,peerGrantId:randomUUID(),...(tools?{tools}:{}),
        ...(desktopScope?{desktopScope}:{}),...fileScope,
        label:String(flags.label||'Trusted client').slice(0,80)};
      record.peers=[...record.peers.filter(item=>item.fingerprint!==fingerprint),peer];
    }
    // Cancellation/expiry can arrive while awaiting the serialized vault
    // lock or key validation; never commit a grant after that point.
    signal?.throwIfAborted();
    if(beginCommit)beginCommit();else assertActive?.();
    await vault.write(record);
    return {action,fingerprint};
  };
  // Listing grants is read-only and should remain available to the owner
  // even if a previous mutation process crashed while holding its lock.
  return action==='peers'?perform():withE2eeVaultMutation(directory,perform);
}

// A separately installed local provider is NOT an enrollment authority. The
// existing owner-vault peer must match the provider on every admission.
export function bindWindowsFileAccess(config,profile,provider){
  const deny=()=>{throw new Error('windows_file_access_unavailable');};
  const pairing=e2eePairingBinding(config),identity=profile?.identity;
  if(!identity||typeof profile.getPeer!=='function'||provider?.pairing!==pairing||
    provider.deviceFingerprint!==identity.fingerprint||!validWindowsFileReadGrant(provider.peer)||
    typeof provider.close!=='function'||typeof provider.access?.assertCurrent!=='function'||
    typeof provider.access?.getRuntimeState!=='function')deny();
  const fields=p=>JSON.stringify([p?.fingerprint,p?.publicKey,p?.mode,p?.fileRoot,p?.fileRootIdentity,p?.fileGrantId,Array.isArray(p?.tools)?[...p.tools].sort():null]);
  const pinned=fields(provider.peer),fingerprint=provider.peer.fingerprint;let closed=false;
  const close=()=>{if(!closed){closed=true;provider.close();}};
  const check=async peer=>{
    if(closed||!validWindowsFileReadGrant(peer)||fields(peer)!==pinned||e2eePairingBinding(config)!==pairing)deny();
    const current=await profile.getPeer(peer.fingerprint);
    if(closed||fields(current)!==pinned)deny();
    return current;
  };
  const getPeer=async fp=>{
    if(fp!==fingerprint)return profile.getPeer(fp);
    if(closed)return null;
    try{
      const current=await profile.getPeer(fp);
      if(closed||fields(current)!==pinned||e2eePairingBinding(config)!==pairing){close();return null;}
      return current;
    }catch(error){close();throw error;}
  };
  return Object.freeze({peer:provider.peer,close,getPeer,access:Object.freeze({
    getRuntimeState:peer=>{if(closed||fields(peer)!==pinned)deny();return provider.access.getRuntimeState(peer);},
    assertCurrent:async(peer,mcp)=>{try{await check(peer);if(await provider.access.assertCurrent(peer,mcp)!==true)deny();await check(peer);return true;}catch(error){close();throw error;}}
  })});
}
