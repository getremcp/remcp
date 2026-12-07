import test from 'node:test';
import assert from 'node:assert/strict';
import { readBoundedSearchFile } from '../src/tools/search-bounded-read.mjs';

const limit = 2 * 1024 * 1024;

function fixture(data, admittedSize, maxRead = Infinity) {
  const calls = [];
  return {
    calls,
    file: {
      info: { size: admittedSize },
      handle: {
        async read(buffer, offset, length, position) {
          calls.push({ length, position });
          const bytesRead = Math.max(0, Math.min(length, maxRead, data.length - position));
          data.copy(buffer, offset, position, position + bytesRead);
          return { bytesRead, buffer };
        },
      },
    },
  };
}

test('oversized admitted files need no read', async () => {
  const { file, calls } = fixture(Buffer.alloc(0), limit + 1);
  assert.equal(await readBoundedSearchFile(file), null);
  assert.equal(calls.length, 0);
});

test('short reads preserve only actual bytes and advance by bytes read', async () => {
  const data = Buffer.from('short reads must not expose uninitialized bytes');
  const { file, calls } = fixture(data, 3, 5);
  assert.deepEqual(await readBoundedSearchFile(file), data);
  assert.ok(calls.length > 2);
  assert.equal(calls[0].position, 0);
  assert.equal(calls.at(-1).position, data.length);
});

test('growth requests never exceed the limit plus one-byte probe', async () => {
  const { file, calls } = fixture(Buffer.alloc(limit * 2, 120), 9);
  assert.equal(await readBoundedSearchFile(file), null);
  assert.equal(calls.at(-1).position + calls.at(-1).length, limit + 1);
  assert.ok(calls.every(({ position, length }) => position + length <= limit + 1));
});

test('cancellation during an in-flight read stops further requests', async () => {
  const { file, calls } = fixture(Buffer.alloc(1024, 120), 1024, 17);
  assert.equal(await readBoundedSearchFile(file, () => calls.length > 0), undefined);
  assert.equal(calls.length, 1);
});
