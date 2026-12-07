import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { body, freshWorkspace, isError, waitFor } from './helpers.mjs';

const root = freshWorkspace('search');
const hasRipgrep = spawnSync('rg', ['--version'], { stdio: 'ignore' }).status === 0;
const { invokeTool } = await import('../src/invoke.mjs');

mkdirSync(join(root, 'project', 'src'), { recursive: true });
mkdirSync(join(root, 'project', 'node_modules', 'skip-me'), { recursive: true });
writeFileSync(join(root, 'project', 'src', 'alpha.js'), 'const needle = 1;\nconst other = 2;\n');
writeFileSync(join(root, 'project', 'src', 'beta.js'), 'const value = 3;\n');
writeFileSync(join(root, 'project', 'README.md'), 'needle appears in markdown\n');
writeFileSync(join(root, 'project', 'node_modules', 'skip-me', 'index.js'), 'needle should not be searched\n');

function sessionIdOf(result) {
  const match = body(result).match(/searchId: (\S+)/);
  assert.ok(match, `expected a searchId in ${body(result)}`);
  return match[1];
}

test('direct-file search returns the actual file path for matches and context, not a Linux fd anchor', async () => {
  const file = join(root, 'project', 'direct-file.txt');
  writeFileSync(file, 'before\nneedle.literal\nafter\n');
  for (const options of [{ pattern: 'needle\\.literal' }, { pattern: 'needle.literal', literalSearch: true }]) {
    const result = await invokeTool('start_search', { path: file, contextLines: 1, ...options });
    assert.equal(isError(result), false);
    const id = sessionIdOf(result);
    await waitFor(async () => /status: completed/.test(body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 10 }))));
    const output = body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 10 }));
    assert.match(output, /direct-file\.txt:2: ?needle\.literal/);
    assert.match(output, /direct-file\.txt-1- ?before/);
    assert.match(output, /direct-file\.txt-3- ?after/);
    assert.doesNotMatch(output, /\/proc\/(?:self|\d+)\/fd\//);
  }
});

test('context rows do not consume match limits or pagination slots', async () => {
  const directory = join(root, 'context-pages');
  mkdirSync(directory, { recursive: true });
  const file = join(directory, process.platform === 'win32' ? 'name-1-with_2.txt' : 'name-1-with:2.txt');
  writeFileSync(file, 'before\nneedle one\nnear\nneedle two\nend\ngap\nfar\nneedle three\nafter\n');
  const search = async (target, maxResults) => {
    const result = await invokeTool('start_search', { path: target, pattern: 'needle', contextLines: 1, maxResults });
    assert.equal(isError(result), false);
    const id = sessionIdOf(result);
    await waitFor(async () => /status: (completed|capped)/.test(body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 10 }))));
    return async (offset, length = 1) => body(await invokeTool('get_more_search_results', { sessionId: id, offset, length }));
  };
  for (const target of [file, directory]) {
    const limited = await search(target, 1);
    const first = await limited(0);
    assert.match(first, /status: capped.*results 0-1 of 1/);
    assert.match(first, /:2: ?needle one/);
    assert.match(first, /-1- ?before/);
    assert.match(first, /-3- ?near/);
    assert.doesNotMatch(first, /:4: ?needle two/);
    const all = await search(target, 10);
    for (const [offset, line, match, previous, next] of [[0, 2, 'one', 'before', 'near'], [1, 4, 'two', 'near', 'end'], [2, 8, 'three', 'far', 'after']]) {
      const page = await all(offset);
      assert.match(page, new RegExp('results ' + offset + '-' + (offset + 1) + ' of 3'));
      assert.match(page, new RegExp(':' + line + ': ?needle ' + match));
      assert.match(page, new RegExp('-' + (line - 1) + '- ?' + previous));
      assert.match(page, new RegExp('-' + (line + 1) + '- ?' + next));
      assert.equal((page.match(/:\d+: ?needle /g) || []).length, 1);
      assert.doesNotMatch(page, /\/proc\/(?:self|\d+)\/fd\//);
    }
  }
});

