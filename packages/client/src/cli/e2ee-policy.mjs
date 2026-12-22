// Owner-controlled encryption identity, peer grants, and no-downgrade policy.
import process from 'node:process';
import { loadConfig, saveConfig } from './config.mjs';
import { manageEncryptedClient } from './e2ee-client-profile.mjs';
import { loadDeviceE2eeProfile, initializeDeviceE2ee, manageE2eePeer } from './e2ee-identity.mjs';
import { restartPersistentServiceIfInstalled } from './service.mjs';
import {approveE2eeFromTerminal} from './e2ee-local-consent.mjs';
import {requestLocalE2eeApproval} from './e2ee-local-approval.mjs';
import {denyAutoApprove,readAutoApprove,setAutoApprove} from './e2ee-auto-approve.mjs';
import {createInterface} from 'node:readline/promises';
import {
  DEFAULT_FILES_POLICY_MODE,FILES_POLICY_FILE,disableFilesPolicy,readFilesPolicy,
  revokeFilesBrowser,setFilesPolicy,
} from './e2ee-files-policy.mjs';
import {
  TERMINAL_E2EE_TOOLS,TERMINAL_POLICY_FILE,disableTerminalPolicy,readTerminalPolicy,
  revokeTerminalBrowser,setTerminalPolicy,
} from './e2ee-terminal-policy.mjs';
import {
  DESKTOP_POLICY_FILE,desktopScopeLabel,desktopToolsForScope,
  disableDesktopPolicy,readDesktopPolicy,revokeDesktopBrowser,setDesktopPolicy,
} from './e2ee-desktop-policy.mjs';
import {FILE_READ_MODE,ISOLATED_FILE_READ_MODE,FILE_READ_TOOLS,validFileReadRoot,captureFileReadRootIdentity} from '../e2ee-file-read-policy.mjs';

