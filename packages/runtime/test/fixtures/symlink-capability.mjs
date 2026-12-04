// QA capability probe only. No privileges or device settings are modified.
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function fileSymlinkSkip() {
  if (process.platform !== 'win32') return false;
  const root = mkdtempSync(join(tmpdir(), 'remcp-link-capability-'));
  try {
    const target = join(root, 'target.txt');
    const alias = join(root, 'link.txt');
    writeFileSync(target, 'fixture');
    symlinkSync(target, alias, 'file');
    if (!lstatSync(alias).isSymbolicLink()) throw new Error('Expected native file symlink');
    return false;
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES')
      return 'Windows QA account cannot create file symlinks';
    throw error;
  } finally {
    rmSync(root, { recursive:true, force:true, maxRetries:3, retryDelay:100 });
  }
}
