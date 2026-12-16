import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHunks, parseUnifiedDiff } from '../src/patch.mjs';

const apply = (content, position, text = 'INSERTED') => {
  const diff = ['--- a/test.txt', '+++ b/test.txt', `@@ -${position},0 +${position + 1},1 @@`, `+${text}`, ''].join('\n');
  const [file] = parseUnifiedDiff(diff);
  return applyHunks(content, file.hunks);
};

test('a zero-context patch must not silently clamp an invalid insertion position', () => {
  const original = 'first\nsecond\n';
  const result = apply(original, 1000);
  assert.equal(result.failed.length, 1);
  assert.equal(result.applied.length, 0);
  assert.equal(result.updated, original);
});

test('valid zero-context insertions at the start and EOF retain precise placement', () => {
  const original = 'first\nsecond\n';
  const start = apply(original, 0);
  assert.equal(start.failed.length, 0);
  assert.equal(start.updated, 'INSERTED\nfirst\nsecond\n');
  const eof = apply(original, 2);
  assert.equal(eof.failed.length, 0);
  assert.equal(eof.updated, 'first\nsecond\nINSERTED\n');
});

test('empty file permits a zero-based first insertion but no later position', () => {
  assert.equal(apply('', 0).updated, 'INSERTED\n');
  const outside = apply('', 1);
  assert.equal(outside.failed.length, 1);
  assert.equal(outside.updated, '');
});

test('overflowed line positions do not become valid insertion offsets', () => {
  const original = 'keep\n';
  for (const position of [Number.MAX_SAFE_INTEGER + 1, 10 ** 17]) {
    const result = apply(original, position);
    assert.equal(result.failed.length, 1);
    assert.equal(result.updated, original);
  }
});

test('valid insertion preserves CRLF line endings', () => {
  const result = apply('first\r\nsecond\r\n', 1);
  assert.equal(result.failed.length, 0);
  assert.equal(result.updated, 'first\r\nINSERTED\r\nsecond\r\n');
});

test('header-shaped removed and added lines are hunk content, not file headers', () => {
  const original = '-- old value\nunchanged\n';
  const patch = ['--- a/test.txt','+++ b/test.txt','@@ -1,2 +1,2 @@',
    '--- old value','+++ new value',' unchanged',''].join('\n');
  const files = parseUnifiedDiff(patch);
  assert.equal(files.length, 1);
  assert.equal(files[0].newPath, 'b/test.txt');
  const result = applyHunks(original, files[0].hunks);
  assert.equal(result.failed.length, 0);
  assert.equal(result.updated, '++ new value\nunchanged\n');
});

test('a truncated hunk cannot report an applied change', () => {
  const original = 'old\n';
  const [file] = parseUnifiedDiff('--- a/test.txt\n+++ b/test.txt\n@@ -1 +1,2 @@\n-old\n+new');
  const result = applyHunks(original, file.hunks);
  assert.equal(result.failed.length, 1);
  assert.equal(result.applied.length, 0);
  assert.equal(result.updated, original);
});

test('terminal newline does not fabricate a missing context line', () => {
  const original = 'old\n\n';
  const [file] = parseUnifiedDiff('--- a/test.txt\n+++ b/test.txt\n@@ -1,2 +1,2 @@\n-old\n+new\n');
  const result = applyHunks(original, file.hunks);
  assert.equal(result.failed.length, 1);
  assert.equal(result.updated, original);
});

test('header-shaped extra addition is rejected rather than ignored', () => {
  const original = 'old\n';
  const [file] = parseUnifiedDiff('--- a/test.txt\n+++ b/test.txt\n@@ -1 +1 @@\n-old\n+new\n+++ unexpected\n');
  const result = applyHunks(original, file.hunks);
  assert.equal(result.failed.length, 1);
  assert.equal(result.updated, original);
});

test('a following file header remains distinct after header-shaped content', () => {
  const patch = ['--- a/one.txt','+++ b/one.txt','@@ -1 +1 @@','--- old','+++ new',
    '--- a/two.txt','+++ b/two.txt','@@ -1 +1 @@','-old','+new',''].join('\n');
  const files = parseUnifiedDiff(patch);
  assert.deepEqual(files.map(file => file.newPath), ['b/one.txt','b/two.txt']);
  assert.equal(applyHunks('-- old\n', files[0].hunks).updated, '++ new\n');
  assert.equal(applyHunks('old\n', files[1].hunks).updated, 'new\n');
});
