import path from 'node:path';
import { constants, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { createRipgrepContextCollector, formatContentResult } from './search-context.mjs';
import { readBoundedSearchFile } from './search-bounded-read.mjs';
import { openDirectoryPath, openRegularFile } from './files.mjs';
import { countEvent, recordEvent } from '../telemetry.mjs';
import {
  appendSearchResults,
  createSearchSession,
  finishSearchSession,
  getSearchSession,
  listSearchSessions,
  waitForSearchResults,
} from '../sessions.mjs';
import { clampInteger, displayPath, fail, globToRegExp, looksBinary, requireString, resolveSafePath, splitLines, text, throwIfCancelled } from '../util.mjs';

const SKIP_DIRECTORIES = new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'build', '.cache', '__pycache__', '.venv', 'venv']);
const SKIP_GLOBS = [...SKIP_DIRECTORIES].flatMap(name => [`!**/${name}/`, `!**/${name}/**`]);
const HIDDEN_GLOBS = ['!**/.*', '!**/.*/**'];
const MAX_PATTERN_LENGTH = 400;

let ripgrepPath;

function ripgrep() {
  // REMCP_RUNTIME_FORCE_FALLBACK=1 exercises the dependency-free scanner even where
  // ripgrep is installed, which is how CI covers both code paths.
  if (process.env.REMCP_RUNTIME_FORCE_FALLBACK === '1') return null;
  if (ripgrepPath !== undefined) return ripgrepPath;
  // Resolve from the agent's absolute PATH entries before choosing a search
  // cwd. Never let a searched directory select an executable named rg.
  const executable = process.platform === 'win32' ? 'rg.exe' : 'rg';
  ripgrepPath = null;
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, executable);
    try {
      if (!statSync(candidate).isFile()) continue;
      const result = spawnSync(candidate, ['--no-config', '--version'], { encoding: 'utf8', windowsHide:true, timeout: 5000 });
      if (!result.error && result.status === 0) { ripgrepPath = candidate; break; }
    } catch { /* try the next absolute PATH entry */ }
  }
  return ripgrepPath;
}

function normalizePattern(value, literal, ignoreCase) {
  const pattern = requireString(value, 'pattern');
  if (pattern.length > MAX_PATTERN_LENGTH) fail(`pattern must be at most ${MAX_PATTERN_LENGTH} characters`);
  if (literal) return { regex: null, literal: pattern, patternIsLiteral: true };
  // The flag has to be baked into the expression: the fallback scanner has no separate
  // case-folding step, so `ignoreCase` used to be silently ignored without ripgrep.
  try { return { regex: new RegExp(pattern, ignoreCase ? 'gi' : 'g'), literal: null, patternIsLiteral: false }; } catch (error) {
    // Silently downgrading an invalid regular expression to a substring search changes the
    // meaning of the call without telling anyone.
    fail(`pattern is not a valid regular expression (${error instanceof Error ? error.message : String(error)}). Pass literalSearch: true to search for this text literally.`);
  }
}

// "*.js|*.ts" is the documented alternation form; ripgrep needs one -g per glob.
function splitGlobs(value) {
  return String(value || '').split('|').map(part => part.trim()).filter(Boolean);
}

// A file search pattern without any glob metacharacter means "files whose name contains
// this text", which is how callers read `pattern: "auth"`.
function fileNameGlob(pattern) {
  return pattern.includes('/') || /[*?[\]{}]/.test(pattern) ? pattern : `*${pattern}*`;
}

