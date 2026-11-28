import { Worker } from 'node:worker_threads';
import { fail, throwIfCancelled } from './util.mjs';

// A single worker per runtime prevents concurrent large document decodes.
// The parser's existing decoded-byte caps still apply; worker heap limits
// do not cap external ArrayBuffer memory.
let active = false;
export async function extractDocumentText(kind, buffer, { signal } = {}) {
  throwIfCancelled(signal);
  if (!['docx', 'pdf'].includes(kind) || !Buffer.isBuffer(buffer) || buffer.length > 20 * 1024 * 1024)
    fail('Invalid or oversized document parser input');
  if (active) fail('Document parser is busy; retry after the current read finishes');
  active = true;
  let worker, timer, onAbort;
  try {
    // Transfer only a dedicated copy of the exact reviewed bytes. No file
    // path, parent environment, or inherited Node loader arguments.
    const bytes = new Uint8Array(buffer);
    worker = new Worker(new URL('./document-text-worker.mjs', import.meta.url), {
      workerData: { kind, bytes }, transferList: [bytes.buffer],
      env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    const text = await new Promise((resolve, reject) => {
      onAbort = () => reject(new Error('Cancelled by the client; document parsing stopped'));
      worker.on('error', () => reject(new Error('Document parser exceeded its resources or failed')));
      worker.once('exit', () => reject(new Error('Document parser exited without a result')));
      worker.once('message', message => {
        if (message?.ok === true && typeof message.text === 'string') resolve(message.text);
        else reject(new Error(typeof message?.error === 'string' ? message.error : 'Document parsing failed'));
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      timer = setTimeout(() => reject(new Error('Document parsing exceeded the 15-second time limit')), 15_000);
    });
    throwIfCancelled(signal);
    return text;
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    // Keep admission closed until the worker has actually exited.
    try { if (worker) await worker.terminate(); }
    finally { active = false; }
    throwIfCancelled(signal);
  }
}
