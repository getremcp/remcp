// Windows native UI runs in a user's interactive session, never in Session 0.
// This only examines the current probe process; it does not enumerate users,
// request a login, open the secure desktop or change Windows permissions.
import { windowsInteropLoad } from './windows-interop.mjs';
import { runPowerShell } from './common.mjs';

export const WINDOWS_DESKTOP_PROBE = String.raw`
$ErrorActionPreference='Stop'
${windowsInteropLoad('pointer')}
$p=[System.Diagnostics.Process]::GetCurrentProcess()
[pscustomobject]@{
  inputDesktop=[RMMouse]::InteractiveDesktop()
  integrity=[RMMouse]::Integrity()
  sessionId=$p.SessionId
  userInteractive=[Environment]::UserInteractive
} | ConvertTo-Json -Compress
`;

export function classifyWindowsDesktopSession(value) {
  const sessionId = value?.sessionId;
  const interactive = value?.userInteractive;
  if (!Number.isSafeInteger(sessionId) || sessionId < 0 || typeof interactive !== 'boolean') {
    return { status:'unknown', available:null, reason:'invalid_session_probe' };
  }
  if (sessionId === 0 || !interactive) {
    return {
      status:'unavailable',
      available:false,
      reason:sessionId === 0 ? 'windows_session_0' : 'noninteractive_process',
      next_step:'sign_in_to_interactive_desktop',
    };
  }
  const integrity=['low','medium','medium_plus','high','system'].includes(value.integrity)?value.integrity:'unknown';
  if(typeof value.inputDesktop!=='boolean')return {status:'unknown',available:null,reason:'invalid_session_probe'};
  if(!value.inputDesktop)return {status:'unavailable',available:false,reason:'desktop_unavailable',integrity};
  return { status:'available', available:true, integrity };
}

export async function windowsDesktopSessionStatus({ runPowerShellFn = runPowerShell } = {}) {
  try {
    const result = await runPowerShellFn(WINDOWS_DESKTOP_PROBE, {
      label:'Windows interactive desktop readiness',
      // Cold PowerShell can exceed six seconds while native video is encoding.
      // Still require an actual positive session result; never infer consent.
      timeout:12000,
    });
    return classifyWindowsDesktopSession(JSON.parse(String(result?.stdout || '').trim()));
  } catch {
    // A failed OS query is not proof that no user is signed in.
    return { status:'unknown', available:null, reason:'session_probe_failed' };
  }
}

// Tool discovery can request the same session status several times per second.
// Cache only advertised capabilities; native actions always use a fresh probe.
export function createWindowsDesktopSessionCache({
  probe = windowsDesktopSessionStatus,
  ttlMs = 2500,
  nowFn = Date.now,
  refreshGraceMs = 0,
} = {}) {
  let cached = null;
  let expiresAt = 0;
  let inFlight = null;
  return async () => {
    const now = nowFn();
    if (cached && now < expiresAt) return cached;
    if (!inFlight) {
      inFlight = Promise.resolve().then(probe).catch(() => ({
        status:'unknown', available:null, reason:'session_probe_failed',
      })).then(result => {
        cached = result && typeof result.available === 'boolean'
          ? result
          : { status:'unknown', available:null, reason:'session_probe_failed' };
        expiresAt = nowFn() + Math.max(0, ttlMs);
        return cached;
      }).finally(() => { inFlight = null; });
    }
    // Discovery only: refresh independently of CDP, which does not depend on
    // an interactive Windows session. Native actions still require a fresh
    // positive OS probe. Never extend the bounded discovery grace on retries.
    if (cached && refreshGraceMs > 0) {
      return now < expiresAt + refreshGraceMs ? cached
        : { status:'unknown', available:null, reason:'session_probe_pending' };
    }
    return inFlight;
  };
}

// The grace covers one bounded native probe; no action authorization uses it.
export const cachedWindowsDesktopSessionStatus = createWindowsDesktopSessionCache({refreshGraceMs:12000});

export async function assertWindowsInteractiveDesktop({
  platform = process.platform,
  probe = windowsDesktopSessionStatus,
} = {}) {
  if (platform !== 'win32') return;
  const status = await probe();
  if (status?.available === true) return;
  const reason = status?.reason || 'session_probe_failed';
  const confirmedUnavailable = status?.available === false && status?.status === 'unavailable';
  const guidance = confirmedUnavailable
    ? 'sign in to an interactive Windows desktop before using native screen or input tools.'
    : 'could not verify the interactive Windows desktop; retry when the device is responsive. Native screen and input tools remain blocked until verification succeeds.';
  throw new Error(`Windows desktop unavailable (${reason}): ${guidance}`);
}

export function guardWindowsDesktopTool(handler, options = {}) {
  return async (...args) => {
    await assertWindowsInteractiveDesktop(options);
    return handler(...args);
  };
}