function searchGlobMatcher(pattern, ignoreCase = false) {
  const scoped = pattern.includes('/');
  const glob = globToRegExp(pattern.replace(/^\.\//, ''));
  const expression = ignoreCase ? new RegExp(glob.source, 'i') : glob;
  return relative => expression.test(scoped ? relative : path.posix.basename(relative));
}

function fileNameMatcher(pattern, ignoreCase) {
  return searchGlobMatcher(fileNameGlob(pattern), ignoreCase);
}

function ripgrepGlob(pattern) {
  // In ripgrep a leading slash anchors a glob to its working directory.
  return pattern.startsWith('./') ? `/${pattern.slice(2)}` : pattern;
}

function searchRelativePath(value) {
  return value.split(path.sep).join('/').replace(/^\.\//, '');
}

function matchLine(line, matcher, ignoreCase) {
  if (matcher.literal) {
    return ignoreCase ? line.toLowerCase().includes(matcher.literal.toLowerCase()) : line.includes(matcher.literal);
  }
  matcher.regex.lastIndex = 0;
  return matcher.regex.test(line);
}

function rememberSearchWarning(session, warning) {
  if (session.warning) return;
  session.warning = warning instanceof Error ? warning.message : String(warning);
}

function displayRipgrepLine(line, target) {
  // Directory traversal runs relative to the already-open root. Keep the
  // actual path and do not normalize the match text following its filename.
  if (target.kind === 'directory' && (line.startsWith('./') || line.startsWith(`.${path.sep}`))) {
    const prefix = target.displayPath.endsWith(path.sep) ? target.displayPath : `${target.displayPath}${path.sep}`;
    return `${prefix}${line.slice(2)}`;
  }
  if (line === target.anchor) return target.displayPath;
  if (line.startsWith(`${target.anchor}/`)) return `${target.displayPath}${line.slice(target.anchor.length)}`;
  // A directly searched Linux file is opened via a pinned fd, not its
  // pathname. Ripgrep appends ':' for matches and '-' for context lines.
  // Rewrite only that exact anchor prefix; never reopen the user's path.
  if (target.kind === 'file' && (line.startsWith(`${target.anchor}:`) ||
      line.startsWith(`${target.anchor}-`))) {
    return `${target.displayPath}${line.slice(target.anchor.length)}`;
  }
  return line;
}

function ripgrepTraversalWarnings(stderr, target) {
  const lines = String(stderr || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) return null;
  const root = path.resolve(target);
  for (const line of lines) {
    const match = line.match(/^rg: (.*): .* \(os error \d+\)$/);
    if (!match) return null;
    const reported = path.resolve(root, match[1]);
    const relative = path.relative(root, reported);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  }
  return lines;
}

const SEARCH_READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);

function onceAsync(callback) {
  let called = false;
  return async () => {
    if (called) return;
    called = true;
    await callback();
  };
}

async function openSearchTarget(absolute) {
  let directory;
  let directoryError;
  try {
    directory = await openDirectoryPath(absolute);
    const info = await directory.handle.stat();
    if (!info.isDirectory()) fail('Search path is not a directory');
    const close = onceAsync(directory.close);
    const anchor = directory.anchor.replace(/^\/proc\/self\/fd\//, `/proc/${process.pid}/fd/`);
    return { kind:'directory', anchor, displayPath:absolute, close };
  } catch (error) {
    directoryError = error;
    if (directory) await directory.close().catch(() => {});
  }
  try {
    const opened = await openRegularFile(absolute, SEARCH_READ_FLAGS);
    const close = onceAsync(opened.close);
    const anchor = process.platform === 'linux' ? `/proc/${process.pid}/fd/${opened.handle.fd}` : absolute;
    return { kind:'file', anchor, displayPath:absolute, handle:opened.handle, info:opened.info, close };
  } catch (error) {
    if (directoryError?.code === 'ENOENT' || error?.code === 'ENOENT') fail(`Search path not found: ${displayPath(absolute)}`);
    throw error;
  }
}

async function walk(node, options, onFile, isRoot = true) {
  if (node.kind === 'file') {
    await onFile(node);
    return;
  }
  let entries;
  try {
    entries = await readdir(node.anchor, { withFileTypes: true });
  } catch (error) {
    if (isRoot) throw error;
    options.onWarning?.(error);
    return;
  }
  for (const entry of entries) {
    if (options.stopped()) return;
    if (!options.includeHidden && entry.name.startsWith('.')) continue;
    const childDisplay = path.join(node.displayPath, entry.name);
    const childAnchor = path.join(node.anchor, entry.name);
    if (entry.isDirectory()) {
      if (options.skipDirectories.has(entry.name)) continue;
      let child;
      try {
        child = await openDirectoryPath(childAnchor);
        const info = await child.handle.stat();
        if (!info.isDirectory()) fail('Filesystem path component is not a directory');
        await walk({ kind:'directory', anchor:child.anchor, displayPath:childDisplay, close:child.close }, options, onFile, false);
      } catch (error) {
        options.onWarning?.(error);
      } finally {
        if (child) await child.close().catch(() => {});
      }
    } else if (entry.isFile()) {
      let child;
      try {
        child = await openRegularFile(childAnchor, SEARCH_READ_FLAGS);
        await onFile({ kind:'file', displayPath:childDisplay, handle:child.handle, info:child.info });
      } catch (error) {
        options.onWarning?.(error);
      } finally {
        if (child) await child.close().catch(() => {});
      }
    }
  }
}

function runRipgrep(session, { target, pattern, searchType, filePattern, ignoreCase, includeHidden, includeIgnored, contextLines, maxResults, patternIsLiteral }) {
  // Flags must precede the `--` path separator.
  // Ignore ambient ripgrep configuration, including options that follow links.
  const args = ['--no-config', '--no-follow', '--no-heading', '--color', 'never'];
  const directorySearch = target.kind === 'directory';
  const groupedContext = searchType === 'content' && contextLines > 0;
  const searchTarget = directorySearch ? '.' : target.anchor;
  const cwd = directorySearch ? target.anchor : undefined;
  if (ignoreCase) args.push('--ignore-case');
  if (includeHidden) args.push('--hidden');
  // includeIgnored must override both our skip globs and ripgrep's own ignore files.
  if (includeIgnored) args.push('--no-ignore');
  const fileGlobs = splitGlobs(filePattern);
  if (directorySearch) for (const glob of fileGlobs) args.push('-g', ripgrepGlob(glob));
  const intersectName = searchType === 'files' && fileGlobs.length > 0
    ? fileNameMatcher(pattern, ignoreCase) : null;
  if (searchType === 'files') {
    args.push('--files');
    // --iglob is needed for case-insensitive filenames; apply name/glob intersection separately.
    if (!intersectName) args.push(ignoreCase ? '--iglob' : '-g', ripgrepGlob(fileNameGlob(pattern)));
    // Last matching ripgrep glob wins. Explicit default exclusions must follow
    // both caller-supplied filename filters and the generated name glob.
    if (!includeIgnored) for (const glob of SKIP_GLOBS) args.push('-g', glob);
    if (!includeHidden) for (const glob of HIDDEN_GLOBS) args.push('-g', glob);
    args.push('--', searchTarget);
  } else {
    args.push('--line-number', '--with-filename');
    if (patternIsLiteral) args.push('--fixed-strings');
    // NUL delimits the filename unambiguously, even when it contains colons,
    // hyphens or newlines. Remove synthetic separators between context groups.
    if (groupedContext) args.push('--null', '--no-context-separator', '-C', String(contextLines));
    if (directorySearch && !includeIgnored) for (const glob of SKIP_GLOBS) args.push('-g', glob);
    if (directorySearch && !includeHidden) for (const glob of HIDDEN_GLOBS) args.push('-g', glob);
    args.push('--', pattern, searchTarget);
  }
  const child = spawn(ripgrep(), args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide:true });
  session.cancel = () => child.kill('SIGTERM');
  let buffer = '', lineTruncated = false;
  let contextPath = null, parseError = null;
  let stderr = '';
  let collected = 0;
  let capped = false;
  const maxLineChars = 64 * 1024;
  const append = result => {
    collected += 1;
    if (!appendSearchResults(session, [result]) || collected >= maxResults) {
      capped = true;
      child.kill('SIGTERM');
    }
  };
  const stopped = () => capped || parseError !== null || session.status !== 'running';
  const context = groupedContext
    ? createRipgrepContextCollector(file => displayRipgrepLine(file, target), contextLines, maxResults, append, () => collected, stopped)
    : null;
  const invalidContext = () => {
    parseError = 'Malformed ripgrep context output; search results may be incomplete.';
    child.kill('SIGTERM');
  };
  const emitLine = () => {
    const line = lineTruncated ? buffer + ' … [search line truncated]' : buffer;
    buffer = '';
    if (lineTruncated) {
      const warning = 'Long search lines were truncated; use read_file for complete matches.';
      if (!session.warning?.includes(warning)) session.warning = session.warning ? session.warning + '; ' + warning : warning;
    }
    lineTruncated = false;
    if (context) {
      const file = contextPath;
      contextPath = null;
      const row = /^(\d+)([:-])([\s\S]*)$/.exec(line);
      if (!file || !row) { invalidContext(); return; }
      try {
        context.push(file, Number(row[1]), row[2] === ':', row[3].replace(/\r$/, ''));
      } catch {
        invalidContext();
      }
      return;
    }
    if (!line.trim()) return;
    if (intersectName && !intersectName(searchRelativePath(line))) return;
    append(displayRipgrepLine(line, target));
  };
  child.stdout.setEncoding('utf8').on('data', chunk => {
    if (stopped()) return;
    let start = 0;
    while (start < chunk.length && !stopped()) {
      const readingPath = context && contextPath === null;
      const delimiter = chunk.indexOf(readingPath ? '\0' : '\n', start);
      const end = delimiter < 0 ? chunk.length : delimiter;
      if (!lineTruncated) {
        const room = maxLineChars - buffer.length;
        let take = Math.min(end - start, room);
        if (take < end - start) {
          const last = chunk.charCodeAt(start + take - 1);
          if (take > 0 && last >= 0xd800 && last <= 0xdbff) take--;
          lineTruncated = true;
        }
        buffer += chunk.slice(start, start + take);
      }
      if (delimiter < 0) break;
      if (readingPath) {
        if (!buffer || lineTruncated) { invalidContext(); break; }
        contextPath = buffer;
        buffer = '';
      } else {
        emitLine();
      }
      start = delimiter + 1;
    }
  });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = `${stderr}${chunk.toString('utf8')}`.slice(-2000); });
  child.on('error', error => finishSearchSession(session, 'failed', error.message));
  child.on('close', code => {
    if (session.status !== 'running') return;
    if (!stopped() && (buffer || lineTruncated || contextPath !== null)) {
      if (context && contextPath === null) {
        // Explicit binary operands can produce an unframed diagnostic rather
        // than line matches. Do not count it as a content result.
        if (target.kind === 'file' && !lineTruncated &&
            buffer.startsWith(target.anchor + ': binary file matches (')) {
          rememberSearchWarning(session, 'Binary file match omitted; use a text file for context search.');
        } else {
          invalidContext();
        }
      } else {
        emitLine();
      }
    }
    if (parseError) { finishSearchSession(session, 'failed', parseError); return; }
    if (context && !capped) context.finish();
    // ripgrep exits 2 both for fatal invocation errors and for partial traversal errors.
    // Descendant OS errors are recoverable: preserve readable matches and surface a warning.
    if (code === 2 && stderr.trim()) {
      const warnings = ripgrepTraversalWarnings(stderr, target.anchor);
      if (!warnings) { finishSearchSession(session, 'failed', stderr.trim().split(/\r?\n/)[0]); return; }
      rememberSearchWarning(session, warnings.length === 1 ? warnings[0] : `${warnings[0]} (+${warnings.length - 1} more)`);
    }
    finishSearchSession(session, capped ? 'capped' : 'completed');
  });
}

