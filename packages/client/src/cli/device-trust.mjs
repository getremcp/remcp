// Owner-local device trust for zero-touch reconnects.
//
// The private key lives in the OS vault (Keychain, Secret Service or DPAPI) and
// is created only for an already paired device. It can recover that same device
// after a lost local config, but it cannot pair an unknown computer: the server
// accepts a key only while it matches the credential generation that enrolled
// it, and an owner re-pair or workspace revocation invalidates it.
import fs from 'node:fs';
import os from 'node:os';
import {
  createPrivateKey, createPublicKey, generateKeyPairSync, sign as signPayload,
} from 'node:crypto';
import { createE2eeVault } from './e2ee-vault.mjs';
import { devicePublicKeyFingerprint, deviceResumePayload } from '../device-identity.mjs';
import { ensureMachineId, loadConfig, saveConfig } from './config.mjs';
import { normalizeRuntime } from '../runtime.mjs';
import { configDir, machineIdFile } from './env.mjs';
import { replaceFileAtomically } from './atomic-file.mjs';

const PROFILE = 'device-trust';
const VERSION = 1;
const PRIVATE_KEY_MAX = 4096;
const REQUEST_TIMEOUT_MS = 5_000;
const MACHINE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CHALLENGE = /^[A-Za-z0-9_-]{32,128}$/;

export class DeviceTrustError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export function deviceTrustVault({ directory = configDir } = {}) {
  return createE2eeVault({ directory, profile: PROFILE });
}

function secureServerUrl(value) {
  let url;
  try { url = new URL(String(value || '')); } catch { throw new DeviceTrustError('device_trust_binding_changed'); }
  if (url.username || url.password) throw new DeviceTrustError('device_trust_binding_changed');
  const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname.toLowerCase());
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    throw new DeviceTrustError('device_trust_binding_changed');
  url.hash = ''; url.search = '';
  return url.href.replace(/\/$/, '');
}

function publicKeyFromPrivate(privateKey) {
  const key = createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== 'ed25519') throw new DeviceTrustError('device_trust_unavailable');
  return createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64url');
}

// A corrupted, truncated or tampered vault record must never fall back to a
// freshly generated key: that would silently replace the owner's identity.
function validatedRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== VERSION)
    return null;
  if (typeof value.enabled !== 'boolean' || typeof value.serverUrl !== 'string' ||
    typeof value.deviceId !== 'string' || !value.deviceId || value.deviceId.length > 128 ||
    typeof value.machineId !== 'string' || !MACHINE_ID.test(value.machineId) ||
    typeof value.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(value.fingerprint)) return null;
  let serverUrl;
  try { serverUrl = secureServerUrl(value.serverUrl); } catch { return null; }
  if (serverUrl !== value.serverUrl) return null;
  if (!value.enabled) {
    return {
      version: VERSION, enabled: false, serverUrl, deviceId: value.deviceId,
      machineId: value.machineId, fingerprint: value.fingerprint,
      trustRuntime: value.trustRuntime === true,
      allowInsecureTransport: value.allowInsecureTransport === true,
      ...(Number.isFinite(value.disabledAt) ? { disabledAt: value.disabledAt } : {}),
      ...(typeof value.reason === 'string' && value.reason.length <= 80 ? { reason: value.reason } : {}),
    };
  }
  if (typeof value.publicKey !== 'string' || typeof value.privateKey !== 'string' ||
    value.privateKey.length > PRIVATE_KEY_MAX || !value.privateKey.includes('PRIVATE KEY')) return null;
  const fingerprint = devicePublicKeyFingerprint(value.publicKey);
  if (!fingerprint || fingerprint !== value.fingerprint) return null;
  let derived;
  try { derived = publicKeyFromPrivate(value.privateKey); } catch { return null; }
  if (derived !== value.publicKey) return null;
  return {
    version: VERSION, enabled: true, serverUrl, deviceId: value.deviceId,
    machineId: value.machineId, publicKey: value.publicKey, privateKey: value.privateKey,
    fingerprint: value.fingerprint,
    trustRuntime: value.trustRuntime === true,
    allowInsecureTransport: value.allowInsecureTransport === true,
    ...(Number.isFinite(value.createdAt) ? { createdAt: value.createdAt } : {}),
    ...(Number.isFinite(value.registeredAt) ? { registeredAt: value.registeredAt } : {}),
    ...(Number.isFinite(value.lastResumeAt) ? { lastResumeAt: value.lastResumeAt } : {}),
  };
}

