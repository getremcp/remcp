import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// `remcp doctor` is the command a stuck user runs, so it must answer "can this machine run a tool?"
// with a verdict instead of a stack trace.
test('doctor resolves the runtime, performs a real handshake and reports a verdict', () => {
  const configDir = mkdtempSync(path.join(os.tmpdir(), 'remcp-doctor-'));
  try {
    writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({
      serverUrl: 'http://127.0.0.1:9', deviceId: 'doctor-device', deviceToken: 'x', deviceName: 'Doctor',
      runtime: { kind: 'npm', packageName: '@remcp/runtime', packageSpec: '@remcp/runtime@0.2.0', entry: 'src/index.mjs' },
    }));
    const result = spawnSync(process.execPath, ['bin/remcp.mjs', 'doctor'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      // A legacy Linux service can export a package-nested npm prefix. Doctor is read-only
      // and must remain available to diagnose and repair that exact broken installation.
      env: { ...process.env, REMCP_CONFIG_DIR: configDir,
        NPM_CONFIG_PREFIX: path.join(configDir, 'lib', 'node_modules', '@remcp', 'remcp') },
      encoding: 'utf8',
      timeout: 30_000,
      killSignal: 'SIGKILL',
    });
    const output = `${result.stdout}`;
    const start = output.indexOf('{');
    assert.ok(start >= 0, `doctor printed a report: ${output.slice(0, 200)}`);
    // stderr may carry Node warnings, so only stdout is parsed.
    const report = JSON.parse(output.slice(start, output.lastIndexOf('}') + 1));
    assert.equal(report.configured, true);
    // The server is unreachable on port 9, which must be reported, not thrown.
    assert.equal(report.server.reachable, false);
    assert.equal(report.server.reachableScope, 'http_health_only');
    assert.equal(report.agent.relayConnection, 'not_verified');
    assert.ok(report.server.error);
    assert.ok(report.diagnosis, 'the diagnosis is always present');
    assert.ok(['ok', 'runtime-not-installed', 'runtime-entry-missing', 'runtime-handshake-failed'].includes(report.diagnosis.verdict));
    assert.equal(typeof report.diagnosis.entryExists, 'boolean');
    assert.equal(report.diagnosis.nodeVersion, process.versions.node);
    if (report.diagnosis.verdict !== 'ok') {
      assert.ok(report.diagnosis.hint, 'a failure explains how to fix it');
      if (process.platform === 'win32') {
        assert.equal(report.diagnosis.quarantineStatus,'unverified');
        assert.equal(report.diagnosis.securityReviewRequired,true);
        assert.doesNotMatch(report.diagnosis.hint, /@latest|Run the entry above by hand/);
      }
    }
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});

test('diagnostic deadline rejects stalled handshakes without AbortSignal cooperation', async () => {
  const { doctorDeadline } = await import('../src/cli/doctor.mjs');
  const started = Date.now();
  await assert.rejects(doctorDeadline(new Promise(() => {}), 30), /timed out/);
  assert.ok(Date.now() - started < 500);
});

test('Windows missing-runtime diagnosis is quarantine-aware without bypassing AV', async () => {
  const { missingRuntimeHint } = await import('../src/cli/doctor.mjs');
  const windows = missingRuntimeHint('win32');
  assert.match(windows, /antivirus quarantine/i);
  assert.match(windows, /Keep protection enabled/);
  assert.match(windows, /do not restore or execute flagged files/i);
  assert.match(windows, /exact approved release pair/);
  assert.doesNotMatch(windows, /@latest|npx|repair with:/i);
  assert.ok(windows.indexOf('antivirus') < windows.indexOf('official recovery instructions'));
  const linux = missingRuntimeHint('linux');
  assert.match(linux, /^Reinstall with: npx --yes @remcp\/remcp@latest update$/);
});

test('all Windows runtime failure verdicts require review without claiming quarantine or prescribing execution', async () => {
  const { runtimeFailureGuidance } = await import('../src/cli/doctor.mjs');
  for (const verdict of ['runtime-not-installed', 'runtime-entry-missing', 'runtime-handshake-failed']) {
    const result = runtimeFailureGuidance(verdict, 'win32');
    assert.equal(result.quarantineStatus, 'unverified');
    assert.equal(result.securityReviewRequired, true);
    assert.match(result.hint, /cause is not established/);
    assert.match(result.hint, /Keep protection enabled/);
    assert.match(result.hint, /exact approved release pair/);
    assert.doesNotMatch(result.hint, /@latest|npx|Run the entry above by hand/);
  }
  assert.match(runtimeFailureGuidance('runtime-handshake-failed','win32').hint, /handshake failed/);
  assert.deepEqual(runtimeFailureGuidance('runtime-entry-missing','linux'),{hint:'Reinstall with: npx --yes @remcp/remcp@latest update'});
  assert.match(runtimeFailureGuidance('runtime-handshake-failed','darwin').hint, /Run the entry above by hand/);
});
