// Device identity primitives shared by the agent and the hosted reconnect endpoint.
// A device proves possession of the Ed25519 key that an owner-approved pairing
// registered. The key never replaces owner approval for a new pairing: it only
// re-issues a credential for a machine the owner already trusts.
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const PUBLIC_KEY_MAX = 128;
const SIGNATURE_MAX = 128;
const CHALLENGE = /^[A-Za-z0-9_-]{32,128}$/;
const MACHINE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Canonical base64url round-trips are required: Node accepts non-canonical
// encodings, which would let two distinct strings describe one key.
function decodeBase64Url(value, maxLength) {
  if (typeof value !== 'string' || value.length < 2 || value.length > maxLength ||
    !BASE64URL.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.length > 0 && bytes.toString('base64url') === value ? bytes : null;
}

export function validMachineId(value) {
  return typeof value === 'string' && MACHINE_ID.test(value) ? value : null;
}

export function validChallenge(value) {
  return typeof value === 'string' && CHALLENGE.test(value) ? value : null;
}

// DER SPKI Ed25519 keys are 44 bytes and a raw Ed25519 signature is 64 bytes.
// Reject every other algorithm instead of trusting a caller-supplied type.
export function devicePublicKey(publicKey) {
  const bytes = decodeBase64Url(publicKey, PUBLIC_KEY_MAX);
  if (!bytes) return null;
  try {
    const key = createPublicKey({ key: bytes, format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519') return null;
    return {
      key,
      fingerprint: createHash('sha256').update(bytes).digest('hex'),
    };
  } catch {
    return null;
  }
}

export function devicePublicKeyFingerprint(publicKey) {
  return devicePublicKey(publicKey)?.fingerprint ?? null;
}

// A signature is bound to this server, the exact one-time challenge, the
// machine that requested it and the device it may recover. A captured
// signature therefore cannot be replayed on another server or for another
// device, and the server also consumes the challenge exactly once.
export function deviceResumePayload({ serverUrl, challenge, machineId, deviceId }) {
  if (typeof serverUrl !== 'string' || !serverUrl || typeof deviceId !== 'string' || !deviceId ||
    !validChallenge(challenge) || !validMachineId(machineId)) return null;
  return Buffer.from([
    'remcp-device-resume-v1', serverUrl, challenge, machineId, deviceId,
  ].join('\n'), 'utf8');
}

export function verifyDeviceResume({ serverUrl, challenge, machineId, deviceId, publicKey, signature }) {
  const identity = devicePublicKey(publicKey);
  const payload = deviceResumePayload({ serverUrl, challenge, machineId, deviceId });
  const bytes = decodeBase64Url(signature, SIGNATURE_MAX);
  if (!identity || !payload || !bytes || bytes.length !== 64) return false;
  try {
    return verifySignature(null, payload, identity.key, bytes);
  } catch {
    return false;
  }
}