export async function readDeviceTrust({ directory = configDir, vault = deviceTrustVault({ directory }) } = {}) {
  let value;
  try { value = await vault.read(); }
  catch { throw new DeviceTrustError('device_trust_unavailable'); }
  if (value === null || value === undefined) return null;
  const record = validatedRecord(value);
  if (!record) throw new DeviceTrustError('device_trust_unavailable');
  return record;
}

export function publicDeviceTrust(record) {
  if (!record) return { configured: false, enabled: false };
  return {
    configured: true,
    enabled: record.enabled === true,
    serverUrl: record.serverUrl,
    deviceId: record.deviceId,
    fingerprint: record.fingerprint,
    ...(record.createdAt ? { createdAt: record.createdAt } : {}),
    ...(record.registeredAt ? { registeredAt: record.registeredAt } : {}),
    ...(record.lastResumeAt ? { lastResumeAt: record.lastResumeAt } : {}),
    ...(record.disabledAt ? { disabledAt: record.disabledAt } : {}),
    ...(record.reason ? { reason: record.reason } : {}),
  };
}

function createIdentity(now) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  const publicKeyValue = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
  const fingerprint = devicePublicKeyFingerprint(publicKeyValue);
  if (!fingerprint || publicKeyFromPrivate(privatePem) !== publicKeyValue)
    throw new DeviceTrustError('device_trust_unavailable');
  return {
    version: VERSION, enabled: true, publicKey: publicKeyValue, privateKey: privatePem,
    fingerprint, createdAt: now,
  };
}

// Explicit pairing result: the owner already approved this device, so a new
// identity may replace a disabled record or a record for another binding.
export async function createDeviceTrust({
  serverUrl, deviceId, machineId, replace = false, now = Date.now(),
  trustRuntime = false, allowInsecureTransport = false,
  directory = configDir, vault = deviceTrustVault({ directory }),
} = {}) {
  const binding = {
    serverUrl: secureServerUrl(serverUrl), deviceId: String(deviceId || ''),
    machineId: String(machineId || ''),
  };
  if (!binding.deviceId || binding.deviceId.length > 128 || !MACHINE_ID.test(binding.machineId))
    throw new DeviceTrustError('device_trust_binding_changed');
  let existing = null;
  try { existing = await readDeviceTrust({ directory, vault }); }
  catch (error) {
    // Only an explicitly owner-approved pairing may replace an unreadable
    // record. Background enrollment must fail closed instead.
    if (!replace) throw error;
  }
  if (existing?.enabled && !replace &&
    existing.serverUrl === binding.serverUrl && existing.deviceId === binding.deviceId &&
    existing.machineId === binding.machineId) return existing;
  if (existing?.enabled && !replace) throw new DeviceTrustError('device_trust_binding_changed');
  const record = {
    ...binding, ...createIdentity(now),
    trustRuntime: trustRuntime === true,
    allowInsecureTransport: allowInsecureTransport === true,
  };
  await vault.write(record);
  return record;
}

async function request(fetchImpl, url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  timer.unref?.();
  try { return await fetchImpl(url, { ...options, signal: controller.signal }); }
  catch (error) {
    if (error?.name === 'AbortError' || error instanceof TypeError)
      throw new DeviceTrustError('device_trust_offline');
    throw error;
  } finally { clearTimeout(timer); }
}

async function json(response) {
  try { return await response.json(); } catch { return {}; }
}

async function setDisabled(record, reason, now, vault) {
  const disabled = {
    version: VERSION, enabled: false, serverUrl: record.serverUrl, deviceId: record.deviceId,
    machineId: record.machineId, fingerprint: record.fingerprint,
    trustRuntime: record.trustRuntime === true,
    allowInsecureTransport: record.allowInsecureTransport === true,
    disabledAt: now, reason,
  };
  await vault.write(disabled);
  return disabled;
}

