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

test('short reads reuse bounded chunks instead of allocating per read', async () => {
  const data = Buffer.alloc(1024, 97);
  const { file, calls } = fixture(data, data.length, 1);
  const read = file.handle.read;
  const buffers = new Set();
  file.handle.read = async (buffer, ...args) => {
    buffers.add(buffer);
    return read(buffer, ...args);
  };
  assert.deepEqual(await readBoundedSearchFile(file), data);
  assert.equal(calls.length, data.length + 1);
  assert.equal(buffers.size, 1);
  assert.equal([...buffers].reduce((sum, buffer) => sum + buffer.length, 0), data.length + 1);
});

test('growth with short reads retains bounded allocations and correct bytes', async () => {
  const data = Buffer.alloc(130000, 98);
  const { file, calls } = fixture(data, 1, 13);
  const read = file.handle.read;
  const buffers = new Set();
  file.handle.read = async (buffer, ...args) => {
    buffers.add(buffer);
    return read(buffer, ...args);
  };
  assert.deepEqual(await readBoundedSearchFile(file), data);
  assert.ok(calls.length > 9000);
  assert.ok(buffers.size <= 3);
  assert.ok([...buffers].reduce((sum, buffer) => sum + buffer.length, 0) <= data.length + 65536);
});


test('exact limit with stale admission returns only initialized bytes and retains the overflow probe', async () => {
  const data = Buffer.alloc(limit, 120);
  data[0] = 65;
  data[data.length - 1] = 90;
  const { file, calls } = fixture(data, 0, 509);
  const read = file.handle.read;
  const buffers = new Set();
  file.handle.read = async (buffer, ...args) => {
    buffers.add(buffer);
    return read(buffer, ...args);
  };
  assert.deepEqual(await readBoundedSearchFile(file), data);
  assert.equal(calls.at(-1).position, limit);
  assert.equal(calls.at(-1).length, 1);
  assert.equal([...buffers].reduce((sum, buffer) => sum + buffer.length, 0), limit + 1);
  assert.ok(calls.every(({ position, length }) => length > 0 && length <= 65536 && position + length <= limit + 1));
});

test('shrinking or empty files never expose unused bytes from a partially filled chunk', async () => {
  for (const data of [Buffer.alloc(0), Buffer.from('shortened')]) {
    const { file, calls } = fixture(data, 65536, 2);
    assert.deepEqual(await readBoundedSearchFile(file), data);
    assert.equal(calls.at(-1).position, data.length);
  }
});

test('cancellation after multiple short reads does not return a partial chunk', async () => {
  const { file, calls } = fixture(Buffer.alloc(1024, 97), 1024, 3);
  assert.equal(await readBoundedSearchFile(file, () => calls.length >= 5), undefined);
  assert.equal(calls.length, 5);
  assert.deepEqual(calls.map(call => call.position), [0, 3, 6, 9, 12]);
});
