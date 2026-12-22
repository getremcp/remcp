import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { access, chmod, chown, copyFile, cp, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { liveConfig, runtimeConfig } from '../config.mjs';
import {assertIsolatedBinding} from './isolated-file-binding.mjs';
import {openMacDirectory} from './files-macos-paths.mjs';
import { documentKind, readDocxText, readPdfText } from '../documents.mjs';
import { diffStats, unifiedDiff } from '../diff.mjs';
import { describeFilesystemFailure } from '../permissions.mjs';
import { capturePortalScreenshot, isWaylandSession } from '../screenshot-portal.mjs';
import { applyHunks, parseUnifiedDiff } from '../patch.mjs';
import { countEvent, recordEvent } from '../telemetry.mjs';
import { clampInteger, decodeText, displayPath, fail, fitsOutput, globToRegExp, image, isInsideRoot, looksBinary, multi, pageLines, resolveSafePath, splitLines, text, throwIfCancelled } from '../util.mjs';

export const MAX_INLINE_FILE_BYTES = 20 * 1024 * 1024;
// An image travels base64-encoded, which costs a third more bytes. The agent's stdio transport holds
// 24 MiB and the relay's WebSocket frames hold 32 MiB, so 8 MiB of image is ~11 MiB on the wire with
// room to spare; anything larger goes through read_binary in chunks instead. Binary chunks are 4 MiB
// for the same reason: four times fewer round trips for the same file.
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_BINARY_CHUNK_BYTES = 1024 * 1024;
export const IMAGE_TYPES = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'],
  ['.webp', 'image/webp'], ['.bmp', 'image/bmp'], ['.svg', 'image/svg+xml'], ['.avif', 'image/avif'],
]);

export function detectEol(content) {
  const crlf = (content.match(/\r\n/g) || []).length;
  const lf = (content.match(/(?<!\r)\n/g) || []).length;
  return crlf > lf ? '\r\n' : '\n';
}

// Only regular files can be read: a FIFO blocks until a writer appears, a device node can be
// endless, and both would hang or flood a tool call instead of returning an answer.
export function assertRegularFile(info, absolute) {
  if (info.isDirectory()) fail(`${displayPath(absolute)} is a directory, not a file`);
  if (!info.isFile()) fail(`${displayPath(absolute)} is not a regular file`);
  return info;
}

export const NOFOLLOW = constants.O_NOFOLLOW || 0;
export const NONBLOCK = constants.O_NONBLOCK || 0;
export const READ_NOFOLLOW = constants.O_RDONLY | NOFOLLOW;
export const READ_NOFOLLOW_NONBLOCK = READ_NOFOLLOW | NONBLOCK;
export const READWRITE_NOFOLLOW = constants.O_RDWR | NOFOLLOW;
export const WRITE_CREATE_NOFOLLOW = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW | NONBLOCK;
export const WRITE_TRUNCATE_NOFOLLOW = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NOFOLLOW | NONBLOCK;
export const DIRECTORY_READ_NOFOLLOW = constants.O_RDONLY | (constants.O_DIRECTORY || 0) | NOFOLLOW | NONBLOCK;

export async function openDirectoryFromFilesystemRoot(absolute) {
  if (process.platform === 'darwin') return openMacDirectory(absolute, { flags: DIRECTORY_READ_NOFOLLOW | NONBLOCK });
  const root = path.parse(absolute).root;
  const parts = absolute.slice(root.length).split(path.sep).filter(Boolean);
  const directories = [];
  let current = root;
  const closeDirectories = async () => {
    for (const handle of directories.reverse()) await handle.close().catch(() => {});
  };
  try {
    const rootHandle = await open(root, DIRECTORY_READ_NOFOLLOW);
    directories.push(rootHandle);
    current = `/proc/self/fd/${rootHandle.fd}`;
    for (const part of parts) {
      const candidate = path.join(current, part);
      const next = await open(candidate, DIRECTORY_READ_NOFOLLOW);
      try {
        const info = await next.stat();
        if (!info.isDirectory()) fail('Filesystem path component is not a directory');
        directories.push(next);
        current = `/proc/self/fd/${next.fd}`;
      } catch (error) {
        await next.close().catch(() => {});
        throw error;
      }
    }
    const handle = directories.pop();
    return {
      handle,
      anchor: current,
      close: async () => {
        try { await handle.close(); }
        finally { await closeDirectories(); }
      },
    };
  } catch (error) {
    await closeDirectories();
    throw error;
  }
}