async function runFallback(session, { target, matcher, searchType, filePattern, ignoreCase, contextLines, maxResults, includeHidden, includeIgnored }) {
  const fileGlobs = splitGlobs(filePattern).map(glob => searchGlobMatcher(glob));
  const nameGlob = searchType === 'files' ? fileNameMatcher(session.pattern, ignoreCase) : null;
  let collected = 0, skippedOversize = 0;
  await walk(target, {
    includeHidden,
    skipDirectories: includeIgnored ? new Set() : SKIP_DIRECTORIES,
    stopped: () => session.status !== 'running' || collected >= maxResults || session.resultBudgetReached,
    onWarning: warning => rememberSearchWarning(session, warning),
  }, async file => {
    if (session.status !== 'running' || collected >= maxResults || session.resultBudgetReached) return;
    const relative = searchRelativePath(target.kind === 'file' ? path.basename(file.displayPath) : path.relative(target.displayPath, file.displayPath));
    if (fileGlobs.length && !fileGlobs.some(glob => glob(relative))) return;
    if (searchType === 'files') {
      if (!nameGlob(relative)) return;
      collected += 1;
      appendSearchResults(session, [displayPath(file.displayPath)]);
      return;
    }
    if (!file.info.isFile()) return;
    const buffer = await readBoundedSearchFile(file, () => session.status !== 'running');
    if (buffer === null) { skippedOversize += 1; return; }
    if (!buffer || looksBinary(buffer)) return;
    const lines = splitLines(buffer.toString('utf8'));
    for (let index = 0; index < lines.length; index += 1) {
      if (session.status !== 'running' || collected >= maxResults || session.resultBudgetReached) return;
      if (!matchLine(lines[index], matcher, ignoreCase)) continue;
      const context = [];
      if (contextLines) {
        for (let offset = Math.max(0, index - contextLines); offset <= Math.min(lines.length - 1, index + contextLines); offset += 1) {
          if (offset === index) continue;
          context.push({ number: offset + 1, text: lines[offset] });
        }
      }
      collected += 1;
      appendSearchResults(session, [formatContentResult(file.displayPath, index + 1, lines[index], context)]);
    }
  });
  if (session.status === 'running' && skippedOversize) {
    const warning = `Fallback skipped ${skippedOversize} file(s) exceeding the 2 MiB limit; content results may be incomplete. Use ripgrep for larger files.`;
    session.warning = [session.warning, warning].filter(Boolean).join('; ');
  }
  finishSearchSession(session, session.status === 'running' ? (collected >= maxResults || session.resultBudgetReached ? 'capped' : 'completed') : session.status);
}