test('overlapping context includes adjacent matches without crossing file boundaries', async () => {
  const directory = join(root, 'context-overlap');
  mkdirSync(directory, { recursive: true });
  const firstName = process.platform === 'win32' ? 'first-1.txt' : 'first\npart:1.txt';
  writeFileSync(join(directory, firstName), 'prefix-a\r\nneedle A\r\nneedle B\r\nend-a');
  writeFileSync(join(directory, 'second-2.txt'), 'needle C\nsuffix-c');
  const result = await invokeTool('start_search', { path: directory, pattern: 'needle', contextLines: 2, maxResults: 10 });
  assert.equal(isError(result), false);
  const id = sessionIdOf(result);
  await waitFor(async () => /status: completed/.test(body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 10 }))));
  const pages = [];
  for (let offset = 0; offset < 3; offset += 1) {
    const page = body(await invokeTool('get_more_search_results', { sessionId: id, offset, length: 1 }));
    assert.match(page, /of 3/);
    pages.push(page);
  }
  const a = pages.find(page => /:2: ?needle A/.test(page));
  const b = pages.find(page => /:3: ?needle B/.test(page));
  const c = pages.find(page => /:1: ?needle C/.test(page));
  assert.ok(a && b && c, pages.join('\n'));
  assert.ok(a.includes(firstName) && b.includes(firstName));
  assert.match(a, /-3- ?needle B/);
  assert.match(b, /-2- ?needle A/);
  assert.match(a, /-1- ?prefix-a/);
  assert.match(b, /-4- ?end-a/);
  assert.doesNotMatch(a + b, /suffix-c|second-2\.txt/);
  assert.match(c, /-2- ?suffix-c/);
  assert.doesNotMatch(c, /prefix-a|end-a/);
});

test('context search streams large files and bounds individual ripgrep lines', { skip: !hasRipgrep || process.env.REMCP_RUNTIME_FORCE_FALLBACK === '1' }, async () => {
  const file = join(root, 'project', 'large-context.txt');
  writeFileSync(file, 'filler\n'.repeat(320_000) + 'before\nneedle ' + 'x'.repeat(70 * 1024) + '\nafter\n');
  const result = await invokeTool('start_search', { path: file, pattern: 'needle', contextLines: 1, maxResults: 1 });
  assert.equal(isError(result), false);
  const id = sessionIdOf(result);
  await waitFor(async () => /status: capped/.test(body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 1 }))));
  const { getSearchSession } = await import('../src/sessions.mjs');
  const session = getSearchSession(id);
  assert.equal(session.results.length, 1);
  assert.match(session.results[0], /:320002: needle /);
  assert.match(session.results[0], /-320001- before/);
  assert.match(session.results[0], /-320003- after/);
  assert.match(session.results[0], /\[search line truncated\]/);
  assert.match(session.warning, /Long search lines were truncated/);
  assert.ok(session.results[0].length < 70 * 1024);
});

test('context search does not turn a binary-file diagnostic into a content match', async () => {
  const file = join(root, 'project', 'binary-context.txt');
  writeFileSync(file, Buffer.from('needle\n\0binary\n'));
  const result = await invokeTool('start_search', { path: file, pattern: 'needle', contextLines: 1 });
  assert.equal(isError(result), false);
  const id = sessionIdOf(result);
  await waitFor(async () => /status: completed/.test(body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 10 }))));
  const output = body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 10 }));
  assert.match(output, /status: completed.*results 0-0 of 0/);
});

