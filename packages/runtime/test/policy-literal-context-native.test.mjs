import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const terminalURL = new URL('../src/tools/terminal.mjs', import.meta.url).href;
const runner = [
  "import assert from 'node:assert/strict';",
  "const { startProcessTool, readProcessOutputTool } = await import(process.argv[1]);",
  "for (const [command, expected] of JSON.parse(process.argv[2])) {",
  "  const started = (await startProcessTool({command, timeout_ms: 2000})).structuredContent;",
  "  assert.ok(started.pid > 0, 'expected a real process');",
  "  let result;",
  "  const deadline = Date.now() + 5000;",
  "  while (Date.now() < deadline) {",
  "    result = (await readProcessOutputTool({pid: started.pid, offset: 0, length: 200})).structuredContent;",
  "    if (result.exited) break;",
  "    await new Promise(resolve => setTimeout(resolve, 50));",
  "  }",
  "  assert.equal(result.exited, true, command);",
  "  assert.equal(result.exitCode, 0, command + ': ' + JSON.stringify(result));",
  "  const output = [result.output, result.partial].filter(Boolean).join('\\n');",
  "  if (expected !== null) assert.ok(output.includes(expected), command + ': ' + output);",
  "  console.log('PASS', command);",
  "}",
].join('\n');

const posixCases = [
  ["grep -E 'version|format|release' fixture.txt", 'format'],
  ["/usr/bin/grep -E 'version|format|release' fixture.txt", 'format'],
  ["command grep -E 'version|format|release' fixture.txt", 'format'],
  ["grep -E 'version|format|release' *.txt", 'format'],
  ["grep -E 'version|format|release' fixture.txt |\n head -10", 'format'],
  ["printf '%s\\n' 'a;format;b'", 'a;format;b'],
  ["bash -c 'grep -n shutdown fixture.txt'", 'shutdown'],
  ["cat fixture.txt | head -10; grep -nE 'version|format|release' fixture.txt | head -10; ls . | grep -Ei 'format|release'; sed -n '2,3p' fixture.txt", 'format'],
  ["bash -n shutdown-review.sh", null],
];

const windows = process.platform === 'win32';
const systemRoot = process.env.SystemRoot || 'C:\\Windows';
const matrix = windows ? [
  [process.env.ComSpec || join(systemRoot, 'System32', 'cmd.exe'), [
    ['findstr /L "a|format|b" fixture.txt', 'a|format|b'],
    ['echo "a;format;b"', 'a;format;b'],
  ]],
  [join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
    ["Select-String -Pattern 'version|format|release' -Path fixture.txt", 'format'],
    ["Write-Output 'a;format;b'", 'a;format;b'],
  ]],
] : [
  ['/bin/bash', posixCases],
  ['/bin/zsh', posixCases],
];

for (const [shell, cases] of matrix) {
  test('native terminal literal inspection: ' + shell, { skip: !existsSync(shell), timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'remcp-literal-native-'));
    try {
      writeFileSync(join(dir, 'fixture.txt'), 'version\nformat\nrelease\nshutdown\na|format|b\n');
      writeFileSync(join(dir, 'format.txt'), 'fixture\n');
      writeFileSync(join(dir, 'shutdown-review.sh'), "printf 'not-run' > unexpected-marker.txt\n");
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', runner, terminalURL, JSON.stringify(cases)], {
        cwd: dir,
        env: {
          ...process.env,
          REMCP_RUNTIME_CONFIG_DIR: join(dir, 'config'),
          REMCP_RUNTIME_UNRESTRICTED: 'false',
          REMCP_RUNTIME_DANGEROUS_COMMANDS: 'block',
          REMCP_RUNTIME_BLOCKED_COMMANDS: '',
          REMCP_RUNTIME_DISABLE_TELEMETRY: '1',
          REMCP_RUNTIME_SHELL: shell,
        },
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
      });
      assert.equal(result.error, undefined, result.error?.message);
      assert.equal(result.status, 0, result.stdout + '\n' + result.stderr);
      assert.equal(existsSync(join(dir, 'unexpected-marker.txt')), false, 'syntax inspection must not execute the fixture');
    } finally {
      // Windows can retain a just-closed process handle briefly. Retry only
      // fixture cleanup; do not retry assertions or hide persistent failures.
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}
