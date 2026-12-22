import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { assertWindowsInteropPayload } from './cli/windows-interop-payload.mjs';
import { runAgent } from './agent.mjs';
import { isNewer } from './agent-update.mjs';
import { normalizeRuntime } from './runtime.mjs';
import { PACKAGE_NAME, VERSION } from './version.mjs';
import { probeFilesystemAccess } from './fs-access.mjs';
import { autoUpdateEnabled, ensureMachineId, handleFutureConfigCommand, loadConfig, readJsonFile, saveConfig, setTelemetry, telemetryState, writeJsonFile } from './cli/config.mjs';
import { assertRuntimeTrust, assertSecureServerUrl, pairWithDeviceCode } from './cli/connect.mjs';
import { diagnoseLocalRuntime, installedVersion, runtimeAllowedRoots } from './cli/doctor.mjs';
import { configFile, officialOrigin, runtimeConfigFile } from './cli/env.mjs';
import { currentInstallationInfo, ensureMacCliCommand, installPersistentAgent, persistentServiceState, persistentServiceStatus, servicePlatform, rememberCurrentInstallation, restartPersistentServiceIfInstalled, serviceInstallationInfo, uninstallPersistentService } from './cli/service.mjs';
import { auditKnownInstallations, summarizeUpdateInstallations } from './cli/installation-audit.mjs';
import { scheduleMacTemperatureRepair } from './cli/mac-native-temperature.mjs';
import { guardSupervisorDisconnect, parkRevokedService } from './cli/supervised-agent-lifecycle.mjs';
import { repairMacTemperatureAfterStart, npmGlobalUninstall } from './cli/npm-global.mjs';
import { repairManagedWindowsPowerShellShimOnStart } from './cli/windows-cli-shim.mjs';
import { verifyLinuxService } from './cli/linux-service-verification.mjs';
import { updateCommand } from './cli/update.mjs';
import {manageDesktopMedia} from './cli/desktop-media.mjs';
import { describeLocalE2ee, effectiveE2eeRequirement, manageE2eePolicy } from './cli/e2ee-policy.mjs'; import { automaticDeviceTrust, enrollDeviceTrustAfterPairing, loadOrRecoverPairedConfig, manageDeviceTrustCommand, registerDeviceTrust, silentDeviceReconnect } from './cli/device-trust.mjs';
function fetchConfiguredServer(url, options) {
  // The URL comes from the locally paired ReMCP config and is used only as the destination;
  // status checks do not upload local file contents.
  // codeql[js/file-access-to-http]
  return fetch(url, options);
}
function parse(argv) {
  const [command = 'help', ...rest] = argv;
  const flags = {};
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith('--')) { positional.push(rest[i]); continue; }
    const key = rest[i].slice(2);
    flags[key] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
  }
  return { command, flags, positional };
}
function printHelp() {
  console.log(`ReMCP ${VERSION}\n\nCommands:\n  remcp connect [--no-qr]\n  remcp dashboard-qr [--svg]\n  remcp start\n  remcp status\n  remcp doctor\n  remcp update [--repair] [--no-restart]\n  remcp auto-update [status|on|off]\n  remcp device-trust [status|on|off]\n  remcp desktop [status|install --python <absolute path>|off]\n  remcp e2ee [init|rotate|status|pressure|require|off|trust|peers|revoke|requests|approve|files-allow|files-off|files-status|files-write-allow|files-write-off|files-write-status|files-write-remember|files-write-revoke|desktop-allow|desktop-off|desktop-status|terminal-allow|terminal-off|terminal-status|windows-files-trust|windows-files-revoke|client-init|client-pin|client-login]\n  remcp mcp --device <id> (encrypted stdio MCP for AI clients)\n  remcp install\n  remcp uninstall\n  remcp uninstall --purge\n  remcp telemetry [status|on|off]\n  remcp godmode [status|on|off]\n  remcp --version\n\nPairing commands are generated in the ReMCP workspace.\n\nUsage metrics are opt-out (tool names, timings, outcomes only, sent to your own ReMCP\naccount through the paired agent). Disable them at any time with: remcp telemetry off\n\nUnrestricted mode (remcp godmode on) lifts the access roots and the command guardrails for this\ncomputer only. The MCP configuration tool cannot enable it; protect remote terminal access.`);
}
// The running agent snapshots update policy at startup. A saved toggle alone does not
// change its per-device polling schedule, so reload a managed service after a policy change.
// Defer Linux handoff to avoid terminating a remote command before it returns.
export function applyAutoUpdatePreference(cfg, enabled, {
  persist = saveConfig,
  restart = restartPersistentServiceIfInstalled,
} = {}) {
  const changed = autoUpdateEnabled(cfg) !== enabled;
  const updated = { ...cfg, autoUpdate: enabled };
  persist(updated);
  return changed ? restart(updated, { deferLinux:true }) : null;
}
export async function main(argv = process.argv.slice(2)) {
  const { command, flags, positional } = parse(argv);
  // Help must be side-effect free even for mutating subcommands. Older agents
  // incorrectly treated `remcp update --help` as an update and ran npm.
  if (command === '--help' || command === '-h' || flags.help === true || flags.h === true) {
    printHelp();
    return;
  }
  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(VERSION);
    return;
  }
  if (command === 'doctor' && flags['integrity-only'] === true) {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const metadata = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assertWindowsInteropPayload(root, '@remcp/remcp');
    assertWindowsInteropPayload(metadata.name === 'remcp-full' ? path.join(root, 'runtime') : path.resolve(root, '../runtime'), '@remcp/runtime');
    console.log('verified');
    return;
  }
  if (command === 'dashboard-qr') { (await import('./cli/pairing-qr.mjs')).printDashboardQr({ svg: flags.svg === true }); return; }
  if (command === '__verify-linux-service') { verifyLinuxService(); console.log('verified'); return; }
  if (handleFutureConfigCommand(command, positional[0], VERSION)) return;
  if (command === 'mcp') {
    const { runEncryptedMcp } = await import('./cli/e2ee-mcp.mjs');
    await runEncryptedMcp(flags); return;
  }
  if (command === 'connect') {
    // Like the desktop-app flow this mirrors: with no flags the command talks to the official
    // server, prints a code, opens the browser to approve it, and pairs. `--code` keeps working for
    // the workspace-generated command and for CI, and `--server` for self-hosted deployments.
    const previous = loadConfig(false);
    const alreadyPaired = Boolean(previous?.deviceId && previous?.deviceToken);
    // The official Windows bootstrap may be rerun after approval succeeded but OS service
    // registration failed. Repair the existing credential in place, never initiate another
    // device-authorization flow or replace an already owned computer.
    if (alreadyPaired && flags['repair-if-paired'] === true &&
        flags['re-pair'] !== true && flags.install !== false) {
      // The official installers may be re-run with a workspace pairing code.
      // Restore the preserved device credential instead of attempting a second pairing.
      // Never silently transfer ownership or change servers.
      const requestedServer = assertSecureServerUrl(flags.server || officialOrigin, {
        allowInsecure: flags['allow-insecure-transport'] === true,
      });
      const pairedServer = assertSecureServerUrl(previous.serverUrl || officialOrigin, {
        allowInsecure: previous.allowInsecureTransport === true,
      });
      if (requestedServer !== pairedServer) {
        throw new Error('ReMCP is paired to another server. Use remcp install to repair it, or explicitly use remcp connect --re-pair to change ownership.');
      }
      if (flags.code) {
        console.log('ReMCP already paired: preserving this device and repairing its background agent. The supplied pairing code was not used; use --re-pair to change accounts.');
      }
      installPersistentAgent(previous);
      return;
    }
    // The official bootstrap always adds --install. Rerunning it on an already
    // paired machine must repair the local CLI/service even when the old
    // `remcp` command is missing; otherwise the guidance below is a dead end.
    if (alreadyPaired && flags['re-pair'] !== true && flags.install === true) {
      installPersistentAgent(previous);
      console.log('This computer is already paired. ReMCP was repaired with the existing credentials; the supplied code was not used. Add --re-pair to intentionally replace the pairing.');
      return;
    }
    if (alreadyPaired && flags['re-pair'] !== true) {
      throw new Error('This computer is already paired. Use `remcp doctor` or `remcp install` to repair it without changing credentials. To intentionally replace the pairing (possibly moving it to another account), add --re-pair.');
    }
    const server = assertSecureServerUrl(flags.server || officialOrigin, { allowInsecure: flags['allow-insecure-transport'] === true });
    const code = String(flags.code || '').replace(/\s+/g, '').toUpperCase();
    assertRuntimeTrust(server, flags);
    let paired;
    let deviceInitiated = false;
    let silentResume = false;
    // A paired machine that lost only its local config can recover the same
    // device with the OS-vault key the owner already approved. A key that was
    // never enrolled, changed identity or was revoked never reaches this path.
    if (!code && !alreadyPaired && flags['re-pair'] !== true && automaticDeviceTrust) {
      paired = await silentDeviceReconnect(server);
      if (paired) { deviceInitiated = true; silentResume = true; }
    }
    if (!paired && code) {
      const response = await fetch(`${server}/api/pair/claim`, {
        method: 'POST',
        redirect: 'error',
         headers: { 'content-type': 'application/json' },
         body: JSON.stringify({ code, machineId: ensureMachineId(), name: String(flags.name || os.hostname()), hostname: os.hostname(), platform: process.platform, arch: process.arch, rePair: flags['re-pair'] === true }),
      });
      if (!response.ok) throw new Error(`Pairing failed (${response.status}): ${await response.text()}`);
      paired = await response.json();
    } else if (!paired) {
      deviceInitiated = true;
      paired = await pairWithDeviceCode(server, flags);
    }
    if (paired.moved_from_another_account) {
      console.log('This computer was paired to another ReMCP account. That device was revoked and this machine now belongs to the account you approved.');
    } else if (paired.movedFromUid) {
      console.log('This computer was paired to another ReMCP account. That device was revoked and this machine now belongs to the account you approved.');
    }
    const config = {
      ...(previous || {}),
      serverUrl: server,
      deviceId: paired.deviceId || paired.device_id,
      deviceToken: paired.deviceToken || paired.device_token,
      deviceName: String(flags.name || os.hostname()),
      runtime: normalizeRuntime(paired.runtime),
      machineId: ensureMachineId(),
      // Remember whether this machine's owner trusted the server to name a runtime version. The
      // auto-updater must not widen that decision on its own later.
      trustRuntime: Boolean(flags['trust-runtime']) || new URL(server).origin === officialOrigin,
      allowInsecureTransport: flags['allow-insecure-transport'] === true,
    };
    saveConfig(config);
    // Device-initiated pairing enrolls now; workspace-code pairing enrolls at the next agent start.
    if (automaticDeviceTrust && deviceInitiated) await enrollDeviceTrustAfterPairing(config, { replace: !silentResume });
    const accountEmail = String(paired.account?.email || '');
    console.log(`Paired ${os.hostname()} with ${server}${accountEmail ? ` as ${accountEmail}` : ''}`);
    // Credential rotation must reload the managed agent; a normal install of an already
    // running systemd service does not restart it, and Windows /Run may keep the old task.
    const managedBefore = alreadyPaired &&
      (previous.serviceInstalled === true ||
        (previous.serviceInstalled === undefined && persistentServiceState(previous).active));
    if (flags.install) {
      installPersistentAgent(config);
      if (alreadyPaired && servicePlatform() !== 'darwin') {
        restartPersistentServiceIfInstalled(config, { deferLinux: true });
      }
      return;
    }
    if (managedBefore) {
      const restarted = restartPersistentServiceIfInstalled(config, { deferLinux: true });
      if (!restarted) installPersistentAgent(config);
      return;
    }
    if (alreadyPaired) {
      console.log('Pairing credentials replaced. Restart any manually managed ReMCP agent to use the new token.');
      return;
    }
    // Only the command that asked for its own code keeps running: someone who ran `remcp connect` on
    // a fresh machine expects the connection to be live when the command finishes. A workspace code
    // keeps its old meaning (pair, then `remcp start` or `--install`).
    if (!deviceInitiated) return;
    // The machine survives a reboot afterwards. Nothing about the credential
    // changes: the same revocable token is used either way.
    installPersistentAgent(config);
    return;
  }
  if (command === 'start') {
    const supervised = flags.service === true
      || Boolean(process.env.INVOCATION_ID)
      || String(process.env.XPC_SERVICE_NAME || '').includes('com.remcp.agent');
    const cfg = rememberCurrentInstallation(await loadOrRecoverPairedConfig(), { service:supervised });
    if (process.platform === 'win32') {
      try { repairManagedWindowsPowerShellShimOnStart(); }
      catch (error) {
        // Never take a paired device offline because an old launcher is custom or unreadable.
        console.error(`ReMCP Windows PowerShell launcher self-repair skipped: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    // A service can start from an absolute fnm/nvm Node path even when an interactive macOS shell
    // cannot resolve the npm-global `remcp` binary. Refresh the stable user shim on every start so
    // an auto-update repairs the next Terminal session without requiring a manual PATH edit.
    ensureMacCliCommand(cfg);
    const service = persistentServiceState(cfg);
    if (!supervised && service.active) {
      console.log(`ReMCP is already running as a background service (${service.name}). Use \`remcp status\` to inspect it or \`remcp doctor\` to diagnose it.`);
      return;
    }
    // Older updaters can leave the optional native binary absent. Repair via
    // a separate, fixed-purpose process without delaying the relay connection.
    scheduleMacTemperatureRepair({ runtimePackageName: cfg.runtime?.packageName });
    const telemetry = telemetryState();
    // Zero-touch migration: an already paired device enrolls its OS-vault
    // identity with its current credential. Never block the relay on this.
    if (automaticDeviceTrust) void registerDeviceTrust(cfg, { machineId: cfg.machineId || null }).catch(() => {});
    const agent = await runAgent({
      ...cfg,
      // Recheck owner policy on every live relay heartbeat. A failed
      // supervisor restart must not leave an already connected TLS-only agent.
      readCurrentE2eeRequirement:()=>{
        const latest=loadConfig(false);
        if(!latest||latest.deviceId!==cfg.deviceId||
           latest.deviceToken!==cfg.deviceToken)
          throw new Error('Paired ReMCP config no longer matches running agent');
        return effectiveE2eeRequirement(latest);
      },
      onRevoked: supervised ? parkRevokedService : undefined,
      autoUpdate: autoUpdateEnabled(cfg),
      trustRuntime: cfg.trustRuntime === true
        || process.env.REMCP_TRUST_RUNTIME === '1'
        || new URL(cfg.serverUrl).origin === officialOrigin,
      telemetryEnabled: telemetry.enabled,
      installReported: telemetry.installReported,
      installSpec: `${PACKAGE_NAME}@${VERSION}`,
      persistState: patch => {
        const latest=loadConfig(false);
        if(!latest||latest.deviceId!==cfg.deviceId||latest.deviceToken!==cfg.deviceToken)
          throw new Error('Local pairing changed while persisting agent state');
        saveConfig({ ...latest, ...patch });
      },
    });
    // Legacy Node supervisors use IPC; the Windows Job Object launcher does not.
    // On Windows, the kernel job terminates the process tree when its owner exits.
    if (supervised && process.env.REMCP_USER_STARTUP_SUPERVISOR === '1') {
      guardSupervisorDisconnect(agent);
    }
    return;
  }
  if (command === '__repair-macos-temperature') {
    // Only the pinned first-party sensor is eligible; no external script input.
    if (servicePlatform() !== 'darwin') return;
    const cfg = loadConfig(false);
    if (repairMacTemperatureAfterStart(cfg?.runtime?.packageName)) {
      console.log('ReMCP: vetted macOS temperature sensor is ready.');
    }
    return;
  }
  if (command === 'auto-update') {
    const action = String(positional[0] || 'status').toLowerCase();
    const cfg = loadConfig(false) || {};
    if (action === 'status') {
      console.log(JSON.stringify({ autoUpdate: autoUpdateEnabled(cfg), checkIntervalMinutes: 5, fleetRollout: 'server-managed' }, null, 2));
      return;
    }
    if (['on', 'enable', 'off', 'disable'].includes(action)) {
      const enabled = action === 'on' || action === 'enable';
      const changed = autoUpdateEnabled(cfg) !== enabled;
      const restarted = applyAutoUpdatePreference(cfg, enabled);
      console.log(enabled ? 'Auto-update enabled.' : 'Auto-update disabled. Run `remcp update` yourself when you want a new version.');
      if (restarted) console.log(`ReMCP agent ${restarted} to apply the update policy.`);
      else if (changed) console.log('Restart any manually managed ReMCP agent to apply the update policy.');
      return;
    }
    throw new Error('Usage: remcp auto-update [status|on|off]');
  }
  if (command === 'device-trust') { await manageDeviceTrustCommand(positional[0]); return; }

  if (command === 'desktop') { await manageDesktopMedia(positional[0],flags); return; }

  if (command === 'e2ee') {
    await manageE2eePolicy(positional[0], flags, positional);
    return;
  }

  if (command === 'telemetry') {
    const action = String(positional[0] || 'status').toLowerCase();
    if (action === 'status') {
      console.log(JSON.stringify(telemetryState(), null, 2));
      return;
    }
    if (action === 'on' || action === 'enable') {
      console.log(JSON.stringify(setTelemetry(true), null, 2));
      const restarted = restartPersistentServiceIfInstalled(loadConfig(false),
        { deferLinux: flags['defer-restart'] === true, deferWindows: flags['defer-restart'] === true });
      console.log(restarted ? 'Usage telemetry enabled; agent reload requested.' : 'Usage telemetry enabled for the next agent start.');
      return;
    }
    if (action === 'off' || action === 'disable') {
      console.log(JSON.stringify(setTelemetry(false), null, 2));
      const restarted = restartPersistentServiceIfInstalled(loadConfig(false),
        { deferLinux: flags['defer-restart'] === true, deferWindows: flags['defer-restart'] === true });
      console.log(restarted ? 'Usage telemetry disabled; agent reload requested.' : 'Usage telemetry disabled for the next agent start.');
      return;
    }
    throw new Error('Usage: remcp telemetry [status|on|off]');
  }

  // The switch that lifts every guardrail: no access roots, no command blocklist, no catastrophic
  // command protection. The runtime refuses to set it through MCP's configuration
  // tool; the device owner can deliberately change it through the CLI or the
  // authenticated Workspace with explicit confirmation. Remote shell access
  // remains powerful and must be protected by the account and OS permissions.
  if (command === 'godmode' || command === 'unrestricted') {
    const action = String(positional[0] || 'status').toLowerCase();
    if (action === 'status') {
      const runtimeFile = readJsonFile(runtimeConfigFile);
      const state = runtimeFile.unrestricted === true || process.env.REMCP_RUNTIME_UNRESTRICTED === '1';
      console.log(JSON.stringify({
        unrestricted: state,
        source: runtimeFile.unrestricted === true ? runtimeConfigFile : process.env.REMCP_RUNTIME_UNRESTRICTED === '1' ? 'REMCP_RUNTIME_UNRESTRICTED' : 'default',
        meaning: state
          ? 'Every path and every command is allowed. Commands run as the user the agent runs as, so sudo still needs your own sudoers rules; nothing here grants root by itself.'
          : 'The runtime confines file access to its allowed roots and applies its command guardrails.',
      }, null, 2));
      return;
    }
    if (!['on', 'off', 'enable', 'disable'].includes(action)) throw new Error('Usage: remcp godmode [status|on|off]');
    const enabled = action === 'on' || action === 'enable';
    writeJsonFile(runtimeConfigFile, { ...readJsonFile(runtimeConfigFile), unrestricted: enabled });
    // The authenticated Workspace supplies this explicit flag so the remote
    // command can acknowledge a policy change before Linux/Windows kills its
    // own agent session. Local CLI operations retain synchronous semantics.
    const restarted = restartPersistentServiceIfInstalled(loadConfig(false),
      { deferLinux: flags['defer-restart'] === true,
        deferWindows: flags['defer-restart'] === true });
    if (enabled) {
      console.error('Unrestricted mode is ON for this computer: every path and every command is allowed, including sudo. Anything the model is asked to do -- and anything a prompt injection asks it to do -- can now change this machine. Turn it off with `remcp godmode off` when you are done.');
    } else {
      console.log('Unrestricted mode is off: the runtime is back to its allowed roots and command guardrails.');
    }
    console.log(JSON.stringify({ unrestricted: enabled, configFile: runtimeConfigFile, restarted }, null, 2));
    return;
  }

  if (command === 'status' || command === 'doctor') {
    const cfg = rememberCurrentInstallation(loadConfig());
    const server = assertSecureServerUrl(cfg.serverUrl, { allowInsecure: cfg.allowInsecureTransport === true || process.env.REMCP_ALLOW_INSECURE_TRANSPORT === 'true' });
    const [health, advertised] = await Promise.all([
      fetchConfiguredServer(`${server}/health?fresh=${Date.now()}`, { cache:'no-store', redirect:'error' })
        .then(async response => ({ reachable:response.ok && (await response.json().catch(() => null))?.ok === true }))
        .catch(error => ({ reachable:false, error:error.message })),
      fetchConfiguredServer(`${server}/api/agent/version?fresh=${Date.now()}`, { cache:'no-store', redirect:'error' })
        .then(response => response.ok ? response.json() : null)
        .catch(() => null),
    ]);
    const telemetry = telemetryState();
    const service = await persistentServiceStatus(cfg);
    const currentInstall = currentInstallationInfo(cfg);
    const serviceInstall = serviceInstallationInfo(cfg);
    // Prefer the runtime installed beside this CLI. npm may resolve a different
    // global prefix when a shell launches this entry with another Node version.
    const installedRuntime = currentInstall.runtimeVersion || installedVersion(cfg.runtime.packageName);
    const targetClient = String(advertised?.cliVersion || '').trim() || null;
    const targetRuntime = String(advertised?.runtime || '').trim() || null;
    const configuredRuntime = String(cfg.runtime.packageSpec || '');
    // Count verified physical ReMCP package roots, not merely surviving paths or
    // shell aliases. This is NOT a concurrent-agent/process count.
    const installationAudit = auditKnownInstallations(cfg, {
      currentCliPath:currentInstall.cliPath,
      serviceCliPath:service.installed ? serviceInstall.cliPath : null,
      scanNvm:true,
    });
    const multipleInstallations = installationAudit.packageCopyCount > 1;
    const versionHealth = summarizeUpdateInstallations(installationAudit, {
      clientVersion:VERSION, runtimeVersion:installedRuntime,
      serviceCliVersion:serviceInstall.cliVersion, serviceRuntimeVersion:serviceInstall.runtimeVersion,
      firstParty:cfg.runtime.packageName === '@remcp/runtime',
    });
    const clientMeetsTarget = Boolean(targetClient && !isNewer(targetClient, VERSION));
    const configuredRuntimeMeetsTarget = Boolean(!targetRuntime || (configuredRuntime && !isNewer(targetRuntime, configuredRuntime)));
    const runtimeMeetsTarget = Boolean(!targetRuntime || (installedRuntime && !isNewer(targetRuntime, installedRuntime)));
    const serviceClientMeetsTarget = !service.installed
      || Boolean(targetClient && serviceInstall.cliVersion && !isNewer(targetClient, serviceInstall.cliVersion));
    const serviceRuntimeMeetsTarget = !service.installed
      || Boolean(!targetRuntime || (serviceInstall.runtimeVersion && !isNewer(targetRuntime, serviceInstall.runtimeVersion)));
    const upToDate = Boolean(
      targetClient
      && clientMeetsTarget
      && configuredRuntimeMeetsTarget
      && runtimeMeetsTarget
      && serviceClientMeetsTarget
      && serviceRuntimeMeetsTarget
    );
    const updateState = !targetClient
      ? 'unknown'
      : !upToDate
        ? 'update_available'
        : versionHealth.versionConsistent
          ? (isNewer(VERSION, targetClient) ? 'ahead' : 'current')
          : 'mixed_current';
    const report = {
      configured:true,
      device:{ id:cfg.deviceId, name:cfg.deviceName },
      client:{ version:VERSION },
      runtime:{
        packageName:cfg.runtime.packageName,
        configured:configuredRuntime,
        installed:installedRuntime,
      },
      agent:{
        mode:service.installed ? 'service' : 'manual',
        installed:service.installed,
        running:service.active, runningScope:'local_service_manager', relayConnection:'not_verified',
        manager:service.manager,
        ...(service.statusSource ? { runningSource:service.statusSource } : {}),
        ...(service.statusReason ? { runningReason:service.statusReason } : {}),
        ...(service.restartPending ? { restartPending:true } : {}),
        serviceCliVersion:serviceInstall.cliVersion,
        serviceRuntimeVersion:serviceInstall.runtimeVersion,
      },
      server:{
        url:cfg.serverUrl,
        reachable:health.reachable === true, reachableScope:'http_health_only',
        ...(health.error ? { error:health.error } : {}),
      },
      update:{
        auto:autoUpdateEnabled(cfg),
        targetClient,
        targetRuntime,
        multipleInstallations,
        knownPackageCopies:installationAudit.packageCopyCount,
        additionalKnownPackageCopies:installationAudit.otherCopyCount,
        installationCountScope:'verified_physical_packages_not_running_agents',
        ...versionHealth,
        state:updateState,
        upToDate,
      },
      telemetry:{ enabled:telemetry.enabled },
      e2ee:await describeLocalE2ee(cfg),
    };
    if (command === 'doctor') {
      report.diagnosis = await diagnoseLocalRuntime(cfg);
      report.diagnosis.filesystem = await probeFilesystemAccess({ roots:runtimeAllowedRoots() });
      report.diagnostic = {
        serviceExpected:service.expected,
        serviceInstalled:service.installed,
        runtimeEntry:cfg.runtime.entry,
        npmManaged:true,
        installations:installationAudit,
      };
    }
    console.log(JSON.stringify(report, null, 2));
    if (command === 'doctor' && report.diagnosis.verdict !== 'ok') process.exitCode = 1;
    return;
  }

  if (command === 'install') {
    installPersistentAgent(loadConfig());
    return;
  }

  if (command === 'update') {
    await updateCommand(flags);
    return;
  }

  if (command === 'uninstall') {
    const cfg = loadConfig(false);
    uninstallPersistentService({ removeCli: flags.purge === true });
    // Keep the pairing unless --purge was requested, but remember that the owner explicitly removed
    // the supervisor. Future updates must not infer an old service artifact and recreate it.
    if (cfg) saveConfig({ ...cfg, serviceInstalled: false });
    if (flags.purge) {
      const specs = [PACKAGE_NAME, ...(cfg?.runtime?.packageName ? [cfg.runtime.packageName] : [])];
      npmGlobalUninstall(...specs);
      console.log('ReMCP background service removed and global npm packages uninstalled. Device pairing was retained.');
    } else {
      console.log('ReMCP background service removed. The CLI, runtime packages and device pairing were retained. Use remcp uninstall --purge to also uninstall global npm packages.');
    }
    return;
  }

  printHelp();
}
