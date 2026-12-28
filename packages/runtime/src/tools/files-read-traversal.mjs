import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, chown, copyFile, cp, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, unlink } from 'node:fs/promises';
import { liveConfig, runtimeConfig } from '../config.mjs';
import { documentKind } from '../documents.mjs';
import {isolatedFileDirectory} from './isolated-file-directory.mjs';
import { extractDocumentText } from '../document-text-task.mjs';
import { describeFilesystemFailure } from '../permissions.mjs';
import {validIsolatedPath} from './isolated-file-path.mjs';
import { clampInteger, decodeText, displayPath, fail, fitsOutput, globToRegExp, image, isInsideRoot, looksBinary, multi, pageLines, resolveSafePath, splitLines, text, throwIfCancelled } from '../util.mjs';


import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_INLINE_FILE_BYTES, READ_NOFOLLOW_NONBLOCK, assertSnapshotEof, assertIsolatedLinkCount, assertIsolatedContentFile, assertIsolatedDescriptor, detectEol, openDirectoryPath, openEntryAtPath, openReadRegularFile, readRegularBuffer } from './files-secure-paths.mjs';

import { fileInfoTextMetrics } from './file-info-text-metrics.mjs';

export async function collectTree(root, { maxFiles = 500, skip = [], signal = null, acceptFile = null, acceptPath = null, maxEntries = Infinity, deadline = Infinity } = {}) {
  throwIfCancelled(signal);
  const found = [];
  const denied = [];
  let visited = 0;
  let scanLimited = false;
  const scanExpired = () => {
    if (visited >= maxEntries || performance.now() >= deadline) scanLimited = true;
    return scanLimited;
  };
  const skipName = name => skip.some(entry => (entry.endsWith('*') ? name.startsWith(entry.slice(0, -1)) : name === entry));
  const visitDirectory = async (directory, logicalBase) => {
    throwIfCancelled(signal);
    if (scanExpired()) return;
    let entries;
    try {
      entries = await readdir(directory.anchor, { withFileTypes: true });
    } catch {
      throwIfCancelled(signal);
      denied.push(logicalBase);
      return;
    }
    for (const entry of entries) {
      throwIfCancelled(signal);
      if (found.length >= maxFiles || scanExpired()) return;
      visited += 1;
      if (entry.isSymbolicLink() || skipName(entry.name)) continue;
      const childLogical = path.join(logicalBase, entry.name);
      const childAnchor = path.join(directory.anchor, entry.name);
      if (entry.isDirectory()) {
        let child;
        try {
          child = await openDirectoryPath(childAnchor);
          const info = await child.handle.stat();
          if (!info.isDirectory()) fail('Filesystem path component is not a directory');
          await visitDirectory(child, childLogical);
        } catch {
          throwIfCancelled(signal);
          denied.push(childLogical);
        } finally {
          if (child) await child.close().catch(() => {});
        }
      } else if (entry.isFile() && (!acceptPath || acceptPath(childLogical))) {
        let opened;
        try {
          opened = await openListEntry(directory, entry.name);
          const info = opened.info;
          const accepted = info.isFile() && (!acceptFile || await acceptFile(childLogical, info));
          throwIfCancelled(signal);
          if (accepted) found.push(childLogical);
        } catch {
          throwIfCancelled(signal);
          denied.push(childLogical);
        } finally {
          if (opened) await opened.close().catch(() => {});
        }
      }
      throwIfCancelled(signal);
      if (found.length >= maxFiles || scanLimited) return;
    }
    throwIfCancelled(signal);
  };
  let directory;
  try {
    directory = await openDirectoryPath(root);
    await visitDirectory(directory, root);
  } catch {
    // A cancelled walk must not degrade into the "root is a single file" fallback below.
    throwIfCancelled(signal);
    let opened;
    try {
      opened = await openEntryAtPath(root, READ_NOFOLLOW_NONBLOCK);
      const info = await opened.handle.stat();
      if (info.isFile()) {
        if ((!acceptPath || acceptPath(root)) && (!acceptFile || await acceptFile(root, info))) found.push(root);
      } else denied.push(root);
      throwIfCancelled(signal);
    } catch {
      throwIfCancelled(signal);
      denied.push(root);
    } finally {
      if (opened) await opened.close().catch(() => {});
    }
  } finally {
    if (directory) await directory.close().catch(() => {});
  }
  throwIfCancelled(signal);
  return { files: found, denied, scanLimited };
}