async function typedConfirmation(question,expected,{interactive=Boolean(process.stdin.isTTY&&process.stdout.isTTY),ask}={}){
  if(!interactive)throw new Error('Local interactive terminal required for this files-policy change');
  let reader=null;
  if(!ask){
    reader=createInterface({input:process.stdin,output:process.stdout,terminal:true});
    ask=value=>reader.question(value);
  }
  try{
    const answer=String(await ask(question)).trim();
    if(answer!==expected)throw new Error('Confirmation was not provided; nothing changed');
  }finally{reader?.close();}
}
async function manageFilesPolicy(action,flags){
  if(process.platform==='win32'){
    const {WINDOWS_FILES_POLICY_FILE,disableWindowsFilesPolicy,readWindowsFilesPolicy,setWindowsFilesPolicy}=await import('./windows-file-read/files-policy.mjs');
    const {WINDOWS_FILE_MODE,WINDOWS_FILE_TOOLS,rootValid}=await import('./windows-file-read/contract.mjs');
    if(action==='files-status'){
      let policy=null,error=null,identityAvailable=false,vault=null;
      try{policy=readWindowsFilesPolicy();}catch{error='policy_unavailable';}
      try{identityAvailable=Boolean(await loadDeviceE2eeProfile(await loadConfig()));}
      catch(cause){
        identityAvailable=false;
        vault=/^E2EE OS vault unavailable or locked;/.test(String(cause?.message||''))?'locked':'unavailable';
      }
      const auto=readAutoApprove();
      console.log(JSON.stringify({
        configured:policy?.configured===true,enabled:policy?.enabled===true,root:policy?.root??null,
        mode:policy?.mode??WINDOWS_FILE_MODE,tools:policy?.tools??[...WINDOWS_FILE_TOOLS],
        allowedBrowsers:policy?.allowedBrowsers.length??0,rememberBrowser:policy?.rememberBrowser===true,
        deniedBrowsers:auto.denied.length,identityAvailable,...(vault?{vault}:{}),
        automatedAvailable:identityAvailable,policyFile:WINDOWS_FILES_POLICY_FILE,...(error?{error}:{}),
      },null,2));
      return;
    }
    if(action==='files-allow'){
      const root=flags.root;
      if(typeof root!=='string'||!rootValid(root))
        throw new Error('Provide one canonical absolute non-root Windows --root; symlinks and relative paths are refused');
      if(flags.mode!==undefined&&flags.mode!==WINDOWS_FILE_MODE)
        throw new Error('--mode must be windows-files-read on Windows');
      let existing=null;
      try{existing=readWindowsFilesPolicy();}catch{/* Explicit files-allow repairs a malformed policy. */}
      const rememberBrowser=flags['remember-browser']===true;
      const sameScope=existing?.configured===true&&existing.root===root;
      const allowedBrowsers=rememberBrowser&&sameScope?existing.allowedBrowsers:[];
      console.log('Windows files policy scope:');
      console.log('  root: '+root);
      console.log('  mode: '+WINDOWS_FILE_MODE);
      console.log('  read-only tools: '+WINDOWS_FILE_TOOLS.join(', '));
      console.log('  remembered browsers: '+allowedBrowsers.length);
      console.log('  remember newly approved browsers: '+(rememberBrowser?'yes':'no'));
      console.log('The dedicated NTFS provider grants read-only access for up to 24 hours after each local approval.');
      await typedConfirmation('Type APPROVE to save this local files policy: ','APPROVE');
      const policy=await setWindowsFilesPolicy({root,allowedBrowsers,rememberBrowser});
      console.log(JSON.stringify({enabled:true,root:policy.root,mode:policy.mode,tools:policy.tools,
        rememberBrowser:policy.rememberBrowser,allowedBrowsers:policy.allowedBrowsers.length,
        next:'First approval for each browser still requires ONE local Allow dialog unless auto-approve is enabled. Existing vault grants are not changed.'},null,2));
      return;
    }
    if(action==='files-off'){
      await typedConfirmation('Type DISABLE to disable new encrypted files approvals (existing grants remain): ','DISABLE');
      const result=disableWindowsFilesPolicy();
      console.log(JSON.stringify({...result,
        next:'Existing Windows file grants were NOT deleted. Revoke them locally with remcp e2ee windows-files-revoke.'},null,2));
      return;
    }
    throw new Error('Unknown files policy action');
  }
  if(action==='files-status'){
    let policy=null,error=null,identityAvailable=false,vault=null;
    try{policy=await readFilesPolicy();}catch{error='policy_unavailable';}
    try{identityAvailable=Boolean(await loadDeviceE2eeProfile(await loadConfig()));}
    catch(cause){
      identityAvailable=false;
      vault=/^E2EE OS vault unavailable or locked;/.test(String(cause?.message||''))?'locked':'unavailable';
    }
    const auto=readAutoApprove();
    console.log(JSON.stringify({
      configured:policy?.configured===true,
      enabled:policy?.enabled===true,
      root:policy?.root??null,
      mode:policy?.mode??DEFAULT_FILES_POLICY_MODE,
      tools:policy?.tools??[...FILE_READ_TOOLS],
      allowedBrowsers:policy?.allowedBrowsers.length??0,
      rememberBrowser:policy?.rememberBrowser===true,
      deniedBrowsers:auto.denied.length,
      identityAvailable,
      ...(vault?{vault}:{}),
      automatedAvailable:['linux','darwin'].includes(process.platform)&&identityAvailable,
      policyFile:FILES_POLICY_FILE,
      ...(error?{error}:{}),
    },null,2));
    return;
  }
  if(action==='files-allow'){
    if(!['linux','darwin'].includes(process.platform))throw new Error('Automatic encrypted files approval is supported on Linux and macOS only');
    const root=flags.root;
    if(typeof root!=='string'||!validFileReadRoot(root))
      throw new Error('Provide one canonical absolute non-root --root; symlinks and relative paths are refused');
    const mode=flags.mode===undefined?DEFAULT_FILES_POLICY_MODE:String(flags.mode);
    if(mode!==FILE_READ_MODE&&mode!==ISOLATED_FILE_READ_MODE||process.platform==='darwin'&&mode!==ISOLATED_FILE_READ_MODE)
      throw new Error(process.platform==='darwin'?'--mode must be files-read-isolated on macOS':'--mode must be files-read-isolated (default) or files-read');
    // Capture before printing so the displayed root is the actual approved
    // directory, not a path that can be repointed after confirmation.
    let rootIdentity;
    try{rootIdentity=await captureFileReadRootIdentity(root);}
    catch{throw new Error('The --root must be an existing canonical directory without symlinks');}
    let existing=null;
    try{existing=await readFilesPolicy();}catch{/* Explicit files-allow repairs a malformed policy. */}
    const sameScope=existing?.configured===true&&existing.root===root&&existing.mode===mode;
    const rememberBrowser=flags['remember-browser']===true;
    // Omitting the flag creates an explicit no-memory policy. Changing the
    // root or mode always requires a fresh per-browser Allow.
    const allowedBrowsers=rememberBrowser&&sameScope?existing.allowedBrowsers:[];
    console.log('Files policy scope:');
    console.log('  root: '+root);
    console.log('  mode: '+mode);
    console.log('  read-only tools: '+FILE_READ_TOOLS.join(', '));
    console.log('  remembered browsers: '+allowedBrowsers.length);
    console.log('  remember newly approved browsers: '+(rememberBrowser?'yes':'no'));
    console.log(mode===FILE_READ_MODE
      ? 'files-read uses the main confined runtime and requires unrestricted mode off and exactly this allowed root.'
      : 'files-read-isolated starts a dedicated read-only worker for this grant.');
    await typedConfirmation('Type APPROVE to save this local files policy: ','APPROVE');
    const policy=await setFilesPolicy({root,mode,rootIdentity,allowedBrowsers,rememberBrowser});
    console.log(JSON.stringify({enabled:true,root:policy.root,mode:policy.mode,tools:policy.tools,
      rememberBrowser:policy.rememberBrowser,allowedBrowsers:policy.allowedBrowsers.length,
      next:'First approval for each browser still requires ONE local Allow dialog on this device. Existing vault grants are not changed.'},null,2));
    return;
  }
  if(action==='files-off'){
    await typedConfirmation('Type DISABLE to disable new encrypted files approvals (existing grants remain): ','DISABLE');
    const result=disableFilesPolicy();
    console.log(JSON.stringify({...result,
      next:'Existing OS-vault file grants were NOT deleted. Revoke each browser with remcp e2ee revoke --fingerprint <fingerprint>.'},null,2));
    return;
  }
  throw new Error('Unknown files policy action');
}
async function manageDesktopPolicy(action,flags){
  if(action==='desktop-status'){
    let policy=null,error=null;
    try{policy=readDesktopPolicy();}catch{error='policy_unavailable';}
    const auto=readAutoApprove();
    console.log(JSON.stringify({
      configured:policy?.configured===true,
      enabled:policy?.enabled===true,
      scope:policy?.scope??null,
      scopeLabel:error?'policy malformed; desktop enrollment fails closed':
        policy?desktopScopeLabel(policy.scope):'not configured; the per-browser comparison dialog grants full desktop scope',
      tools:policy?.tools??null,
      allowedBrowsers:policy?.allowedBrowsers.length??0,
      rememberBrowser:policy?.rememberBrowser===true,
      deniedBrowsers:auto.denied.length,
      policyFile:DESKTOP_POLICY_FILE,
      ...(error?{error}:{}),
    },null,2));
    return;
  }
  if(action==='desktop-allow'){
    const viewOnly=flags['view-only']===true;
    const scope={input:!viewOnly,clipboard:!viewOnly&&flags['no-clipboard']!==true};
    const rememberBrowser=flags['remember-browser']===true;
    let existing=null;
    try{existing=readDesktopPolicy();}catch{/* Explicit desktop-allow repairs a malformed policy. */}
    const sameScope=existing?.configured===true&&existing.scope.input===scope.input&&
      existing.scope.clipboard===scope.clipboard;
    // Omitting the flag creates an explicit no-memory policy. Changing the
    // scope always requires a fresh per-browser Allow.
    const allowedBrowsers=rememberBrowser&&sameScope?existing.allowedBrowsers:[];
    console.log('Desktop-control policy scope:');
    console.log('  screen: view (always)');
    console.log('  input: '+(scope.input?'mouse, keyboard and text':'not granted (view only)'));
    console.log('  clipboard: '+(scope.clipboard?'read and write inside the input session':'not granted'));
    console.log('  tools: '+desktopToolsForScope(scope).join(', '));
    console.log('  remembered browsers: '+allowedBrowsers.length);
    console.log('  remember newly approved browsers: '+(rememberBrowser?'yes':'no'));
    console.log('A live screen session still needs an explicit Connect in the browser; Stop and the 45-second lease remain enforced.');
    await typedConfirmation('Type APPROVE to save this local desktop-control policy: ','APPROVE');
    const policy=await setDesktopPolicy({scope,allowedBrowsers,rememberBrowser});
    console.log(JSON.stringify({enabled:true,scope:policy.scope,scopeLabel:desktopScopeLabel(policy.scope),
      tools:policy.tools,rememberBrowser:policy.rememberBrowser,allowedBrowsers:policy.allowedBrowsers.length,
      next:'The first approval for each browser needs ONE local Allow dialog unless auto-approve is enabled. Existing vault grants are not changed.'},null,2));
    return;
  }
  if(action==='desktop-off'){
    await typedConfirmation('Type DISABLE to disable new encrypted desktop approvals (existing grants remain): ','DISABLE');
    const result=disableDesktopPolicy();
    console.log(JSON.stringify({...result,
      next:'Existing OS-vault desktop grants were NOT deleted. Revoke each browser with remcp e2ee revoke --fingerprint <fingerprint>.'},null,2));
    return;
  }
  throw new Error('Unknown desktop policy action');
}