test('direct-file search honors filename filters and case folding', async () => {
  const file = join(root, 'project', 'Direct-Filter.txt');
  writeFileSync(file, 'needle\n');
  const cases = [
    [{ pattern: 'needle', filePattern: '*.js' }, false],
    [{ pattern: 'needle', filePattern: '*.js|*.txt' }, true],
    [{ pattern: '*.js', searchType: 'files' }, false],
    [{ pattern: 'direct-*.TXT', searchType: 'files', ignoreCase: true }, true],
    [{ pattern: '*.txt', searchType: 'files', filePattern: '*.js' }, false],
  ];
  for (const [options, expected] of cases) {
    const result = await invokeTool('start_search', { path: file, ...options });
    assert.equal(isError(result), false);
    const id = sessionIdOf(result);
    await waitFor(async () => /status: completed/.test(body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 10 }))));
    const output = body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 10 }));
    assert.equal(/Direct-Filter\.txt/.test(output), expected, JSON.stringify(options));
  }
});

test('directory filename search intersects name and filePattern filters', async () => {
  const directory = join(root, 'project');
  for (const [pattern, filePattern, expected] of [
    ['*.js', '*.md', []],
    ['*.js', '*.js|*.md', ['alpha.js', 'beta.js']],
    ['ALPHA.*', '*.js', ['alpha.js']],
  ]) {
    const result = await invokeTool('start_search', { path: directory, pattern, filePattern, searchType: 'files', ignoreCase: true });
    assert.equal(isError(result), false);
    const id = sessionIdOf(result);
    await waitFor(async () => /status: completed/.test(body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 100 }))));
    const output = body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 100 }));
    for (const file of ['alpha.js', 'beta.js', 'README.md']) {
      assert.equal(output.includes(file), expected.includes(file), JSON.stringify({ pattern, filePattern, file, output }));
    }
    assert.doesNotMatch(output, /skip-me/);
  }
});

test('positive search globs cannot override the default ignored-directory exclusions', async () => {
  const directory = join(root, 'ignore-precedence');
  for (const name of ['src', 'build', 'dist', 'node_modules', '.cache', '.hidden']) {
    mkdirSync(join(directory, name), { recursive: true });
    writeFileSync(join(directory, name, name.replace(/^\./, '') + '.js'), 'qa-needle\n');
  }
  for (const options of [
    { pattern: 'qa-needle', filePattern: '*.js' },
    { pattern: '*.js', searchType: 'files' },
    { pattern: '*.js', searchType: 'files', filePattern: '*.js' },
  ]) {
    for (const [includeIgnored, includeHidden] of [[false, false], [true, false], [false, true], [true, true]]) {
      const result = await invokeTool('start_search', { path: directory, ...options, includeIgnored, includeHidden });
      assert.equal(isError(result), false);
      const id = sessionIdOf(result);
      await waitFor(async () => /status: completed/.test(body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 100 }))));
      const output = body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 100 }));
      assert.match(output, /src\.js/);
      for (const file of ['build.js', 'dist.js', 'node_modules.js']) {
        assert.equal(output.includes(file), includeIgnored, JSON.stringify({ options, includeIgnored, includeHidden, file, output }));
      }
      assert.equal(output.includes('cache.js'), includeIgnored && includeHidden);
      assert.equal(output.includes('hidden.js'), includeHidden);
    }
  }
});