export async function startSearchTool(args, extra = {}) {
  throwIfCancelled(extra.signal);
  const target = await resolveSafePath(args.path);
  const pattern = requireString(args.pattern, 'pattern');
  const searchType = String(args.searchType || 'content').toLowerCase();
  if (!['content', 'files'].includes(searchType)) fail('searchType must be content or files');
  const filePattern = typeof args.filePattern === 'string' && args.filePattern.trim() ? args.filePattern.trim() : null;
  if (filePattern && path.isAbsolute(filePattern)) fail('filePattern must be a relative glob such as "*.ts"');
  const ignoreCase = args.ignoreCase === true;
  const includeHidden = args.includeHidden === true;
  const includeIgnored = args.includeIgnored === true;
  const contextLines = clampInteger(args.contextLines, 0, 0, 10);
  const maxResults = clampInteger(args.maxResults, 200, 1, 5000);
  const matcher = searchType === 'content' ? normalizePattern(pattern, args.literalSearch === true, ignoreCase) : { regex: null, literal: pattern, patternIsLiteral: false };
  throwIfCancelled(extra.signal);
  const openedTarget = await openSearchTarget(target);
  if (extra.signal?.aborted) { await openedTarget.close().catch(()=>{}); throwIfCancelled(extra.signal); }
  const session = createSearchSession({ type: searchType, pattern, path: target, filePattern });
  session.release = openedTarget.close;
  countEvent('searchesStarted');
  recordEvent('session_started', { sessionKind: 'search', success: true });
  const options = { target: openedTarget, pattern, searchType, filePattern, ignoreCase, includeHidden, includeIgnored, contextLines, maxResults, matcher, patternIsLiteral: matcher.patternIsLiteral === true };
  // Explicit file operands bypass ripgrep globs; apply the basename filter directly.
  const directFileGlobs = splitGlobs(filePattern).map(glob => searchGlobMatcher(glob));
  const directFileExcluded = openedTarget.kind === 'file' && directFileGlobs.length > 0 &&
    !directFileGlobs.some(glob => glob(searchRelativePath(path.basename(openedTarget.displayPath))));
  if (directFileExcluded) finishSearchSession(session, 'completed');
  else if (ripgrep() && !(openedTarget.kind === 'file' && searchType === 'files')) runRipgrep(session, options);
  else void runFallback(session, options).catch(error => finishSearchSession(session, 'failed', error instanceof Error ? error.message : String(error)));
  await waitForSearchResults(session, 1, 800, extra.signal);
  if (extra.signal?.aborted) { if(session.status==='running') await stopSearchTool({sessionId:session.id}); throwIfCancelled(extra.signal); }
  const initial = session.results.slice(0, 50);
  const status = session.error ? `failed: ${session.error}` : session.status;
  return text([
    `searchId: ${session.id} · type: ${searchType} · status: ${status} · results so far: ${session.results.length}`,
    `pattern: ${pattern} · path: ${displayPath(target)}`,
    session.warning ? `warning: ${session.warning}` : '',
    initial.join('\n'),
    session.results.length > initial.length ? `… ${session.results.length - initial.length} more results buffered; use get_more_search_results with searchId ${session.id}` : '',
  ].filter(Boolean).join('\n'));
}