// Every path a multi-file tool is about to touch passes through the same confinement check as a
// single-file call, so dropping the traversal shortcut cannot widen what is reachable.
export async function confineAll(paths) {
  const safe = [];
  for (const target of paths) {
    try { safe.push(await resolveSafePath(target)); } catch { /* outside the allowed roots: skip it */ }
  }
  return safe;
}

export async function readTextFile(absolute, options = {}) {
  let opened;
  try { opened = await readRegularBuffer(absolute, MAX_INLINE_FILE_BYTES, options); }
  catch (error) {
    if (error?.code === 'ENOENT') fail(`File not found: ${displayPath(absolute)}. Verify the name with list_directory on the known parent before retrying.`);
    throw error;
  }
  const { info, buffer } = opened;
  const decoded = decodeText(buffer);
  if (decoded.encoding === 'utf8' && looksBinary(buffer)) {
    fail(`${displayPath(absolute)} looks like a binary file and cannot be read as text. Use read_image for images, or get_file_info and hash_file for other binaries.`);
  }
  return { info, content: decoded.text, encoding: decoded.encoding, eol: detectEol(decoded.text) };
}

export async function readFileTool(args, extra = {}) {
  const absolute = await resolveSafePath(args.path);
  if(extra.isolatedFiles===true&&(absolute!==args.path||!validIsolatedPath(args.path)))fail('Isolated file path must match exactly');
  // Documents first: a .docx or .pdf is not text, and the binary guard below would refuse it.
  const kind = documentKind(absolute);
  if (kind) {
    const { buffer } = await readRegularBuffer(absolute, MAX_INLINE_FILE_BYTES, { signal: extra.signal, isolatedFiles:extra.isolatedFiles });
    throwIfCancelled(extra.signal);
    const extracted = await extractDocumentText(kind, buffer, { signal: extra.signal });
    throwIfCancelled(extra.signal);
    const documentLines = splitLines(extracted);
    const offset = Number.isFinite(Number(args.offset)) ? Math.trunc(Number(args.offset)) : 0;
    const length = clampInteger(args.length, liveConfig('maxReadLines'), 1, 10000);
    const page = pageLines(documentLines, offset, length);
    const label = kind === 'docx' ? 'Word document' : 'PDF text';
    const header = documentLines.length
      ? `${displayPath(absolute)} (${label}, lines ${page.start + 1}-${page.end} of ${documentLines.length})`
      : `${displayPath(absolute)} (${label}, no text)`;
    return text(`${header}
${page.slice.join('\n')}`);
  }
  const { content, encoding, eol } = await readTextFile(absolute, { signal: extra.signal, isolatedFiles:extra.isolatedFiles });
  throwIfCancelled(extra.signal);
  const lines = splitLines(content);
  const offset = Number.isFinite(Number(args.offset)) ? Math.trunc(Number(args.offset)) : 0;
  const length = clampInteger(args.length, liveConfig('maxReadLines'), 1, 10000);
  const { start, end, slice } = pageLines(lines, offset, length);
  const notes = `${encoding === 'utf8' ? '' : ` ${encoding}`}${eol === '\r\n' ? ' CRLF' : ''}`;
  const header = lines.length
    ? `${displayPath(absolute)} (lines ${start + 1}-${end} of ${lines.length}${notes})`
    : `${displayPath(absolute)} (empty file)`;
  return text(`${header}\n${slice.join('\n')}`);
}