async function manageTerminalPolicy(action,flags){
  if(action==='terminal-status'){
    let policy=null,error=null;
    try{policy=readTerminalPolicy();}catch{error='policy_unavailable';}
    const auto=readAutoApprove();
    console.log(JSON.stringify({
      configured:policy?.configured===true,enabled:policy?.enabled===true,
      tools:policy?.tools??[...TERMINAL_E2EE_TOOLS],
      allowedBrowsers:policy?.allowedBrowsers.length??0,
      rememberBrowser:policy?.rememberBrowser===true,deniedBrowsers:auto.denied.length,
      policyFile:TERMINAL_POLICY_FILE,...(error?{error}:{}),
    },null,2));
    return;
  }
  if(action==='terminal-allow'){
    const rememberBrowser=flags['remember-browser']===true;
    let existing=null;
    try{existing=readTerminalPolicy();}catch{/* Explicit terminal-allow repairs a malformed policy. */}
    const allowedBrowsers=rememberBrowser&&existing?.configured===true?existing.allowedBrowsers:[];
    console.log('Encrypted terminal policy scope:');
    console.log('  tools: '+TERMINAL_E2EE_TOOLS.join(', '));
    console.log('  remembered browsers: '+allowedBrowsers.length);
    console.log('  remember newly approved browsers: '+(rememberBrowser?'yes':'no'));
    console.log('A browser approved under this policy can run commands as the local user of this computer. There is no OS sandbox or interactive PTY; Stop remains available.');
    await typedConfirmation('Type APPROVE to enable encrypted terminal access: ','APPROVE');
    const policy=setTerminalPolicy({allowedBrowsers,rememberBrowser});
    console.log(JSON.stringify({enabled:true,tools:policy.tools,rememberBrowser:policy.rememberBrowser,
      allowedBrowsers:policy.allowedBrowsers.length,
      next:'First approval for each browser still requires ONE local Allow dialog unless auto-approve is enabled. Existing vault grants are not changed.'},null,2));
    return;
  }
  if(action==='terminal-off'){
    await typedConfirmation('Type DISABLE to disable new encrypted terminal approvals (existing grants remain): ','DISABLE');
    const result=disableTerminalPolicy();
    console.log(JSON.stringify({...result,
      next:'Existing OS-vault terminal grants were NOT deleted. Revoke each browser with remcp e2ee revoke --fingerprint <fingerprint>.'},null,2));
    return;
  }
  throw new Error('Unknown terminal policy action');
}