// Called after every pairing and at agent start. Existing paired devices enroll
// automatically with their current credential, which is the migration path for
// machines paired before device identities existed.
export async function registerDeviceTrust(config, {
  directory = configDir, vault = deviceTrustVault({ directory }),
  fetchImpl = fetch, now = Date.now(), machineId = null, writeMachineId = null,
  replace = false,
} = {}) {
  if (!config?.deviceId || typeof config.deviceToken !== 'string' || !config.deviceToken ||
    !config.serverUrl) throw new DeviceTrustError('device_trust_binding_changed');
  const serverUrl = secureServerUrl(config.serverUrl);
  const resolvedMachineId = machineId || (writeMachineId ? writeMachineId() : ensureMachineId());
  const trustFlags = {
    trustRuntime: config.trustRuntime === true,
    allowInsecureTransport: config.allowInsecureTransport === true,
  };
  let record = await readDeviceTrust({ directory, vault });
  if (replace) {
    // The owner just approved a pairing (or explicitly re-paired). A fresh key
    // makes a previously enrolled key stop working.
    record = await createDeviceTrust({
      serverUrl, deviceId: config.deviceId, machineId: resolvedMachineId,
      replace: true, now, directory, vault, ...trustFlags,
    });
  } else if (!record || !record.enabled) {
    if (record && !record.enabled && record.serverUrl === serverUrl &&
      record.deviceId === config.deviceId && record.machineId === resolvedMachineId) {
      // Local trust was explicitly switched off; do not recreate it on start.
      return { ...publicDeviceTrust(record), registered: false, disabled: true };
    }
    record = await createDeviceTrust({
      serverUrl, deviceId: config.deviceId, machineId: resolvedMachineId,
      replace: true, now, directory, vault, ...trustFlags,
    });
  }
  if (record.serverUrl !== serverUrl || record.deviceId !== config.deviceId ||
    record.machineId !== resolvedMachineId) throw new DeviceTrustError('device_trust_binding_changed');
  const response = await request(fetchImpl, `${serverUrl}/api/device/identity`, {
    method: 'POST', redirect: 'error',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.deviceToken}` },
    body: JSON.stringify({ publicKey: record.publicKey, fingerprint: record.fingerprint }),
  });
  if (response.status === 404) return { ...publicDeviceTrust(record), registered: false, unsupported: true };
  if (response.status === 401) return { ...publicDeviceTrust(record), registered: false, authenticated: false };
  if (response.status === 409) {
    // The server already holds a different key for this credential generation.
    // Never overwrite it automatically; only an owner re-pair may rotate it.
    await setDisabled(record, 'device_identity_conflict', now, vault);
    throw new DeviceTrustError('device_identity_conflict');
  }
  if (!response.ok) throw new DeviceTrustError('device_trust_unavailable');
  const result = await json(response);
  if (result.ok !== true || result.fingerprint !== record.fingerprint)
    throw new DeviceTrustError('device_trust_unavailable');
  const saved = {
    ...record,
    ...(Number.isFinite(result.registered_at) ? { registeredAt: result.registered_at } : { registeredAt: now }),
  };
  await vault.write(saved);
  return { ...publicDeviceTrust(saved), registered: true };
}

function readExistingMachineId() {
  try { return fs.readFileSync(machineIdFile, 'utf8').trim() || null; }
  catch { return null; }
}

function restoreMachineId(value) {
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  replaceFileAtomically(machineIdFile, value + '\n', { mode: 0o600 });
}

// Attempts a silent reconnect only for the exact server/device/machine binding
// stored in the vault. The caller falls back to normal owner approval when the
// server has no identity, the key changed, the device was revoked, or the
// network is unavailable; this function never pairs an unknown machine.
export async function resumeDevicePairing({
  serverUrl, directory = configDir, vault = deviceTrustVault({ directory }),
  fetchImpl = fetch, now = Date.now(), readMachineId = readExistingMachineId,
  writeMachineId = restoreMachineId,
} = {}) {
  const record = await readDeviceTrust({ directory, vault });
  if (!record || !record.enabled) return null;
  const server = secureServerUrl(serverUrl);
  if (record.serverUrl !== server) throw new DeviceTrustError('device_trust_binding_changed');
  const machineId = readMachineId();
  if (machineId && machineId !== record.machineId)
    throw new DeviceTrustError('device_trust_binding_changed');
  const challengeResponse = await request(fetchImpl, `${server}/api/device/reconnect/challenge`, {
    method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ machineId: record.machineId }),
  });
  if (challengeResponse.status === 404)
    return { unsupported: true };
  if (!challengeResponse.ok) throw new DeviceTrustError('device_trust_unavailable');
  const grant = await json(challengeResponse);
  if (typeof grant.challenge !== 'string' || !CHALLENGE.test(grant.challenge))
    throw new DeviceTrustError('device_trust_unavailable');
  const payload = deviceResumePayload({
    serverUrl: server, challenge: grant.challenge, machineId: record.machineId,
    deviceId: record.deviceId,
  });
  if (!payload) throw new DeviceTrustError('device_trust_binding_changed');
  let signature;
  try {
    signature = signPayload(null, payload, createPrivateKey(record.privateKey)).toString('base64url');
  } catch { throw new DeviceTrustError('device_trust_unavailable'); }
  const response = await request(fetchImpl, `${server}/api/device/reconnect`, {
    method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      machineId: record.machineId, challenge: grant.challenge,
      publicKey: record.publicKey, signature,
    }),
  });
  const result = await json(response);
  if (response.status === 403 && result.error === 'device_revoked') {
    await setDisabled(record, 'device_revoked', now, vault);
    throw new DeviceTrustError('device_revoked');
  }
  if (response.status === 403 || response.status === 423)
    throw new DeviceTrustError(result.error === 'device_disabled'
      ? 'device_disabled' : 'device_silent_reconnect_failed');
  if (!response.ok) throw new DeviceTrustError('device_trust_unavailable');
  if ((result.device_id || result.deviceId) !== record.deviceId ||
    typeof (result.device_token || result.deviceToken) !== 'string' ||
    !(result.device_token || result.deviceToken)) throw new DeviceTrustError('device_trust_unavailable');
  if (!machineId || machineId !== record.machineId) writeMachineId(record.machineId);
  const saved = { ...record, lastResumeAt: now };
  await vault.write(saved);
  return {
    deviceId: record.deviceId,
    deviceToken: result.device_token || result.deviceToken,
    runtime: result.runtime,
    account: result.account || {},
    serverUrl: server,
    trustRuntime: record.trustRuntime === true,
    allowInsecureTransport: record.allowInsecureTransport === true,
  };
}

// Turning local trust off removes the private key. The remaining disabled
// record documents the decision and prevents an agent start from silently
// recreating authority.
export async function disableDeviceTrust({
  directory = configDir, vault = deviceTrustVault({ directory }),
  reason = 'disabled_by_owner', now = Date.now(),
} = {}) {
  const record = await readDeviceTrust({ directory, vault });
  if (!record) return { configured: false, enabled: false };
  if (!record.enabled) return publicDeviceTrust(record);
  return publicDeviceTrust(await setDisabled(record, reason, now, vault));
}

// Isolated CLI/unit tests must never touch the developer's real OS vault.
export const automaticDeviceTrust = process.env.NODE_ENV !== 'test' &&
  process.env.REMCP_DEVICE_TRUST !== '0';

// Used by `remcp connect` before asking the owner for a new code. Returns the
// recovered credential or null; server/manifest failures fall through to the
// normal browser approval flow rather than weakening it.
export async function silentDeviceReconnect(serverUrl, options = {}) {
  try {
    const resumed = await resumeDevicePairing({ serverUrl, ...options });
    if (!resumed || resumed.unsupported) return null;
    console.log(`Reconnected ${os.hostname()} with ${serverUrl} using this device's locally trusted identity.`);
    return resumed;
  } catch (error) {
    if (error?.code === 'device_revoked') {
      console.log('This device was revoked. Owner approval is required to pair it again.');
    } else if (error?.code === 'device_trust_binding_changed') {
      console.log('Local device identity no longer matches this machine or server; continuing with owner approval.');
    }
    return null;
  }
}