test('wildcards respect hidden opt-in while explicit roots and ordinary build files remain searchable', async () => {
  const directory = join(root, 'hidden-precedence');
  for (const name of ['src', 'build', '.hidden']) mkdirSync(join(directory, name), { recursive: true });
  writeFileSync(join(directory, 'src', 'build'), 'qa-needle\n');
  writeFileSync(join(directory, 'src', 'space name.txt'), 'qa-needle\n');
  writeFileSync(join(directory, '.hidden', 'private.txt'), 'qa-needle\n');
  writeFileSync(join(directory, '.dotfile'), 'qa-needle\n');
  writeFileSync(join(directory, 'build', 'generated.txt'), 'qa-needle\n');
  const cases = [
    [{ path: directory, pattern: '*', searchType: 'files' }, ['space name.txt'], ['private.txt', '.dotfile', 'generated.txt']],
    [{ path: directory, pattern: 'qa-needle', filePattern: '*' }, ['space name.txt'], ['private.txt', '.dotfile', 'generated.txt']],
    [{ path: directory, pattern: '*', searchType: 'files', includeHidden: true }, ['private.txt', '.dotfile'], ['generated.txt']],
    [{ path: join(directory, '.hidden'), pattern: '*', searchType: 'files' }, ['private.txt'], ['generated.txt']],
    [{ path: join(directory, 'build'), pattern: 'qa-needle', filePattern: '*' }, ['generated.txt'], ['private.txt']],
    [{ path: join(directory, '.dotfile'), pattern: 'qa-needle' }, ['.dotfile'], ['private.txt']],
  ];
  for (const [options, present, absent] of cases) {
    const result = await invokeTool('start_search', options);
    assert.equal(isError(result), false);
    const id = sessionIdOf(result);
    await waitFor(async () => /status: completed/.test(body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 100 }))));
    const output = body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 100 }));
    for (const name of present) assert.ok(output.includes(name), JSON.stringify({ options, name, output }));
    for (const name of absent) assert.ok(!output.includes(name), JSON.stringify({ options, name, output }));
    if (options.path === directory) assert.ok(output.includes(join('hidden-precedence', 'src', 'build')), output);
    assert.doesNotMatch(output, /\/proc\/(?:self|\d+)\/fd\//);
  }
});

test('ripgrep ignores ambient configuration that could override search opt-ins', { skip: !hasRipgrep }, async () => {
  const directory = join(root, 'config-precedence');
  mkdirSync(join(directory, 'build'), { recursive: true });
  writeFileSync(join(directory, 'visible.txt'), 'qa-needle\n');
  writeFileSync(join(directory, '.hidden.txt'), 'qa-needle\n');
  writeFileSync(join(directory, 'build', 'generated.txt'), 'qa-needle\n');
  const config = join(root, 'ripgrep-test-config');
  writeFileSync(config, '--hidden\n--no-ignore\n--follow\n--files-with-matches\n');
  const previous = process.env.RIPGREP_CONFIG_PATH;
  process.env.RIPGREP_CONFIG_PATH = config;
  try {
    const result = await invokeTool('start_search', { path: directory, pattern: 'qa-needle' });
    assert.equal(isError(result), false);
    const id = sessionIdOf(result);
    await waitFor(async () => /status: completed/.test(body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 100 }))));
    const output = body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 100 }));
    assert.match(output, /visible\.txt:1: ?qa-needle/);
    assert.doesNotMatch(output, /hidden\.txt|generated\.txt/);
  } finally {
    if (previous === undefined) delete process.env.RIPGREP_CONFIG_PATH;
    else process.env.RIPGREP_CONFIG_PATH = previous;
  }
});

test('relative path globs match the same files in both search engines', async () => {
  const directory = join(root, 'relative-globs');
  const files = ['src/a.js', 'src/sub/b.js', 'lib/c.js', 'src/a.txt', 'root.js'];
  for (const name of files) {
    const parts = name.split('/');
    mkdirSync(join(directory, ...parts.slice(0, -1)), { recursive: true });
    writeFileSync(join(directory, ...parts), 'qa-needle\n');
  }
  for (const [options, expected] of [
    [{ pattern: 'qa-needle', filePattern: 'src/*.js' }, ['src/a.js']],
    [{ pattern: 'qa-needle', filePattern: 'src/**/*.js' }, ['src/a.js', 'src/sub/b.js']],
    [{ pattern: 'src/**/*.js', searchType: 'files' }, ['src/a.js', 'src/sub/b.js']],
    [{ pattern: 'src/**/*.js', filePattern: '*.js', searchType: 'files' }, ['src/a.js', 'src/sub/b.js']],
    [{ pattern: '*.js', filePattern: 'src/*.js', searchType: 'files' }, ['src/a.js']],
    [{ pattern: 'SRC/**/*.JS', filePattern: '*.js', searchType: 'files', ignoreCase: true }, ['src/a.js', 'src/sub/b.js']],
    [{ pattern: 'qa-needle', filePattern: './*.js' }, ['root.js']],
    [{ pattern: './src/*.js', searchType: 'files' }, ['src/a.js']],
    [{ pattern: './*.js', filePattern: '*.js', searchType: 'files' }, ['root.js']],
  ]) {
    const result = await invokeTool('start_search', { path: directory, ...options });
    assert.equal(isError(result), false);
    const id = sessionIdOf(result);
    await waitFor(async () => /status: completed/.test(body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 100 }))));
    const output = body(await invokeTool('get_more_search_results', { sessionId: id, offset: 0, length: 100 })).replaceAll('\\', '/');
    for (const name of files) assert.equal(output.includes('/relative-globs/' + name), expected.includes(name), JSON.stringify({ options, name, output }));
  }
});