export const secureRootPromises = new Map();

export async function secureAllowedRoot(root) {
  if (!secureRootPromises.has(root)) {
    secureRootPromises.set(root, openDirectoryFromFilesystemRoot(root));
  }
  try {
    return await secureRootPromises.get(root);
  } catch (error) {
    secureRootPromises.delete(root);
    throw error;
  }
}

export async function assertIsolatedDescriptor(absolute,handle,expected){
  const roots=runtimeConfig.allowedRoots;
  if(roots.length!==1)fail('Isolated file binding unavailable');
  const root=await secureAllowedRoot(roots[0]);
  return assertIsolatedBinding(absolute,handle,roots[0],root.handle,expected);
}

export async function cloneDirectory(directory) {
  if (process.platform === 'darwin') return openMacDirectory(directory.anchor, { flags: DIRECTORY_READ_NOFOLLOW | NONBLOCK });
  const handle = await open(`${directory.anchor}/.`, DIRECTORY_READ_NOFOLLOW);
  return {
    handle,
    anchor: `/proc/self/fd/${handle.fd}`,
    close: () => handle.close(),
  };
}

export async function openConfinedDirectoryPath(absolute, create) {
  if (!runtimeConfig.allowedRoots.length || absolute.startsWith('/proc/')) return null;
  const root = runtimeConfig.allowedRoots.find(candidate => isInsideRoot(absolute, candidate));
  if (!root) return null;
  const relative = path.relative(root, absolute);
  if (relative==='..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative)) return null;
  const rootDirectory = await secureAllowedRoot(root);
  const directories = [];
  let current = rootDirectory.anchor;
  const closeDirectories = async () => {
    for (const handle of directories.reverse()) await handle.close().catch(() => {});
  };
  try {
    for (const part of relative.split(path.sep).filter(Boolean)) {
      const candidate = path.join(current, part);
      if (create) {
        await mkdir(candidate, { mode:0o700 }).catch(error => {
          if (error?.code !== 'EEXIST') throw error;
        });
      }
      const handle = await open(candidate, DIRECTORY_READ_NOFOLLOW);
      const info = await handle.stat();
      if (!info.isDirectory()) {
        await handle.close().catch(() => {});
        fail('Filesystem path component is not a directory');
      }
      directories.push(handle);
      current = `/proc/self/fd/${handle.fd}`;
    }
    if (!directories.length) return cloneDirectory(rootDirectory);
    const handle = directories.pop();
    return {
      handle,
      anchor: current,
      close: async () => {
        try { await handle.close(); }
        finally { await closeDirectories(); }
      },
    };
  } catch (error) {
    await closeDirectories();
    throw error;
  }
}

export async function openDescriptorDirectoryPath(absolute, create) {
  const match = absolute.match(/^(\/proc\/(?:self|\d+)\/fd\/\d+)(?:\/(.*))?$/);
  if (!match) return null;
  // The proc-fd entry itself is a symlink. Make it an intermediate component so
  // O_NOFOLLOW protects the referenced directory entry rather than rejecting procfs.
  const base = await open(`${match[1]}/.`, DIRECTORY_READ_NOFOLLOW);
  const directories = [base];
  let current = `/proc/self/fd/${base.fd}`;
  const closeDirectories = async () => {
    for (const handle of directories.reverse()) await handle.close().catch(() => {});
  };
  try {
    for (const part of (match[2] || '').split(path.sep).filter(Boolean)) {
      const candidate = path.join(current, part);
      if (create) {
        await mkdir(candidate, { mode:0o700 }).catch(error => {
          if (error?.code !== 'EEXIST') throw error;
        });
      }
      const handle = await open(candidate, DIRECTORY_READ_NOFOLLOW);
      const info = await handle.stat();
      if (!info.isDirectory()) {
        await handle.close().catch(() => {});
        fail('Filesystem path component is not a directory');
      }
      directories.push(handle);
      current = `/proc/self/fd/${handle.fd}`;
    }
    const handle = directories.pop();
    return {
      handle,
      anchor: current,
      close: async () => {
        try { await handle.close(); }
        finally { await closeDirectories(); }
      },
    };
  } catch (error) {
    await closeDirectories();
    throw error;
  }
}

export async function openDirectoryPath(absolute, { create = false, allowOutside = false } = {}) {
  if (process.platform === 'darwin') return openMacDirectory(absolute, { create, flags: DIRECTORY_READ_NOFOLLOW | NONBLOCK });
  const descriptorBound = process.platform === 'linux' && Boolean(constants.O_NOFOLLOW) && Boolean(constants.O_DIRECTORY);
  if (!descriptorBound) {
    if (create) await mkdir(absolute, { recursive:true, mode:0o700 });
    const info = await lstat(absolute);
    if (info.isSymbolicLink() || !info.isDirectory()) fail('Filesystem path component is not a safe directory');
    const handle = {
      stat: () => stat(absolute),
      chmod: mode => chmod(absolute, mode),
      close: async () => {},
    };
    return { handle, anchor:absolute, descriptorBound:false, close: handle.close };
  }
  const confinedPath = await openConfinedDirectoryPath(absolute, create);
  if (confinedPath) return confinedPath;
  const descriptorPath = await openDescriptorDirectoryPath(absolute, create);
  if (descriptorPath) return descriptorPath;
  if (runtimeConfig.allowedRoots.length && !allowOutside) fail('Path is outside the directories this device allows');
  const root = path.parse(absolute).root;
  const parts = absolute.slice(root.length).split(path.sep).filter(Boolean);
  if (!parts.length) {
    const handle = await open(root, DIRECTORY_READ_NOFOLLOW);
    return { handle, anchor: `/proc/self/fd/${handle.fd}`, close: () => handle.close() };
  }
  const directories = [];
  let current = root;
  const closeDirectories = async () => {
    for (const handle of directories.reverse()) await handle.close().catch(() => {});
  };
  try {
    for (const part of parts) {
      const candidate = path.join(current, part);
      if (create) {
        await mkdir(candidate, { mode:0o700 }).catch(error => {
          if (error?.code !== 'EEXIST') throw error;
        });
      }
      const handle = await open(candidate, DIRECTORY_READ_NOFOLLOW);
      const info = await handle.stat();
      if (!info.isDirectory()) {
        await handle.close().catch(() => {});
        fail('Filesystem path component is not a directory');
      }
      directories.push(handle);
      current = `/proc/self/fd/${handle.fd}`;
    }
    const handle = directories.pop();
    return {
      handle,
      anchor: current,
      close: async () => {
        try { await handle.close(); }
        finally { await closeDirectories(); }
      },
    };
  } catch (error) {
    await closeDirectories();
    throw error;
  }
}

export async function openEntryAtPath(absolute, flags, { allowParentAlias = false } = {}) {
  const descriptorFile = /^\/proc\/(?:self|\d+)\/fd\/\d+$/.test(absolute);
  if (process.platform === 'linux' && constants.O_NOFOLLOW && constants.O_DIRECTORY && !descriptorFile) {
    const parentPath = path.dirname(absolute);
    const readOnly = flags === READ_NOFOLLOW || flags === READ_NOFOLLOW_NONBLOCK;
    // Unrestricted reads use the same parent-alias semantics as directory
    // traversal, while the leaf is still opened with O_NOFOLLOW. Never
    // re-resolve a descriptor path or a confined path through realpath.
    const allowAlias = allowParentAlias && readOnly && !runtimeConfig.allowedRoots.length
      && parentPath !== '/proc' && !parentPath.startsWith('/proc/');
    const parent = await (allowAlias
      ? openLinuxDirectoryAnchor(parentPath)
      : openDirectoryPath(parentPath));
    try {
      const handle = await open(path.join(parent.anchor, path.basename(absolute)), flags);
      return {
        handle,
        close: async () => {
          try { await handle.close(); }
          finally { await parent.close().catch(() => {}); }
        },
      };
    } catch (error) {
      await parent.close().catch(() => {});
      throw error;
    }
  }
  const handle = await open(absolute, flags);
  return { handle, close: () => handle.close() };
}

// A hard link inside an allowed root is the one escape path-based confinement cannot see: the very
// same inode is reachable from outside the root, so a read or write here is visible there (round 2
// audit R2-14). The allowlist is a guardrail, not an inode boundary, so this warns instead of
// refusing — refusing would break legitimate layouts (backups, dotfile managers, deduplicated
// stores). One warning per path keeps a hot loop from flooding the log.
export const hardlinkWarned = new Set();

export function warnOnHardlink(label, info) {
  if (!Number.isFinite(info?.nlink) || info.nlink <= 1 || hardlinkWarned.has(label)) return;
  if (hardlinkWarned.size > 1000) hardlinkWarned.clear();
  hardlinkWarned.add(label);
  countEvent('hardlinkWarnings');
  console.warn(`ReMCP runtime: ${label} has ${info.nlink} hard links, so the same file is reachable from outside the allowed roots`);
}

// Isolated file grants are stricter than the ordinary allowed-root guardrail.
export function assertIsolatedLinkCount(info){
  if(info.isFile()&&info.nlink!==1)fail('Multiply linked files are unavailable to isolated file grants');
}
export const ISOLATED_FILE_CONTENT_LIMIT=8*1024*1024;
export const ISOLATED_FILE_MAX_CHUNK=256*1024;
export function assertIsolatedContentFile(info){
  assertIsolatedLinkCount(info);
  if(!Number.isSafeInteger(info.size)||info.size<0||info.size>ISOLATED_FILE_CONTENT_LIMIT)
    fail('File exceeds the isolated 8 MiB content limit');
}
export async function openRegularFileAtPath(absolute, flags, label = absolute, options = {}) {
  const opened = await openEntryAtPath(absolute, flags, options);
  try {
    const info = assertRegularFile(await opened.handle.stat(), label);
    let isolatedSnapshot;
    if(options.isolatedFiles===true){
      assertIsolatedContentFile(info);
      isolatedSnapshot=await assertIsolatedDescriptor(absolute,opened.handle);
    }else warnOnHardlink(label, info);
    return { handle: opened.handle, info, close: opened.close, isolatedSnapshot };
  } catch (error) {
    await opened.close().catch(() => {});
    throw error;
  }
}

export async function openRegularFile(absolute, flags = READ_NOFOLLOW) {
  return openRegularFileAtPath(absolute, flags, absolute);
}

// Only explicit file reads opt in. Other callers may use O_RDONLY before
// chmod/chown, so read-only descriptor flags alone are not authorization.
export async function openReadRegularFile(absolute, {isolatedFiles=false}={}) {
  return openRegularFileAtPath(absolute, READ_NOFOLLOW_NONBLOCK, absolute, { allowParentAlias:true, isolatedFiles });
}

async function openLinuxDirectoryAnchor(absolute, options = {}) {
  try {
    return await openDirectoryPath(absolute, options);
  } catch (error) {
    if (runtimeConfig.allowedRoots.length) throw error;
    // Unrestricted mode may traverse trusted links such as macOS-style aliases
    // or user-created symlinked directories. Resolve only the anchor; returned
    // tool paths stay lexical so the caller still sees the path it supplied.
    if (options.create) await mkdir(absolute, { recursive:true }).catch(() => {});
    const resolved = await realpath(absolute).catch(() => null);
    if (!resolved) throw error;
    return openDirectoryPath(resolved, options);
  }
}

async function trustedNonLinuxDirectory(absolute, { create = false } = {}) {
  if (create) await mkdir(absolute, { recursive: true });
  const info = await lstat(absolute);
  if (info.isSymbolicLink()) {
    // With configured roots the path is already canonicalized; a remaining
    // symlink component could be a confinement escape. Only unrestricted mode
    // may follow trusted system links such as macOS /tmp -> /private/tmp.
    if (runtimeConfig.allowedRoots.length) fail('Filesystem path component is not a directory');
    const resolved = await realpath(absolute);
    const target = await stat(resolved);
    if (!target.isDirectory()) fail('Filesystem path component is not a directory');
    return resolved;
  }
  if (!info.isDirectory()) fail('Filesystem path component is not a directory');
  return absolute;
}

export async function openWritableParent(absolute, options = {}) {
  if (process.platform === 'linux' && constants.O_NOFOLLOW && constants.O_DIRECTORY) {
    return openLinuxDirectoryAnchor(absolute, { create:true, ...options });
  }
  return { anchor: await trustedNonLinuxDirectory(absolute, { create:true }), close:async() => {} };
}

export async function writeResolvedFile(absolute, content, { append = false, exclusive = false } = {}) {
  const parent = await openWritableParent(path.dirname(absolute));
  let handle;
  try {
    const flags = exclusive ? constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW | NONBLOCK : append
      ? constants.O_WRONLY | constants.O_CREAT | (constants.O_APPEND || 0) | NOFOLLOW | NONBLOCK
      : WRITE_TRUNCATE_NOFOLLOW;
    handle = await open(path.join(parent.anchor, path.basename(absolute)), flags, 0o600);
    await handle.writeFile(content);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await parent.close().catch(() => {});
  }
}

export async function withWritableParent(absolute, callback) {
  const parent = await openWritableParent(path.dirname(absolute));
  try {
    return await callback(path.join(parent.anchor, path.basename(absolute)));
  } finally {
    await parent.close().catch(() => {});
  }
}

export async function openExistingParent(absolute) {
  if (process.platform === 'linux' && constants.O_NOFOLLOW && constants.O_DIRECTORY) {
    return openLinuxDirectoryAnchor(absolute);
  }
  return { anchor: await trustedNonLinuxDirectory(absolute), close:async() => {} };
}

export async function withExistingParent(absolute, callback) {
  const parent = await openExistingParent(path.dirname(absolute));
  try {
    return await callback(path.join(parent.anchor, path.basename(absolute)));
  } finally {
    await parent.close().catch(() => {});
  }
}

export async function ensureDirectoryPath(absolute, options = {}) {
  if (process.platform === 'linux' && constants.O_NOFOLLOW && constants.O_DIRECTORY) {
    const directory = await openLinuxDirectoryAnchor(absolute, { create:true, ...options });
    await directory.close();
    return;
  }
  await trustedNonLinuxDirectory(absolute, { create:true });
}

// Some virtual files report size zero but have readable content. Never
// silently advertise an empty regular-file snapshot or hash for them.
export async function assertSnapshotEof(handle, size) {
  const { bytesRead } = await handle.read(Buffer.alloc(1), 0, 1, size);
  if (bytesRead !== 0) fail('File changed or has non-snapshot size metadata');
}

export async function readRegularBuffer(absolute, maxBytes = MAX_INLINE_FILE_BYTES, { allowParentAlias = true, signal = null, isolatedFiles=false } = {}) {
  throwIfCancelled(signal);
  const opened = await (allowParentAlias ? openReadRegularFile(absolute,{isolatedFiles}) : openRegularFileAtPath(absolute, READ_NOFOLLOW_NONBLOCK, absolute,{isolatedFiles}));
  const { handle, info } = opened;
  try {
    throwIfCancelled(signal);
    if (!Number.isSafeInteger(info.size) || info.size < 0 || info.size > maxBytes) fail(`File is too large to read inline (${info.size} bytes)`);
    const buffer = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < buffer.length) {
      throwIfCancelled(signal);
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!Number.isSafeInteger(bytesRead) || bytesRead <= 0 || bytesRead > buffer.length - offset)
        fail('File changed or ended during inline read');
      offset += bytesRead;
    }
    throwIfCancelled(signal);
    await assertSnapshotEof(handle, info.size);
    throwIfCancelled(signal);
    const after = await handle.stat();
    throwIfCancelled(signal);
    if(isolatedFiles){assertIsolatedContentFile(after);await assertIsolatedDescriptor(absolute,handle,opened.isolatedSnapshot);}
    throwIfCancelled(signal);
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs)
      fail('File changed during inline read');
    return { info, buffer };
  } finally {
    await opened.close();
  }
}

export async function overwriteOpenFile(handle, content) {
  const buffer = Buffer.from(content, 'utf8');
  await handle.truncate(0);
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset, offset);
    if (!bytesWritten) throw new Error('Could not finish writing the open file');
    offset += bytesWritten;
  }
  await handle.truncate(buffer.length);
}

// Traversal helper for every multi-file tool. A symbolic link inside an allowed root can point
// anywhere, so links are never followed and each collected path is resolved through
// resolveSafePath again before a tool reads or writes it. `stat` follows links, which is exactly
// how a symlinked directory inside a root used to expose files outside it.