// Used by `remcp start` when the local config is missing or unreadable. The
// vault record alone still has to pass the server's enrolled-key challenge;
// a plaintext file or a guessed machine id can never reconstruct a pairing.
export async function loadOrRecoverPairedConfig({
  readConfig = loadConfig, writeConfig = saveConfig, machineId = null, ...options
} = {}) {
  try {
    return readConfig();
  } catch (reason) {
    if (!automaticDeviceTrust) throw reason;
    let record;
    try { record = await readDeviceTrust(options); } catch { throw reason; }
    if (!record?.enabled) throw reason;
    const resumed = await silentDeviceReconnect(record.serverUrl, options);
    if (!resumed) throw reason;
    const config = {
      serverUrl: resumed.serverUrl,
      deviceId: resumed.deviceId,
      deviceToken: resumed.deviceToken,
      deviceName: os.hostname(),
      runtime: normalizeRuntime(resumed.runtime),
      machineId: machineId || ensureMachineId(),
      trustRuntime: resumed.trustRuntime === true,
      allowInsecureTransport: resumed.allowInsecureTransport === true,
    };
    writeConfig(config);
    console.log('Recovered this computer from its locally trusted device identity.');
    return config;
  }
}

// Device-initiated pairing (and explicit `device-trust on`) rotates the key; a
// silent resume re-registers the existing key against the rotated credential.
// Failure never changes pairing.
export async function enrollDeviceTrustAfterPairing(config, { replace = false } = {}) {
  try {
    return await registerDeviceTrust(config, { replace });
  } catch (error) {
    if (error?.code === 'device_identity_conflict')
      console.error('Device identity differs on the server; run remcp device-trust off, then pair again in the workspace.');
    return null;
  }
}

