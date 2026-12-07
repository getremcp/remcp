import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { body, freshWorkspace, isError, waitFor } from './helpers.mjs';

// CI runs on machines without ripgrep, and a user's machine may run without it too. This
// file exercises the dependency-free scanner explicitly instead of relying on whatever the
// host happens to have installed.
const root = freshWorkspace('search-fallback');
process.env.REMCP_RUNTIME_FORCE_FALLBACK = '1';

mkdirSync(join(root, 'project', 'src'), { recursive: true });
mkdirSync(join(root, 'project', 'node_modules', 'skip-me'), { recursive: true });
writeFileSync(join(root, 'project', 'src', 'Alpha.js'), 'const NEEDLE = 1;\nconst other = 2;\n');
writeFileSync(join(root, 'project', 'README.md'), 'needle appears in markdown\n');
writeFileSync(join(root, 'project', 'node_modules', 'skip-me', 'index.js'), 'needle should not be searched\n');
writeFileSync(join(root, 'project', '.hidden.txt'), 'needle in a hidden file\n');

const { invokeTool } = await import('../src/invoke.mjs');

function sessionIdOf(result) {
  const match = body(result).match(/searchId: (\S+)/);
  assert.ok(match, `expected a searchId in ${body(result)}`);
  return match[1];
}

async function finalResults(sessionId) {
  await waitFor(async () => /status: (completed|capped|failed)/.test(body(await invokeTool('get_more_search_results', { sessionId, offset: 0, length: 100 }))));
  return body(await invokeTool('get_more_search_results', { sessionId, offset: 0, length: 100 }));
}

test('the fallback scanner folds case when asked', async () => {
  const started = await invokeTool('start_search', { path: join(root, 'project'), pattern: 'needle', searchType: 'content', ignoreCase: true });
  const output = await finalResults(sessionIdOf(started));
  assert.match(output, /Alpha\.js:1:/, 'case-insensitive match must find NEEDLE');
  assert.match(output, /README\.md:1:/);
  assert.doesNotMatch(output, /skip-me/, 'node_modules stays excluded');

  const sensitive = await invokeTool('start_search', { path: join(root, 'project'), pattern: 'needle', searchType: 'content' });
  const sensitiveOutput = await finalResults(sessionIdOf(sensitive));
  assert.doesNotMatch(sensitiveOutput, /Alpha\.js/, 'without ignoreCase the uppercase match must not appear');
  assert.match(sensitiveOutput, /README\.md/);
});

test('the fallback scanner honours includeHidden and filePattern alternation', async () => {
  const started = await invokeTool('start_search', {
    path: join(root, 'project'), pattern: 'NEEDLE', searchType: 'content',
    ignoreCase: true, filePattern: '*.js|*.txt', includeHidden: true,
  });
  const output = await finalResults(sessionIdOf(started));
  assert.match(output, /Alpha\.js/);
  assert.match(output, /\.hidden\.txt/);
  assert.doesNotMatch(output, /README\.md/, 'filePattern limits the files that are searched');
});

test('the fallback scanner supports literal searches and file-name searches', async () => {
  writeFileSync(join(root, 'project', 'src', 'literal.txt'), 'value = a.b\nvalue = axb\n');
  const literal = await invokeTool('start_search', { path: join(root, 'project'), pattern: 'a.b', searchType: 'content', literalSearch: true, filePattern: 'literal.txt' });
  const literalOutput = await finalResults(sessionIdOf(literal));
  assert.match(literalOutput, /value = a\.b/);
  assert.doesNotMatch(literalOutput, /axb/);

  const files = await invokeTool('start_search', { path: join(root, 'project'), pattern: 'alph', searchType: 'files', ignoreCase: true });
  const filesOutput = await finalResults(sessionIdOf(files));
  assert.match(filesOutput, /Alpha\.js/);
});

test('the fallback scanner reports an invalid regular expression', async () => {
  const result = await invokeTool('start_search', { path: join(root, 'project'), pattern: '([unclosed', searchType: 'content' });
  assert.equal(isError(result), true);
  assert.match(body(result), /not a valid regular expression/);
});

test('the fallback scanner fails on a missing path', async () => {
  const result = await invokeTool('start_search', { path: join(root, 'project', 'nope'), pattern: 'x', searchType: 'content' });
  assert.equal(isError(result), true);
});

test('the fallback scanner skips unreadable descendants and keeps readable matches', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, async () => {
  const project = join(root, 'permission-subtree-fallback');
  const blocked = join(project, 'blocked');
  mkdirSync(blocked, { recursive: true });
  writeFileSync(join(project, 'visible.txt'), 'needle-visible\n');
  writeFileSync(join(blocked, 'hidden.txt'), 'hidden\n');
  chmodSync(blocked, 0o000);
  try {
    const started = await invokeTool('start_search', {
      path: project,
      pattern: 'needle-visible',
      searchType: 'content',
      literalSearch: true,
    });
    const output = await finalResults(sessionIdOf(started));
    assert.match(output, /visible\.txt:1:\s*needle-visible/);
    assert.match(output, /status: completed/);
    assert.match(output, /warning: .*Permission denied/i);
    assert.doesNotMatch(output, /status: failed/);
  } finally {
    chmodSync(blocked, 0o700);
  }
});


