// macOS directory handles for confined file operations. Node exposes no
// /proc/self/fd traversal here, so each final directory is checked with
// lstat, resolved to its canonical path (/var is a symlink to /private/var)
// and reopened with O_NOFOLLOW and inode identity verification.
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { fail } from '../util.mjs';

export async function openMacDirectory(absolute, { create = false, flags }) {
  if (create) await mkdir(absolute, { recursive: true, mode: 0o700 });
  const before = await lstat(absolute, { bigint: true }).catch(error => {
    // Surface genuine absence to the caller. No fallback or handle is opened.
    if (error?.code === 'ENOENT') throw error;
    return null;
  });
  if (!before || before.isSymbolicLink() || !before.isDirectory())
    fail('Filesystem path component is not a safe directory');
  const canonical = await realpath(absolute).catch(() => null);
  if (!canonical) fail('Filesystem path component is not a safe directory');
  const handle = await open(canonical, flags);
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isDirectory() || info.dev !== before.dev || info.ino !== before.ino)
      fail('Filesystem path component is not a safe directory');
    return { handle, anchor: canonical, close: () => handle.close() };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}