export async function manageDeviceTrustCommand(action = 'status') {
  const mode = String(action || 'status').toLowerCase();
  const cfg = loadConfig(false);
  if (mode === 'status') {
    try {
      const record = await readDeviceTrust();
      console.log(JSON.stringify(record ? {
        configured: true, enabled: record.enabled, serverUrl: record.serverUrl,
        deviceId: record.deviceId, fingerprint: record.fingerprint,
        registeredAt: record.registeredAt ?? null, lastResumeAt: record.lastResumeAt ?? null,
        disabledAt: record.disabledAt ?? null, reason: record.reason ?? null,
      } : { configured: false, enabled: false }, null, 2));
    } catch (error) {
      console.log(JSON.stringify({ configured: false, enabled: false,
        error: error?.code || 'device_trust_unavailable' }, null, 2));
      process.exitCode = 1;
    }
    return;
  }
  if (['off', 'disable'].includes(mode)) {
    console.log(JSON.stringify(await disableDeviceTrust(), null, 2));
    console.log('Automatic reconnect is off and the local private key was removed. The device stays paired until revoked in the workspace.');
    return;
  }
  if (['on', 'enable'].includes(mode)) {
    if (!cfg?.deviceId || !cfg?.deviceToken || !cfg?.serverUrl)
      throw new Error('Pair this computer before enabling device trust');
    await createDeviceTrust({ serverUrl: cfg.serverUrl, deviceId: cfg.deviceId,
      machineId: ensureMachineId(), replace: true,
      trustRuntime: cfg.trustRuntime === true,
      allowInsecureTransport: cfg.allowInsecureTransport === true });
    const result = await registerDeviceTrust(cfg);
    console.log(JSON.stringify(result, null, 2));
    console.log(result.registered
      ? 'Device trust enabled. This computer can reconnect after a lost local config without a new browser code. Revocation still requires owner action.'
      : 'Device trust key saved; the server did not enroll it yet. It will retry at the next agent start.');
    return;
  }
  throw new Error('Usage: remcp device-trust [status|on|off]');
}