export async function readMultipleFilesTool(args, extra = {}) {
  if (!Array.isArray(args.paths) || !args.paths.length) fail('paths must be a non-empty array');
  if (args.paths.length > 50) fail('paths accepts at most 50 entries per call');
  // Four bounded I/O workers avoid serial head-of-line blocking while retaining
  // deterministic input order and the existing per-file error behavior.
  const sections = new Array(args.paths.length);
  let cursor = 0;
  async function worker() {
    while (true) {
      throwIfCancelled(extra.signal);
      const index = cursor++;
      if (index >= args.paths.length) return;
      const entry = args.paths[index];
      let absolute;
      try {
        absolute = await resolveSafePath(entry, 'paths[]');
      } catch (error) {
        sections[index] = `${String(entry)}: error - ${describeFilesystemFailure(error, { path: error?.path })}`;
        continue;
      }
      try {
        const { content } = await readTextFile(absolute, { signal: extra.signal });
        const lines = splitLines(content);
        const limit = liveConfig('maxReadLines');
        const slice = lines.slice(0, limit);
        const suffix = lines.length > limit ? `\n… ${lines.length - limit} more lines truncated` : '';
        sections[index] = `${displayPath(absolute)}:\n${slice.join('\n')}${suffix}`;
      } catch (error) {
        sections[index] = `${displayPath(absolute)}: error - ${describeFilesystemFailure(error, { path: error?.path })}`;
      }
    }
  }
  const results = await Promise.allSettled(Array.from({ length: Math.min(4, args.paths.length) }, worker));
  throwIfCancelled(extra.signal);
  for (const result of results) if (result.status === "rejected") throw result.reason;
  return text(sections.join('\n\n'));
}

export async function readImageTool(args, extra = {}) {
  const absolute = await resolveSafePath(args.path);
  let opened;
  try { opened = await readRegularBuffer(absolute, MAX_IMAGE_BYTES, { signal: extra.signal }); }
  catch (error) {
    if (error?.code === 'ENOENT') fail(`File not found: ${displayPath(absolute)}`);
    throw error;
  }
  throwIfCancelled(extra.signal);
  const { info, buffer } = opened;
  const mimeType = IMAGE_TYPES.get(path.extname(absolute).toLowerCase());
  if (!mimeType) fail(`${displayPath(absolute)} is not a supported image type (${[...IMAGE_TYPES.keys()].join(', ')})`);
  if (mimeType === 'image/svg+xml') {
    const decoded = decodeText(buffer);
    if (decoded.encoding === 'utf8' && looksBinary(buffer)) fail(`${displayPath(absolute)} looks like a binary file`);
    return text(`SVG image ${displayPath(absolute)} (${info.size} bytes):\n${decoded.text}`);
  }
  return multi([
    { type: 'text', text: `${displayPath(absolute)} — ${mimeType}, ${info.size} bytes` },
    image(buffer.toString('base64'), mimeType),
  ]);
}

export async function hashFileTool(args, extra = {}) {
  if(extra.isolatedFiles===true&&args.algorithm!==undefined&&args.algorithm!=='sha256')fail('Isolated hashing requires SHA-256');
  const absolute = await resolveSafePath(args.path);
  if(extra.isolatedFiles===true&&(absolute!==args.path||!validIsolatedPath(args.path)))fail('Isolated file path must match exactly');
  let opened;
  try { opened = await openReadRegularFile(absolute,extra); }
  catch (error) {
    if (error?.code === 'ENOENT') fail(`File not found: ${displayPath(absolute)}`);
    throw error;
  }
  const { handle, info } = opened;
  const algorithm = String(args.algorithm || 'sha256').toLowerCase();
  if (!['sha256', 'sha1', 'md5'].includes(algorithm)) { await opened.close(); fail('algorithm must be sha256, sha1, or md5'); }
  const hash = createHash(algorithm);
  try {
    if (!Number.isSafeInteger(info.size) || info.size < 0) fail('Invalid file size for hashing');
    const buffer = Buffer.alloc(Math.min(info.size, 256 * 1024));
    let offset = 0;
    while (offset < info.size) {
      throwIfCancelled(extra.signal);
      const length = Math.min(buffer.length, info.size - offset);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      if (!Number.isSafeInteger(bytesRead) || bytesRead <= 0 || bytesRead > length)
        fail('File changed or ended during hashing');
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    throwIfCancelled(extra.signal);
    await assertSnapshotEof(handle, info.size);
    throwIfCancelled(extra.signal);
    const after = await handle.stat();
    throwIfCancelled(extra.signal);
    if(extra.isolatedFiles===true){assertIsolatedContentFile(after);await assertIsolatedDescriptor(absolute,handle,opened.isolatedSnapshot);}
    throwIfCancelled(extra.signal);
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs)
      fail('File changed during hashing');
    return text(`${algorithm} ${hash.digest('hex')}  ${extra.isolatedFiles===true?absolute:displayPath(absolute)} (${info.size} bytes)`);
  } finally {
    await opened.close();
  }
}