export async function getMoreSearchResultsTool(args, extra = {}) {
  throwIfCancelled(extra.signal);
  const sessionId = requireString(args.sessionId, 'sessionId');
  const session = getSearchSession(sessionId) || fail('No search session; use list_searches to refresh handles.');
  const length = clampInteger(args.length, 100, 1, 1000);
  const offset = Number.isFinite(Number(args.offset)) ? Math.trunc(Number(args.offset)) : 0;
  if (offset >= 0) await waitForSearchResults(session, offset + length, 1000, extra.signal);
  throwIfCancelled(extra.signal);
  const total = session.results.length;
  let start;
  let end;
  if (offset < 0) {
    start = Math.max(0, total + offset);
    end = total;
  } else {
    start = Math.min(offset, total);
    end = Math.min(start + length, total);
  }
  const status = session.error ? `failed: ${session.error}` : session.status;
  return text([
    `searchId: ${session.id} · status: ${status} · results ${start}-${end} of ${total}`,
    session.warning ? `warning: ${session.warning}` : '',
    session.results.slice(start, end).join('\n'),
  ].filter(Boolean).join('\n'));
}

export async function stopSearchTool(args) {
  const sessionId = requireString(args.sessionId, 'sessionId');
  const session = getSearchSession(sessionId) || fail('No search session; use list_searches to refresh handles.');
  if (session.status !== 'running') return text(`Search ${sessionId} already ${session.status} with ${session.results.length} results.`);
  session.status = 'stopped';
  try { session.cancel?.(); } catch {}
  finishSearchSession(session, 'stopped');
  return text(`Stopped search ${sessionId} with ${session.results.length} results buffered.`);
}

export async function listSearchesTool() {
  const sessions = listSearchSessions();
  if (!sessions.length) return text('No active searches.');
  const rows = sessions.map(session => {
    const runtimeMs = (session.finishedAt || Date.now()) - session.startedAt;
    return `${session.id} · ${session.type} · ${session.status} · ${session.results.length} results · ${Math.round(runtimeMs / 1000)}s · ${session.pattern} (${displayPath(session.path)})`;
  });
  return text(rows.join('\n'));
}

export const searchToolHandlers = {
  start_search: startSearchTool,
  get_more_search_results: getMoreSearchResultsTool,
  stop_search: stopSearchTool,
  list_searches: listSearchesTool,
};
