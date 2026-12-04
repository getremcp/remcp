import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.REMCP_RUNTIME_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'remcp-policy-context-'));
process.env.REMCP_RUNTIME_UNRESTRICTED = 'false';
process.env.REMCP_RUNTIME_DANGEROUS_COMMANDS = 'block';
process.env.REMCP_RUNTIME_BLOCKED_COMMANDS = 'private-fixture-marker';
process.env.REMCP_RUNTIME_DISABLE_TELEMETRY = '1';
const { checkCommand } = await import('../src/policy.mjs');

// Verdicts only: these fixtures are never submitted to a process launcher.
const safeCases = [
  ['/bin/bash', "grep -E 'version|format|release' fixture.txt"],
  ['/bin/bash', "grep -e 'version|format|release' fixture.txt"],
  ['/bin/bash', "printf 'a;format;b'"],
  ['/bin/bash', "printf 'a|format|b'"],
  ['/bin/bash', "bash -c 'grep -n shutdown fixture.txt'"],
  ['/bin/zsh', "grep -E 'version|format|release' fixture.txt"],
  ['/bin/zsh', "printf 'a;format;b'"],
  ['/bin/bash', "grep -E 'version|format|release' fixture.txt | head -10"],
  ['/bin/bash', "grep -E 'version|format|release' fixture.txt\nhead -10 fixture.txt"],
  ['cmd.exe', 'findstr /R "version|format|release" fixture.txt'],
  ['powershell.exe', "Select-String -Pattern 'version|format|release' -Path fixture.txt"],
  ['pwsh', "Write-Output 'a;format;b'"],
];
for (const [shell, command] of safeCases) {
  test('literal context: ' + shell + ' / ' + command, () => {
    assert.notEqual(checkCommand(command, { shell }).blocked, true);
  });
}
test('device policy is never relaxed by literal context', () => {
  const result = checkCommand("grep -E 'private-fixture-marker|format|release' fixture.txt", { shell: '/bin/bash' });
  assert.equal(result.blocked, true);
  assert.ok(result.findings.some(f => f.source === 'device-policy'));
});
test('existing policy behavior is retained for unspecified shell context', () => {
  assert.equal(checkCommand("grep -E 'version|format|release' fixture.txt").blocked, true);
});

test('complete read-only inspection chain from a synthetic project fixture', () => {
  const command = "cat '/fixture/source/format.ts' | head -180; grep -nE 'version|release|format' '/fixture/package.json' | head -10; ls '/fixture/source' | grep -Ei 'format|release'; grep -nE 'test|format|release' '/fixture/source/test.ts' | head -30; sed -n '220,255p' '/fixture/source/format.ts'";
  assert.notEqual(checkCommand(command, { shell: '/bin/bash' }).blocked, true);
});

test('static text in the correct quoting grammar is not executable', () => {
  assert.notEqual(checkCommand("grep -E 'version|format|release$' fixture.txt", { shell: '/bin/bash' }).blocked, true);
  assert.notEqual(checkCommand("bash -n '/fixture/shutdown-review.sh'", { shell: '/bin/bash' }).blocked, true);
  assert.notEqual(checkCommand('findstr /L "a|format|b" "C:\\fixture\\sample.txt"', { shell: 'cmd.exe' }).blocked, true);
});

const { literalReadOnlyPolicyView } = await import('../src/policy-literal-context.mjs');
test('ambiguous and executable syntax preserves the original verdict', () => {
  const cases = [
    ['/bin/bash', "grep 'format|release' fixture.txt > fixture-output.txt"],
    ['/bin/bash', "sed -n 's/x/y/p' fixture.txt"],
    ['/bin/bash', "python3 -c 'print(\"format\")'"],
    ['/bin/bash', 'grep -E "$pattern" fixture.txt'],
    ['/bin/bash', 'printf "%s" "$dynamic"'],
    ['/bin/bash', "printf -v fixture_var 'format|release'"],
    ['/bin/bash', "printf '%n' fixture_var"],
    ['/bin/bash', "printf '%d' 123"],
    ['/bin/bash', "printf 'a|format|b' | unknown-command"],
    ['/bin/bash', "grep 'format|release' fixture.txt; unknown-command"],
    ['/bin/bash', "grep 'format|release' fixture.txt &"],
    ['/bin/bash', "grep 'unterminated|format|release"],
    ['cmd.exe', "findstr /R 'version|format|release' fixture.txt"],
    ['cmd.exe', 'findstr /R "%PATTERN%" fixture.txt'],
    ['cmd.exe', 'findstr /R "format|release" fixture.txt | more'],
    ['powershell.exe', 'Select-String -Pattern "$pattern" -Path fixture.txt'],
    ['powershell.exe', "Write-Output 'a|format|b'; unknown-command"],
    ['fish', "grep -E 'version|format|release' fixture.txt"],
  ];
  for (const [shell, command] of cases) {
    assert.equal(literalReadOnlyPolicyView(command, shell), null, command);
    assert.deepEqual(checkCommand(command, { shell }), checkCommand(command), command);
  }
});

test('unverified interpreter code retains its refusal and reports evidence accurately', () => {
  const command = "python3 -I -B -c 'import subprocess; subprocess.run([\"bash\", \"-n\", \"fixture.sh\"], check=True)'";
  const result = checkCommand(command, { shell: '/bin/bash' });
  assert.equal(result.blocked, true);
  assert.ok(result.findings.some(f => f.id === 'nested-catastrophic-command' &&
    f.description.includes('static analysis cannot establish safety')));
});

test('bounded POSIX grep variants preserve read-only context and explicit policy', () => {
  for (const command of [
    "/usr/bin/grep -E 'version|format|release' fixture.txt",
    "command grep -E 'version|format|release' fixture.txt",
    "grep -E 'version|format|release' *.txt",
    "grep -E 'version|format|release' fixture.txt |\n head -10",
  ]) {
    assert.equal(checkCommand(command, {shell:'/bin/bash'}).blocked, undefined, command);
  }
  assert.equal(checkCommand("command grep -E 'private-fixture-marker|format|release' *.txt", {shell:'/bin/bash'}).blocked, true);
  for (const command of [
    "/tmp/grep -E 'version|format|release' fixture.txt",
    "command -v grep -E 'version|format|release' fixture.txt",
    "grep -E 'version|format|release' *.txt > result",
    "grep -E 'version|format|release' *(unknown)",
    "grep -E 'version|format|release' fixture.txt |\n unknown-command",
    "grep -E 'version|format|release' fixture.txt |\n",
    "cat *.txt",
  ]) assert.equal(literalReadOnlyPolicyView(command, '/bin/bash'), null, command);
});