export async function openListEntry(directory, name, { metadataOnly = false } = {}) {
  if (!name || name === '.' || name === '..' || path.basename(name) !== name) fail('Invalid directory entry name');
  const absolute = path.join(directory.anchor, name);
  // Windows directory listings need attributes, not FILE_SHARE_READ access.
  // Keep the existing stricter path for confined and content-reading operations.
  if (metadataOnly && process.platform === 'win32' && !runtimeConfig.allowedRoots.length) {
    const info = await lstat(absolute);
    if (info.isSymbolicLink()) fail('Path is a symbolic link');
    return { info, close: async () => {} };
  }
  // The caller already owns this live directory descriptor until enumeration
  // finishes. O_NOFOLLOW still guards the leaf; do not reopen the parent per file.
  const anchored = process.platform === 'linux' && Number.isInteger(directory.handle?.fd) &&
    directory.handle.fd >= 0 && directory.anchor === `/proc/self/fd/${directory.handle.fd}`;
  const opened = anchored ? await open(absolute, READ_NOFOLLOW_NONBLOCK).then(handle => ({ handle, close: () => handle.close() }))
    : await openEntryAtPath(absolute, READ_NOFOLLOW_NONBLOCK);
  try {
    return { handle: opened.handle, info: await opened.handle.stat(), close: opened.close };
  } catch (error) {
    await opened.close().catch(() => {});
    throw error;
  }
}

const LIST_TRUNCATED = '… directory listing truncated; narrow the pattern or path';
function listBudget(header, signal) {
  const rows = [];
  let bytes = Buffer.byteLength(JSON.stringify(header), 'utf8');
  const reserve = Buffer.byteLength(JSON.stringify('\n' + LIST_TRUNCATED), 'utf8') - 2;
  const deadline = performance.now() + 10_000;
  let visited = 0;
  const state = {
    rows, signal, full:false,
    expired() { return state.full ||= performance.now() >= deadline; },
    visit() {
      if (visited >= 20_000 || state.expired()) { state.full = true; return false; }
      visited += 1;
      return true;
    },
    add(row) {
      const cost = Buffer.byteLength(JSON.stringify('\n' + row), 'utf8') - 2;
      if (bytes + cost + reserve > liveConfig('maxOutputBytes')) {
        state.full = true;
        return false;
      }
      bytes += cost;
      rows.push(row);
      return true;
    },
  };
  return state;
}

