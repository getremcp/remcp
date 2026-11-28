import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, existsSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('macOS installation does not open settings or alter existing private files', () => {
  const root = mkdtempSync(join(tmpdir(), 'remcp-macos-postinstall-'));
  const bin = join(root,'bin');
  const workspace = join(root,'Library','Application Support','ReMCP');
  const sensitive = join(workspace,'existing-user-data.txt');
  const marker = join(root,'osascript-was-invoked');
  try {
    mkdirSync(bin,{recursive:true});
    mkdirSync(workspace,{recursive:true,mode:0o700});
    writeFileSync(sensitive,'private-user-data',{mode:0o600});
    chmodSync(sensitive,0o600);
    writeFileSync(join(bin,'osascript'),
      ['#!/bin/sh','touch "'+marker+'"','exit 99',''].join('\n'),{mode:0o755});
    const snippet = [
      "import { configureMacWriteAccess } from './src/cli/service.mjs';",
      'configureMacWriteAccess();',
    ].join('\n');
    const result = spawnSync(process.execPath, ['--input-type=module','-e',snippet], {
      cwd: resolve(import.meta.dirname,'..'),
      env: {...process.env,HOME:root,PATH:bin+':'+process.env.PATH},
      encoding:'utf8',timeout:15000,
    });
    assert.equal(result.status,0,result.stderr);
    assert.ok(existsSync(workspace));
    assert.equal(statSync(sensitive).mode & 0o777,0o600);
    assert.ok(!existsSync(marker),'osascript must not run as an install side effect');
    assert.doesNotMatch(result.stdout+result.stderr,/System Settings|System Preferences|Full Disk Access/);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