const fallbackLimit = 2 * 1024 * 1024;

async function searchFixture(file, pattern = 'bounded-marker') {
  const started = await invokeTool('start_search', {
    path: file, pattern, searchType: 'content', literalSearch: true,
  });
  return finalResults(sessionIdOf(started));
}

// Only intercept the handle for the controlled fixture; restore methods even on failure.
async function withReadHook(file, hook, run) {
  const identity = statSync(file);
  const probe = await open(file, 'r');
  const proto = Object.getPrototypeOf(probe);
  await probe.close();
  const originalRead = proto.read;
  const originalReadFile = proto.readFile;
  let hooked = false;
  let bytesRead = 0;
  let unbounded = false;
  async function isTarget(handle) {
    try {
      const info = await handle.stat();
      return info.dev === identity.dev && info.ino === identity.ino;
    } catch { return false; }
  }
  proto.read = async function (...args) {
    const target = await isTarget(this);
    if (target && !hooked) { hooked = true; hook(); }
    const result = await originalRead.apply(this, args);
    if (target) bytesRead += result.bytesRead;
    return result;
  };
  proto.readFile = async function (...args) {
    if (await isTarget(this)) {
      unbounded = true;
      if (!hooked) { hooked = true; hook(); }
    }
    return originalReadFile.apply(this, args);
  };
  try {
    const output = await run();
    return { output, hooked, bytesRead, unbounded };
  } finally {
    proto.read = originalRead;
    proto.readFile = originalReadFile;
  }
}

test('fallback warns on oversized files and preserves readable directory matches', async () => {
  const folder = join(root, 'bounded-oversized');
  mkdirSync(folder);
  const oversized = join(folder, 'oversized.txt');
  writeFileSync(oversized, Buffer.concat([Buffer.from('bounded-marker oversized\n'), Buffer.alloc(fallbackLimit, 120)]));
  writeFileSync(join(folder, 'oversized-2.txt'), Buffer.alloc(fallbackLimit + 1, 120));
  writeFileSync(join(folder, 'small.txt'), 'bounded-marker small\n');
  for (const target of [oversized, folder]) {
    const output = await searchFixture(target);
    assert.match(output, /status: completed/);
    assert.match(output, /warning: .*fallback.*(?:limit|2 MiB|2097152)/i);
    assert.doesNotMatch(output, /oversized\.txt:1:/);
    assert.match(output, target === folder ? /warning: .*2 file\(s\)/ : /warning: .*1 file\(s\)/);
    if (target === folder) assert.match(output, /small\.txt:1:.*bounded-marker small/);
  }
  const filtered = await invokeTool('start_search', { path: folder, pattern: 'bounded-marker', filePattern: 'small.txt', literalSearch: true });
  const filteredOutput = await finalResults(sessionIdOf(filtered));
  assert.match(filteredOutput, /small\.txt:1:/);
  assert.doesNotMatch(filteredOutput, /warning:/);
  const names = await invokeTool('start_search', { path: folder, pattern: 'oversized*.txt', searchType: 'files' });
  const nameOutput = await finalResults(sessionIdOf(names));
  assert.match(nameOutput, /results 0-2 of 2/);
  assert.doesNotMatch(nameOutput, /warning:/);
});

test('fallback searches a text file exactly at the byte limit', async () => {
  const file = join(root, 'exact-limit.txt');
  const marker = Buffer.from('bounded-marker\n');
  writeFileSync(file, Buffer.concat([marker, Buffer.alloc(fallbackLimit - marker.length, 120)]));
  const output = await searchFixture(file);
  assert.match(output, /exact-limit\.txt:1:.*bounded-marker/);
  assert.doesNotMatch(output, /warning:/);
});

test('fallback bounds actual reads if a file grows after admission', async () => {
  const file = join(root, 'growing.txt');
  writeFileSync(file, 'bounded-marker\n');
  const result = await withReadHook(file, () => appendFileSync(file, Buffer.alloc(fallbackLimit, 120)), () => searchFixture(file));
  assert.equal(result.hooked, true, 'growth must be triggered on the admitted handle');
  assert.equal(result.unbounded, false, 'must not call readFile on the target');
  assert.ok(result.bytesRead <= fallbackLimit + 1, 'must not read beyond the cap and overflow probe');
  assert.match(result.output, /warning: .*fallback.*(?:limit|2 MiB|2097152)/i);
  assert.doesNotMatch(result.output, /growing\.txt:1:/);
});

test('fallback retains the admitted descriptor after replacement', { skip: process.platform === 'win32' }, async () => {
  const file = join(root, 'pinned.txt');
  writeFileSync(file, 'bounded-marker original\n');
  const result = await withReadHook(file, () => {
    renameSync(file, `${file}.old`);
    writeFileSync(file, 'bounded-marker replacement\n');
  }, () => searchFixture(file));
  assert.equal(result.hooked, true);
  assert.match(result.output, /bounded-marker original/);
  assert.doesNotMatch(result.output, /bounded-marker replacement/);
});