export function persistedE2eeRequired(config) {
  const value = config?.requireE2ee;
  if (value !== undefined && value !== true && value !== false)
    throw new Error('Invalid persisted E2EE requirement: expected boolean');
  return value === true;
}

export function effectiveE2eeRequirement(config, environment = process.env) {
  const stored = persistedE2eeRequired(config);
  const env = environment?.REMCP_REQUIRE_E2EE;
  if (env !== undefined && env !== '0' && env !== '1')
    throw new Error('Invalid REMCP_REQUIRE_E2EE: expected 0 or 1');
  return stored || env === '1';
}

export function setE2eeRequirement(config, required, {
  persist = saveConfig, restart = restartPersistentServiceIfInstalled,
} = {}) {
  if (typeof required !== 'boolean') throw new TypeError('E2EE requirement must be boolean');
  const changed = persistedE2eeRequired(config) !== required;
  if (!changed && !required) return null;
  const next = { ...config, requireE2ee: required };
  if (changed) persist(next);
  // Repeating 'require' must retry a previously failed supervisor restart:
  // a saved policy alone cannot revoke an already connected TLS-only agent.
  return restart(next, { deferLinux: true, deferWindows: true });
}

export async function describeLocalE2ee(config,{load=loadDeviceE2eeProfile}={}){
  const requirementConfigured=effectiveE2eeRequirement(config);
  try{
    const profile=await load(config);
    return {requirementConfigured,identityConfigured:config?.e2eeIdentity===true,
      available:Boolean(profile),
      transport:profile?'remcp-hpke-auth-p256-v1':'tls-only',liveSessionVerified:false,
      ...(profile?{fingerprint:profile.identity.fingerprint,vault:'available'}:{
        vault:'available',
        reason:'E2EE identity is not configured; automatic setup requires a paired device and an accessible owner OS vault',
      })};
  }catch(error){
    const message=error instanceof Error?error.message:String(error);
    // A locked keyring is temporary: keep the agent waiting instead of
    // reporting a missing identity or asking the owner to re-initialize.
    const locked=/^E2EE OS vault unavailable or locked;/.test(message);
    const missing=/identity missing from OS vault/.test(message);
    const pairing=/pairing/i.test(message);
    return {requirementConfigured,identityConfigured:config?.e2eeIdentity===true,
      available:false,transport:'unavailable',liveSessionVerified:false,
      vault:locked?'locked':'unknown',
      reason:locked
        ? 'The owner OS keyring is unavailable or locked. Check the owner session and unlock the keyring if needed; the agent retries automatically without a restart.'
        :missing
          ? 'The stored encryption identity is missing from the OS vault. Inspect the vault before rotating; a rotation revokes every peer.'
          :pairing
            ? 'The local pairing changed since E2EE was initialized. Existing peers are preserved; rotate only after review.'
            :'The OS vault could not be read. Existing encrypted grants are unchanged; no standard fallback was opened.'};
  }
}
// Fixed, label-free owner-local exposition; no arbitrary strings from the socket.
export function formatE2eePressurePrometheus(sample) {
  const metrics=[
    ['uploadsPending','remcp_e2ee_uploads_pending','gauge','Incomplete encrypted uploads.'],
    ['resultsCached','remcp_e2ee_results_cached','gauge','Cached encrypted results.'],
    ['executedEntries','remcp_e2ee_executed_entries','gauge','Retained executed call entries.'],
    ['bufferedBytes','remcp_e2ee_buffered_bytes','gauge','Accounted retained buffer bytes and in-flight reservations.'],
    ['bufferLimitBytes','remcp_e2ee_buffer_limit_bytes','gauge','Retained buffer byte limit.'],
    ['rejectedTotal','remcp_e2ee_rejected_total','counter','Rejected packet handler calls since agent start.'],
  ];
  if(!sample||metrics.some(([key])=>!Number.isSafeInteger(sample[key])||sample[key]<0))
    throw new Error('Invalid local E2EE pressure sample');
  return metrics.map(([key,name,type,help])=>
    ['# HELP '+name+' '+help,'# TYPE '+name+' '+type,name+' '+sample[key]].join('\n')
  ).join('\n')+'\n';
}
export async function manageE2eePolicy(action = 'status', flags = {}, positional = []) {
  const config = loadConfig(false) || {};
  const mode = String(action || 'status').toLowerCase();
  if (['files-write-allow','files-write-status','files-write-off','files-write-revoke','files-write-remember'].includes(mode)) {
    const { manageFilesWritePolicy } = await import('./e2ee-files-write.mjs');
    await manageFilesWritePolicy(mode, flags, { positional });
    return;
  }
  if (['files-allow','files-off','files-status'].includes(mode)) {
    await manageFilesPolicy(mode,flags);
    return;
  }
  if (['desktop-allow','desktop-off','desktop-status'].includes(mode)) {
    await manageDesktopPolicy(mode,flags);
    return;
  }
  if (['terminal-allow','terminal-off','terminal-status'].includes(mode)) {
    await manageTerminalPolicy(mode,flags);
    return;
  }
  if (['windows-files-trust','windows-files-revoke'].includes(mode)) {
    const {manageWindowsFileConsent}=await import('./windows-file-read/local-command.mjs');
    const result=await manageWindowsFileConsent(config,mode,flags);
    console.log(JSON.stringify(result,null,2));
    restartPersistentServiceIfInstalled(config,{deferLinux:true,deferWindows:true});
    return;
  }
  if (mode === 'approve') {
    const result=await approveE2eeFromTerminal({code:flags.code});
    console.log(JSON.stringify(result,null,2));
    console.log('Now return to the browser and verify the encrypted system-information call.');
    return;
  }
  if (mode === 'pressure') {
    const result=await requestLocalE2eeApproval('pressure');
    if(flags.prometheus===true)process.stdout.write(formatE2eePressurePrometheus(result.pressure));
    else console.log(JSON.stringify(result.pressure,null,2));
    return;
  }
  if (mode === 'requests') {
    const result=await requestLocalE2eeApproval('pending');
    console.log(JSON.stringify(result,null,2));
    return;
  }
  if (mode.startsWith('client-')) {
    console.log(JSON.stringify(await manageEncryptedClient(mode,flags),null,2));
    return;
  }
  if (mode === 'init' || mode === 'rotate') {
    const publicIdentity = await initializeDeviceE2ee(config,{rotate:mode==='rotate'});
    const next = { ...config, e2eeIdentity:true };
    saveConfig(next);
    console.log(JSON.stringify({ ...publicIdentity, device:config.deviceId,
      next:'Verify the client fingerprint independently, then use remcp e2ee trust --public-key <key> --fingerprint <fingerprint> --mode read --tools get_system_info (or --mode control). remcp e2ee require rejects plaintext tool calls.' }, null, 2));
    restartPersistentServiceIfInstalled(next, { deferLinux:true, deferWindows:true });
    return;
  }
  if (['trust','peers','revoke'].includes(mode)) {
    if(mode==='revoke'){
      // Remove automatic files/desktop authority BEFORE removing the vault
      // peer. A concurrent automatic enrollment must not slip through the
      // window and recreate the revoked browser. The denial is retained even
      // if a policy is malformed; existing grants still require this revoke.
      let filesBrowser,desktopBrowser;
      try{filesBrowser=revokeFilesBrowser(flags.fingerprint);}
      catch{
        try{denyAutoApprove(flags.fingerprint);}catch{}
        filesBrowser={removed:false,denied:true,policyInvalid:true};
      }
      try{desktopBrowser=revokeDesktopBrowser(flags.fingerprint);}
      catch{
        try{denyAutoApprove(flags.fingerprint);}catch{}
        desktopBrowser={removed:false,denied:true,policyInvalid:true};
      }
      let terminalBrowser;
      try{terminalBrowser=revokeTerminalBrowser(flags.fingerprint);}
      catch{
        try{denyAutoApprove(flags.fingerprint);}catch{}
        terminalBrowser={removed:false,denied:true,policyInvalid:true};
      }
      let windowsFiles=null,windowsGrantRevoked=false;
      if(process.platform==='win32'){
        try{
          const {revokeWindowsFilesBrowser}=await import('./windows-file-read/files-policy.mjs');
          windowsFiles=revokeWindowsFilesBrowser(flags.fingerprint);
        }catch{
          try{denyAutoApprove(flags.fingerprint);}catch{}
          windowsFiles={removed:false,denied:true,policyInvalid:true};
        }
        try{
          const {localWindowsFileStorage}=await import('./windows-file-read/local-storage.mjs');
          const storage=await localWindowsFileStorage(config,{create:true});
          try{await storage.revokeAll();windowsGrantRevoked=true;}finally{try{storage.close?.();}catch{}}
        }catch{}
      }
      const result=await manageE2eePeer(config, mode, flags);
      console.log(JSON.stringify({...result,filesBrowser,desktopBrowser,terminalBrowser,
        ...(windowsFiles?{windowsFiles,windowsGrantRevoked}:{})}, null, 2));
      restartPersistentServiceIfInstalled(config,{deferLinux:true,deferWindows:true});
      return;
    }
    console.log(JSON.stringify(await manageE2eePeer(config, mode, flags), null, 2));
    return;
  }
  if (['auto-approve-on','auto-approve-off','auto-approve-status'].includes(mode)) {
    if(mode==='auto-approve-status'){
      console.log(JSON.stringify(readAutoApprove(), null, 2));
      return;
    }
    const result=setAutoApprove(mode==='auto-approve-on');
    console.log(JSON.stringify({...result,next:mode==='auto-approve-on'
      ? 'Only this account\'s browser enrollments are auto-approved without a code. AI assistant grants still require the local confirmation. Revoking a browser adds its fingerprint to the local denial list.'
      : 'Automatic browser approval is disabled. New browser enrollments require the local confirmation again.'}, null, 2));
    return;
  }
  if (mode === 'status') {
    const status = await describeLocalE2ee(config);
    console.log(JSON.stringify({
      required: effectiveE2eeRequirement(config),
      persisted: persistedE2eeRequired(config),
      ...status,
      behavior: 'Strict mode accepts only authenticated encrypted tool calls from locally pinned peers.',
    }, null, 2));
    return;
  }
  if (!['require', 'on', 'off'].includes(mode))
    throw new Error('Usage: remcp e2ee [init|rotate|status|pressure|require|off|trust|peers|revoke|requests|approve|auto-approve-on|auto-approve-off|auto-approve-status|files-allow|files-off|files-status|files-write-allow|files-write-off|files-write-status|files-write-remember|files-write-revoke|desktop-allow|desktop-off|desktop-status|terminal-allow|terminal-off|terminal-status|windows-files-trust|windows-files-revoke]');
  const required = mode !== 'off';
  const restarted = setE2eeRequirement(config, required);
  if (required) {
    console.log('E2EE required: plaintext tool calls are refused. An initialized OS-vault identity and a trusted client are required.');
  } else {
    console.log('Persistent E2EE requirement disabled; REMCP_REQUIRE_E2EE=1 still takes precedence.');
  }
  console.log(restarted
    ? 'Background agent reload requested: ' + restarted + '.'
    : 'Restart any manually managed agent to apply this policy to an existing connection.');
}
