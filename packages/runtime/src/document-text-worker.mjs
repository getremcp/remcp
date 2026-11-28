import { parentPort, workerData } from 'node:worker_threads';
import { readDocxText, readPdfText } from './documents.mjs';

try {
  const { kind, bytes } = workerData;
  if (!['docx', 'pdf'].includes(kind) || !(bytes instanceof Uint8Array)) throw Error('Invalid document parser request');
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = kind === 'docx' ? readDocxText(buffer) : readPdfText(buffer);
  parentPort.postMessage({ ok: true, text });
} catch (error) {
  parentPort.postMessage({ ok: false, error: error instanceof Error ? error.message : 'Document parsing failed' });
}
