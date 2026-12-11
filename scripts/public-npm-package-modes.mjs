import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const packageRoots = ['packages/client', 'packages/runtime'];
// Public executables are a reviewed part of the package contract, not inferred
// from checkout permissions or a shebang. Other files are data.
const executables = new Set([
  'packages/client/bin/remcp.mjs',
  'packages/runtime/src/index.mjs',
  'packages/runtime/src/compact.mjs',
  'packages/runtime/src/helpers/wayland-eis-helper.py',
]);

export function publicNpmFileMode(relative) {
  return packageRoots.some(root => relative.startsWith(root + '/'))
    ? (executables.has(relative) ? 0o755 : 0o644)
    : undefined;
}

function safePackagePath(root, relative) {
  const segments = relative.split('/');
  if (publicNpmFileMode(relative) === undefined || relative.includes('\\') ||
      segments.some(part => !part || part === '.' || part === '..')) {
    throw Error('Unsafe npm package path: ' + relative);
  }
  let path = root;
  for (const [i, part] of segments.entries()) {
    path = join(path, part);
    const st = lstatSync(path);
    if (i < segments.length - 1 ? !st.isDirectory() : !st.isFile() || st.nlink !== 1) {
      throw Error('Unsafe npm package file: ' + relative);
    }
  }
  return path;
}

export function normalizePublicNpmFiles(root, paths) {
  const verified = paths.map(relative => [safePackagePath(root, relative), publicNpmFileMode(relative)]);
  for (const [path, mode] of verified) {
    if ((lstatSync(path).mode & 0o7777) !== mode) chmodSync(path, mode);
  }
}

function run(cmd, args, cwd) {
  const child = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
  if (child.error || child.status !== 0) {
    throw Error(cmd + ' failed: ' + (child.error?.message || child.stderr?.trim() || child.status));
  }
  return child.stdout;
}

function listPublicNpmFiles(root) {
  const paths = run('git', ['ls-files', '-z', '--cached', '--', ...packageRoots], root).split('\0').filter(Boolean);
  if (new Set(paths).size !== paths.length ||
      !packageRoots.every(pkg => paths.includes(pkg + '/package.json')) ||
      ![...executables].every(path => paths.includes(path))) throw Error('Incomplete npm package source inventory');
  return paths;
}

function npmPackHash(cwd, out, args = []) {
  const entries = JSON.parse(run('npm',
    ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', out, ...args], cwd));
  if (entries.length !== 1 || !/^[a-zA-Z0-9._-]+\.tgz$/.test(entries[0].filename)) {
    throw Error('Unexpected npm pack result');
  }
  return createHash('sha256').update(readFileSync(join(out, entries[0].filename))).digest('hex');
}

function packHashes(source, paths, root, mask) {
  const previous = process.umask(mask);
  try {
    const out = join(root, 'archives');
    mkdirSync(out, { recursive: true });
    for (const relative of paths) {
      const expected = safePackagePath(source, relative);
      const target = join(root, relative);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, readFileSync(expected), { flag: 'wx' });
    }
    normalizePublicNpmFiles(root, paths);
    return packageRoots.map(pkg => npmPackHash(join(root, pkg), out));
  } finally { process.umask(previous); }
}

export function verifyPublicNpmReproducibility(source, paths = listPublicNpmFiles(source)) {
  const scratch = mkdtempSync(join(tmpdir(), 'remcp-npm-repro-'));
  try {
    const normal = packHashes(source, paths, join(scratch, '022'), 0o022);
    const privateModes = packHashes(source, paths, join(scratch, '077'), 0o077);
    if (!normal.every((hash, i) => hash === privateModes[i])) throw Error('npm tarballs differ between umask 022 and 077');
    return normal;
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

function verifyPublicNpmWorkspace(root) {
  const expected = verifyPublicNpmReproducibility(root);
  const scratch = mkdtempSync(join(tmpdir(), 'remcp-npm-workspace-'));
  try {
    for (const [i, pkg] of packageRoots.entries()) {
      // The workflow publishes from these same workspace manifests. A lifecycle
      // hook could mutate the payload between this check and npm publish.
      const manifest = JSON.parse(readFileSync(join(root, pkg, 'package.json'), 'utf8'));
      const hooks = ['prepublishOnly', 'prepack', 'prepare', 'postpack', 'publish', 'postpublish'];
      if (hooks.some(hook => Object.hasOwn(manifest.scripts ?? {}, hook))) {
        throw Error('Unexpected npm publication lifecycle hook: ' + pkg);
      }
      const actual = npmPackHash(root, scratch, ['--workspace', pkg]);
      if (actual !== expected[i]) throw Error('Working npm package differs from normalized tracked files: ' + pkg);
    }
    return expected;
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [action, ...extra] = process.argv.slice(2);
  if (extra.length) throw Error('Expected only --normalize or --verify');
  const root = process.cwd();
  if (action === '--normalize') normalizePublicNpmFiles(root, listPublicNpmFiles(root));
  else if (action === '--verify') {
    for (const [i, hash] of verifyPublicNpmWorkspace(root).entries()) console.log(packageRoots[i] + ' sha256=' + hash);
  } else throw Error('Expected --normalize or --verify');
}
