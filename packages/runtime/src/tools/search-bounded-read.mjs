const MAX_FALLBACK_FILE_BYTES = 2 * 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;

// Keep the admitted descriptor; never reopen by pathname. A one-byte overflow
// probe detects growth even if the original stat was below the limit.
// null = oversized, undefined = cancelled, Buffer = complete bounded read.
export async function readBoundedSearchFile(file, stopped = () => false) {
  if (file.info.size > MAX_FALLBACK_FILE_BYTES) return null;
  const chunks = [];
  let offset = 0;
  while (!stopped()) {
    const desired = offset === 0 ? Math.max(1, file.info.size + 1) : CHUNK_BYTES;
    const length = Math.min(CHUNK_BYTES, desired, MAX_FALLBACK_FILE_BYTES + 1 - offset);
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await file.handle.read(buffer, 0, length, offset);
    if (stopped()) return undefined;
    if (bytesRead === 0) return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, offset);
    offset += bytesRead;
    if (offset > MAX_FALLBACK_FILE_BYTES) return null;
    chunks.push(buffer.subarray(0, bytesRead));
  }
  return undefined;
}