test('content search finds matches and skips node_modules', async () => {
  const result = await invokeTool('start_search', { path: join(root, 'project'), pattern: 'needle', searchType: 'content' });
  assert.equal(isError(result), false);
  const sessionId = sessionIdOf(result);
  // start_search streams: the first response can arrive before every file was scanned.
  await waitFor(async () => {
    const page = body(await invokeTool('get_more_search_results', { sessionId, offset: 0, length: 100 }));
    return /status: (completed|capped|failed)/.test(page);
  });
  const output = body(await invokeTool('get_more_search_results', { sessionId, offset: 0, length: 100 }));
  assert.match(output, /alpha\.js:1:/);
  assert.match(output, /README\.md:1:/);
  assert.doesNotMatch(output, /skip-me/);
});

test('content search supports globs, case folding, and pagination', async () => {
  const scoped = await invokeTool('start_search', {
    path: join(root, 'project'),
    pattern: 'NEEDLE',
    filePattern: '*.js',
    ignoreCase: true,
    maxResults: 10,
  });
  const scopedBody = body(scoped);
  assert.match(scopedBody, /alpha\.js:1:/);
  assert.doesNotMatch(scopedBody, /README\.md/);

  const sessionId = sessionIdOf(scoped);
  await waitFor(async () => totalResults(sessionId) >= 1);
  const page = body(await invokeTool('get_more_search_results', { sessionId, offset: 0, length: 1 }));
  assert.match(page, /alpha\.js/);
  assert.match(page, /results 0-1 of 1/);
});

async function totalResults(sessionId) {
  const page = body(await invokeTool('get_more_search_results', { sessionId, offset: 0, length: 100 }));
  const match = page.match(/results \d+-\d+ of (\d+)/);
  return match ? Number(match[1]) : 0;
}

test('files search matches globs on file names', async () => {
  const started = await invokeTool('start_search', { path: join(root, 'project'), pattern: '*.js', searchType: 'files' });
  const sessionId = sessionIdOf(started);
  await waitFor(async () => /status: (completed|capped|failed)/.test(body(await invokeTool('get_more_search_results', { sessionId, offset: 0, length: 100 }))));
  const result = body(await invokeTool('get_more_search_results', { sessionId, offset: 0, length: 100 }));
  assert.match(result, /alpha\.js/);
  assert.match(result, /beta\.js/);
  assert.doesNotMatch(result, /README\.md/);
  const ignoredStarted = await invokeTool('start_search', { path: join(root, 'project'), pattern: '*.js', searchType: 'files', includeIgnored: true });
  const ignoredSessionId = sessionIdOf(ignoredStarted);
  await waitFor(async () => /status: (completed|capped|failed)/.test(body(await invokeTool('get_more_search_results', { sessionId: ignoredSessionId, offset: 0, length: 100 }))));
  const ignored = body(await invokeTool('get_more_search_results', { sessionId: ignoredSessionId, offset: 0, length: 100 }));
  assert.match(ignored, /skip-me/);
});

