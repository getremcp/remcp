import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { body, freshWorkspace, isError } from './helpers.mjs';

const root = freshWorkspace('root-root');
// An explicit native volume root (or POSIX /) must not be changed into a
// doubled separator or interpreted as a different Windows drive.
process.env.REMCP_RUNTIME_ALLOWED_ROOTS = parse(root).root;

const { invokeTool } = await import('../src/invoke.mjs');

test('an allowed native volume root permits paths instead of rejecting everything', async () => {
  const target = join(root, 'anywhere.txt');
  writeFileSync(target, 'reachable\n');
  const read = await invokeTool('read_file', { path: target });
  assert.equal(isError(read), false, body(read));
  assert.match(body(read), /reachable/);
  assert.equal(isError(await invokeTool('list_directory', { path: root })), false);
});