export async function listEntry(directory, depth, maxDepth, prefix, pattern, displayBase, state) {
  throwIfCancelled(state.signal);
  let entries;
  try {
    entries = await readdir(directory.anchor, { withFileTypes: true });
  } catch (error) {
    throwIfCancelled(state.signal);
    state.add(`${prefix}[DENIED] ${path.basename(displayBase)} (${error instanceof Error ? error.code || error.message : 'unreadable'})`);
    return;
  }
  throwIfCancelled(state.signal);
  if (state.expired()) return;
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  for (const entry of entries) {
    throwIfCancelled(state.signal);
    if (state.full || !state.visit()) break;
    const childDisplay = path.join(displayBase, entry.name);
    if (entry.isDirectory()) {
      state.add(`${prefix}[DIR] ${entry.name}`);
      if (state.full || depth >= maxDepth) continue;
      let child;
      try {
        child = await openDirectoryPath(path.join(directory.anchor, entry.name));
        const childInfo = await child.handle.stat();
        if (!childInfo.isDirectory()) fail('Filesystem path component is not a directory');
        await listEntry(child, depth + 1, maxDepth, prefix + '  ', pattern, childDisplay, state);
      } catch (error) {
        throwIfCancelled(state.signal);
        state.add(`${prefix}  [DENIED] ${entry.name} (${error instanceof Error ? error.code || error.message : 'unreadable'})`);
      } finally {
        if (child) await child.close().catch(() => {});
      }
    } else if (entry.isSymbolicLink()) {
      state.add(`${prefix}[LINK] ${entry.name}`);
    } else {
      if (pattern && !pattern.test(entry.name)) continue;
      let opened;
      try {
        opened = await openListEntry(directory, entry.name, { metadataOnly: true });
        state.add(`${prefix}[${opened.info.isFile() ? 'FILE' : 'SPECIAL'}] ${entry.name}${opened.info.isFile() ? ` (${opened.info.size} bytes)` : ''}`);
      } catch (error) {
        throwIfCancelled(state.signal);
        state.add(`${prefix}[DENIED] ${entry.name} (${error instanceof Error ? error.code || error.message : 'unreadable'})`);
      } finally {
        if (opened) await opened.close().catch(() => {});
      }
    }
  }
  throwIfCancelled(state.signal);
}

export async function listDirectoryTool(args, extra = {}) {
  if(extra.isolatedFiles===true)return isolatedFileDirectory(args,extra);
  throwIfCancelled(extra.signal);
  const absolute = await resolveSafePath(args.path);
  const depth = clampInteger(args.depth, 1, 1, 5);
  const pattern = typeof args.pattern === 'string' && args.pattern.trim() ? globToRegExp(args.pattern.trim()) : null;
  let directory;
  try {
    directory = await openDirectoryPath(absolute);
    const info = await directory.handle.stat();
    if (!info.isDirectory()) fail(`${displayPath(absolute)} is not a directory`);
    const header = displayPath(absolute) + (pattern ? ' · matching ' + args.pattern : '');
    const state = listBudget(header, extra.signal);
    await listEntry(directory, 1, depth, '', pattern, absolute, state);
    if (state.full) state.rows.push(LIST_TRUNCATED);
    return text(header + '\n' + (state.rows.join('\n') || '(empty)'));
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') fail(`Path not found: ${displayPath(absolute)}`);
    throw error;
  } finally {
    if (directory) await directory.close().catch(() => {});
  }
}


export async function openPathForInfo(absolute, { allowParentAlias = false } = {}) {
  if (allowParentAlias && process.platform === 'win32' && !runtimeConfig.allowedRoots.length) {
    const info = await lstat(absolute);
    if (info.isSymbolicLink()) fail('Path is a symbolic link');
    if (info.isFile() || info.isDirectory()) return { info, close: async () => {} };
  }
  let directory;
  try {
    directory = await openDirectoryPath(absolute);
    return { info: await directory.handle.stat(), handle:directory.handle, close: directory.close };
  } catch (directoryError) {
    if(directory)await directory.close().catch(()=>{});
    let canTryFile = directoryError?.code === 'ENOTDIR'
      || directoryError?.code === 'EISDIR'
      || (!directoryError?.code && /not a directory/i.test(directoryError?.message || ''));
    // macOS/BSD lstat rejects a regular file when opening it as a directory.
    // Retry only regular-file leaves; never bypass canonical allowed-root checks.
    if (!canTryFile && process.platform !== 'linux'
        && directoryError?.message === 'Filesystem path component is not a safe directory') {
      const leaf = await lstat(absolute).catch(() => null);
      canTryFile = Boolean(leaf?.isFile() && !leaf?.isSymbolicLink());
    }
    if (!canTryFile) throw directoryError;
  }
  // Metadata on Windows must not require opening a file for reading. Another
  // process may deny FILE_SHARE_READ while lstat still succeeds (e.g. Office).
  // lstat also does not traverse a final symbolic link or junction.
  if (process.platform === 'win32') {
    const info = await lstat(absolute);
    if (info.isSymbolicLink()) fail('Path is a symbolic link');
    if (info.isFile()) return { info, close: async () => {} };
  }
  const opened = await openEntryAtPath(absolute, READ_NOFOLLOW_NONBLOCK, { allowParentAlias });
  try {
    return { info: await opened.handle.stat(), handle:opened.handle, close: opened.close };
  } catch (error) {
    await opened.close().catch(() => {});
    throw error;
  }
}