test('searches can be listed, stopped, and are validated', async () => {
  const started = await invokeTool('start_search', { path: join(root, 'project'), pattern: 'const', searchType: 'content' });
  const sessionId = sessionIdOf(started);
  assert.match(body(await invokeTool('list_searches', {})), new RegExp(sessionId));
  assert.match(body(await invokeTool('stop_search', { sessionId })), /Stopped search|already/);
  assert.equal(isError(await invokeTool('get_more_search_results', { sessionId: 'search-missing' })), true);
});

test('includeHidden actually searches hidden files', async () => {
  writeFileSync(join(root, 'project', '.hidden-notes.txt'), 'hidden-needle\n');
  const without = body(await invokeTool('start_search', { path: join(root, 'project'), pattern: 'hidden-needle', searchType: 'content' }));
  assert.doesNotMatch(without, /hidden-notes/);
  const withHidden = body(await invokeTool('start_search', { path: join(root, 'project'), pattern: 'hidden-needle', searchType: 'content', includeHidden: true }));
  assert.match(withHidden, /hidden-notes\.txt/);
});

test('literalSearch reaches ripgrep instead of silently changing strategy', async () => {
  writeFileSync(join(root, 'project', 'src', 'literal.txt'), 'value = a.b\nvalue = axb\n');
  const literal = body(await invokeTool('start_search', { path: join(root, 'project'), pattern: 'a.b', searchType: 'content', literalSearch: true, filePattern: 'literal.txt' }));
  assert.match(literal, /value = a\.b/);
  assert.doesNotMatch(literal, /axb/);
});

test('an invalid regular expression is reported instead of silently downgraded', async () => {
  const result = await invokeTool('start_search', { path: join(root, 'project'), pattern: '([unclosed', searchType: 'content' });
  assert.equal(isError(result), true);
  assert.match(body(result), /not a valid regular expression/);
  assert.match(body(result), /literalSearch: true/);
});

test('a plain file-name pattern matches names that contain it', async () => {
  const result = body(await invokeTool('start_search', { path: join(root, 'project'), pattern: 'alph', searchType: 'files' }));
  assert.match(result, /alpha\.js/);
  assert.doesNotMatch(result, /beta\.js/);
});

test('filePattern supports the documented alternation form and reports capped searches', async () => {
  const result = body(await invokeTool('start_search', { path: join(root, 'project'), pattern: 'needle', searchType: 'content', filePattern: '*.js|*.md', maxResults: 1 }));
  assert.match(result, /(alpha\.js|README\.md)/);
  const sessionId = sessionIdOf(await invokeTool('start_search', { path: join(root, 'project'), pattern: 'needle', searchType: 'content', maxResults: 1 }));
  await waitFor(async () => {
    const page = body(await invokeTool('get_more_search_results', { sessionId, offset: 0, length: 5 }));
    return /status: (capped|completed)/.test(page);
  });
  const final = body(await invokeTool('get_more_search_results', { sessionId, offset: 0, length: 5 }));
  assert.match(final, /status: capped/);
});

test('an unreadable search path fails instead of reporting success', async () => {
  const result = await invokeTool('start_search', { path: join(root, 'project', 'does-not-exist'), pattern: 'x', searchType: 'content' });
  assert.equal(isError(result), true);
});

test('ripgrep search keeps readable matches when a descendant is unreadable', {
  skip: process.platform === 'win32' || process.getuid?.() === 0 || !hasRipgrep,
}, async () => {
  const project = join(root, 'permission-subtree-rg');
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
    const sessionId = sessionIdOf(started);
    await waitFor(async () => {
      const page = body(await invokeTool('get_more_search_results', { sessionId, offset: 0, length: 100 }));
      return /status: (completed|capped|failed)/.test(page);
    });
    const output = body(await invokeTool('get_more_search_results', { sessionId, offset: 0, length: 100 }));
    assert.match(output, /visible\.txt:1:\s*needle-visible/);
    assert.match(output, /status: completed/);
    assert.match(output, /warning: .*Permission denied/i);
    assert.doesNotMatch(output, /status: failed/);
  } finally {
    chmodSync(blocked, 0o700);
  }
});
