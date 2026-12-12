// Owner-controlled encryption identity, peer grants, and no-downgrade policy.
import process from 'node:process';
import { loadConfig, saveConfig } from './config.mjs';
import { manageEncryptedClient } from './e2ee-client-profile.mjs';
import { loadDeviceE2eeProfile, initializeDeviceE2ee, manageE2eePeer } from './e2ee-identity.mjs';
import { restartPersistentServiceIfInstalled } from './service.mjs';
import {approveE2eeFromTerminal} from './e2ee-local-consent.mjs';
import {requestLocalE2eeApproval} from './e2ee-local-approval.mjs';
import {denyAutoApprove,readAutoApprove,setAutoApprove} from './e2ee-auto-approve.mjs';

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

export async function describeLocalE2ee(config){
  const requirementConfigured=effectiveE2eeRequirement(config);
  try{
    const profile=await loadDeviceE2eeProfile(config);
    return {requirementConfigured,identityConfigured:config?.e2eeIdentity===true,
      available:Boolean(profile),
      transport:profile?'remcp-hpke-auth-p256-v1':'tls-only',liveSessionVerified:false,
      ...(profile?{fingerprint:profile.identity.fingerprint}:{
        reason:'E2EE identity is not configured; automatic setup requires a paired device and an accessible owner OS vault',
      })};
  }catch{
    return {requirementConfigured,identityConfigured:config?.e2eeIdentity===true,
      available:false,transport:'unavailable',liveSessionVerified:false,
      reason:'OS vault locked or local pairing no longer matches its encryption identity'};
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
export async function manageE2eePolicy(action = 'status', flags = {}) {
  const config = loadConfig(false) || {};
  const mode = String(action || 'status').toLowerCase();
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
    console.log(JSON.stringify(await manageE2eePeer(config, mode, flags), null, 2));
    if(mode==='revoke'){
      // A revoked browser must not be silently re-approved by the automatic
      // owner-browser policy. Keep the denial until the owner clears the file.
      try{denyAutoApprove(flags.fingerprint);}catch{}
      restartPersistentServiceIfInstalled(config,{deferLinux:true,deferWindows:true});
    }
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
    throw new Error('Usage: remcp e2ee [init|rotate|status|pressure|require|off|trust|peers|revoke|requests|approve|auto-approve-on|auto-approve-off|auto-approve-status|windows-files-trust|windows-files-revoke]');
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