export async function getPathInfo(absolute) {
  const opened = await openPathForInfo(absolute);
  try { return opened.info; }
  finally { await opened.close().catch(() => {}); }
}

export async function getFileInfoTool(args, extra = {}) {
  const probe = args.exists_only === true;
  if (args.exists_only !== undefined && typeof args.exists_only !== 'boolean') fail('exists_only must be a boolean');
  if (probe && extra.isolatedFiles === true) fail('Existence checks are unavailable in isolated file mode');
  throwIfCancelled(extra.signal);
  const absolute = await resolveSafePath(args.path);
  if(extra.isolatedFiles===true&&(absolute!==args.path||!validIsolatedPath(args.path)))fail("Isolated file path must match exactly");
  let opened;
  try {
    // Only explicit non-isolated metadata requests share the existing read-only
    // parent-alias policy. Internal mutation callers and isolated reads stay strict.
    opened = await openPathForInfo(absolute, { allowParentAlias: extra.isolatedFiles !== true });
  } catch (error) {
    throwIfCancelled(extra.signal);
    // Only an explicit probe can report absence. Root checks, link policy,
    // permission failures and ordinary metadata calls keep their errors.
    if (probe && error?.code === 'ENOENT') return text(JSON.stringify({exists:false}));
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') fail(`Path not found: ${displayPath(absolute)}`);
    throw error;
  }
  const { info } = opened;
  try {
    throwIfCancelled(extra.signal);
    if (probe) return text(JSON.stringify({exists:true,type:info.isDirectory()?'directory':info.isFile()?'file':'special'}));
    if(extra.isolatedFiles===true){
      assertIsolatedLinkCount(info);
      const before=await assertIsolatedDescriptor(absolute,opened.handle);
      const checked=await opened.handle.stat();
      if(checked.dev!==info.dev||checked.ino!==info.ino||checked.size!==info.size||checked.mode!==info.mode||
        checked.mtimeMs!==info.mtimeMs||checked.ctimeMs!==info.ctimeMs||checked.nlink!==info.nlink)fail('Isolated metadata changed');
      await assertIsolatedDescriptor(absolute,opened.handle,before);
      throwIfCancelled(extra.signal);
    }
    const payload = {
      path: extra.isolatedFiles===true?absolute:displayPath(absolute),
      type: info.isDirectory() ? 'directory' : info.isSymbolicLink() ? 'symlink' : info.isFile() ? 'file' : 'special',
      size: info.size,
      createdAt: info.birthtime.toISOString(),
      modifiedAt: info.mtime.toISOString(),
      permissions: `0${(info.mode & 0o777).toString(8)}`,
    };
    if (extra.isolatedFiles!==true && info.isFile() && info.size <= MAX_INLINE_FILE_BYTES) {
      const regular = await readRegularBuffer(absolute, MAX_INLINE_FILE_BYTES, { signal: extra.signal }).catch(() => null);
      throwIfCancelled(extra.signal);
      if (regular && regular.info.dev === info.dev && regular.info.ino === info.ino && regular.info.size === info.size && regular.info.mtimeMs === info.mtimeMs && regular.info.ctimeMs === info.ctimeMs) {
        Object.assign(payload, fileInfoTextMetrics(regular.buffer));
      }
    }
    return text(JSON.stringify(payload, null, 2));
  } finally {
    await opened.close().catch(() => {});
  }
}
