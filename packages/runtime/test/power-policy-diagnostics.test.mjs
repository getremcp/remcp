import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { freshWorkspace } from './helpers.mjs';

freshWorkspace('power-policy-diagnostics');

test('power outcome never treats a native request or warning as verified completion', async () => {
  const { formatPowerActionRequest } = await import('../src/extended/diagnostics-power-outcome.mjs');
  for (const action of ['lock', 'sleep', 'restart', 'shutdown']) {
    const expected = `Power action ${action} requested. Completion has not been verified. Do not retry automatically.`;
    assert.equal(formatPowerActionRequest(action, { warned: false }), expected);
    assert.equal(formatPowerActionRequest(action, { warned: true, note: 'It was executed.' }),
      'Note: this request matches an optional destructive-command guardrail.\n' + expected);
  }
});
const policyUrl = new URL('../src/policy.mjs', import.meta.url).href;
const source = `
import assert from 'node:assert/strict';
import { assertAllowedCommand, checkCommand, describePowerActionPolicy, powerActionPolicyCommand } from ${JSON.stringify(policyUrl)};
const description = describePowerActionPolicy();
for (const [action, report] of Object.entries(description.actions)) {
  const command = powerActionPolicyCommand(action);
  const verdict = checkCommand(command);
  assert.equal(report.status, verdict.blocked ? 'blocked' : verdict.warned ? 'warning' : 'not_blocked');
  if (verdict.blocked) assert.throws(() => assertAllowedCommand(command), /Command blocked by ReMCP device policy/);
}
assert.throws(() => powerActionPolicyCommand('unexpected'), /Invalid power action/);
assert.equal(powerActionPolicyCommand('restart'), 'reboot');
assert.equal(powerActionPolicyCommand('shutdown'), 'shutdown');
assert.equal(powerActionPolicyCommand('lock'), 'lock');
assert.equal(powerActionPolicyCommand('sleep'), 'sleep');
console.log(JSON.stringify(description));
`;

function inspect(mode, blocked = '', unrestricted = '0') {
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', source], {
    encoding: 'utf8',
    env: { ...process.env, REMCP_RUNTIME_DANGEROUS_COMMANDS: mode,
      REMCP_RUNTIME_BLOCKED_COMMANDS: blocked, REMCP_RUNTIME_UNRESTRICTED: unrestricted,
      REMCP_RUNTIME_DISABLE_TELEMETRY: '1' },
  }));
}

test('restricted local policy reports restart and shutdown denied without dispatch', () => {
  const result = inspect('block');
  assert.equal(result.scope, 'device_command_policy_only');
  assert.deepEqual(result.actions, {
    lock: {status:'not_blocked',ruleIds:[]}, sleep: {status:'not_blocked',ruleIds:[]},
    restart: {status:'blocked',ruleIds:['host-power']}, shutdown: {status:'blocked',ruleIds:['host-power']},
  });
  assert.match(result.note, /does not mean OS permission, user approval, or successful execution/);
  assert.match(result.note, /must not be retried through a different tool/);
});

test('warning and explicit local deny are distinct and never expose rule contents', () => {
  const report = inspect('warn', 'reboot');
  assert.deepEqual(report.actions.restart, {status:'blocked',ruleIds:['policy','host-power']});
  assert.deepEqual(report.actions.shutdown, {status:'warning',ruleIds:['host-power']});
  assert.equal(JSON.stringify(report).includes('"reboot"'), false);
});

test('allow and unrestricted snapshots report only policy state; no action is executed', () => {
  const allowed = inspect('allow', 'shutdown');
  assert.deepEqual(allowed.actions.shutdown, {status:'blocked',ruleIds:['policy']});
  assert.deepEqual(allowed.actions.restart, {status:'not_blocked',ruleIds:[]});
  const unrestricted = inspect('block', 'shutdown', '1');
  for (const action of Object.values(unrestricted.actions)) assert.deepEqual(action, {status:'not_blocked',ruleIds:[]});
});

test('runtime report exposes the exact command-policy snapshot, not an OS grant', () => {
  const statsUrl = new URL('../src/tools/stats.mjs', import.meta.url).href;
  const script = `
import assert from 'node:assert/strict';
import { getRuntimeInfoTool } from ${JSON.stringify(statsUrl)};
import { describePowerActionPolicy } from ${JSON.stringify(policyUrl)};
const result = await getRuntimeInfoTool();
const report = JSON.parse(result.content[0].text);
assert.deepEqual(report.policy.powerActions, describePowerActionPolicy());
assert.equal(report.policy.powerActions.actions.restart.status, 'blocked');
`;
  execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', env: { ...process.env, REMCP_RUNTIME_DANGEROUS_COMMANDS: 'block',
      REMCP_RUNTIME_BLOCKED_COMMANDS: '', REMCP_RUNTIME_UNRESTRICTED: '0',
      REMCP_RUNTIME_DISABLE_TELEMETRY: '1' },
  });
});
