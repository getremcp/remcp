import process from 'node:process';
import {randomUUID} from 'node:crypto';
import { liveConfig, runtimeConfig } from './config.mjs';

const processSessions = new Map();
const searchSessions = new Map();

const EXITED_SESSION_TTL_MS = 30 * 60 * 1000;
// A stream with no newlines (a minified bundle, `yes`, a binary accidentally catted)
// used to grow `partial` without bound: 40 MB measured, then a RangeError inside the
// data handler killed the runtime. Split long partials and cap the retained characters.
const MAX_PARTIAL_BYTES = 64 * 1024;
const MAX_BUFFERED_CHARS = 8 * 1024 * 1024;
const MAX_SEARCH_CHARS = 4 * 1024 * 1024;
// A per-session limit alone still allows hundreds of completed sessions to
// retain gigabytes. Bound history independently of live process/search state.
// Units estimate UTF-16 characters plus per-row/metadata overhead, not RSS.
const MAX_COMPLETED_HISTORY_UNITS = 32 * 1024 * 1024;
const MAX_COMPLETED_SESSIONS = 512;

function pruneCompletedHistory() {
  const completed = [];
  let units = 0;
  const add = (map, key, session, weight) => {
    units += weight;
    completed.push({map, key, session, weight});
  };
  for (const [pid, session] of processSessions) {
    if (!session.exited || session.child || session.outputPending) continue;
    add(processSessions, pid, session, 256 + session.bufferedChars + session.lines.length * 32 +
      session.partial.length + (session.lastPartialRead?.length || 0) + (session.command?.length || 0));
  }
  for (const [id, session] of searchSessions) {
    if (session.status === 'running') continue;
    add(searchSessions, id, session, 256 + session.resultChars + session.results.length * 32 +
      (session.pattern?.length || 0) + (session.path?.length || 0) + (session.warning?.length || 0));
  }
  if (units <= MAX_COMPLETED_HISTORY_UNITS && completed.length <= MAX_COMPLETED_SESSIONS) return;
  completed.sort((a,b) => (a.session.outputClosedAt ?? a.session.finishedAt) - (b.session.outputClosedAt ?? b.session.finishedAt));
  let count = completed.length;
  for (const item of completed) {
    if (units <= MAX_COMPLETED_HISTORY_UNITS && count <= MAX_COMPLETED_SESSIONS) break;
    item.map.delete(item.key);
    units -= item.weight;
    count--;
  }
}

function trimBuffer(session) {
  const overflow = session.lines.length - liveConfig('maxBufferedLines');
  if (overflow > 0) {
    const removed = session.lines.splice(0, overflow);
    for (const line of removed) session.bufferedChars -= line.length;
    session.droppedLines += overflow;
  }
  while (session.bufferedChars > MAX_BUFFERED_CHARS && session.lines.length > 0) {
    session.bufferedChars -= session.lines.shift().length;
    session.droppedLines += 1;
  }
}

function pushLine(session, line) {
  session.lines.push(line);
  session.bufferedChars += line.length;
}

function notify(session) {
  const waiters = session.waiters.splice(0, session.waiters.length);
  for (const resolve of waiters) resolve();
}

// A waiter whose timer fires first must remove itself, otherwise finished sessions keep
// holding closures until the next append (which may never come).
function waiter(session, timeoutMs, signal = null) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      const index = session.waiters.indexOf(finish);
      if (index !== -1) session.waiters.splice(index, 1);
      resolve();
    };
    const timer = setTimeout(finish, Math.max(0, timeoutMs));
    timer.unref?.();
    session.waiters.push(finish);
    signal?.addEventListener('abort', finish, { once:true });
    // The signal can abort between the initial check and listener registration.
    if (signal?.aborted) finish();
  });
}

export function createProcessSession({ pid, child, command, shell, outputPending = false }) {
  const session = {
    pid,
    child,
    command,
    shell,
    startedAt: Date.now(),
    finishedAt: null,
    lines: [],
    partial: '',
    lastPartialRead: null,
    lastPartialLineIndex: null,
    cursorColumn: 0,
    droppedLines: 0,
    bufferedChars: 0,
    cursor: 0,
    // wait_for_process_output has its own consumption watermark. start_process may
    // display initial output and advance the ordinary read cursor, but the first
    // wait must still be able to match that retained output once.
    waitCursor: 0,
    waitCursorColumn: 0,
    exitCode: null,
    signal: null,
    exited: false,
    outputPending,
    waiters: [],
    lastActivityAt: Date.now(),
  };
  processSessions.set(pid, session);
  return session;
}

// Offsets are UTF-16 code units, but no returned page may end halfway
// through a supplementary Unicode character.
function unicodePrefixLength(text, limit, allowOneCharacter = false) {
  let end = Math.min(text.length, limit);
  if (end > 0 && end < text.length) {
    const left = text.charCodeAt(end - 1);
    const right = text.charCodeAt(end);
    if (left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff) {
      end = end === 1 && allowOneCharacter ? 2 : end - 1;
    }
  }
  return end;
}

function drainPartial(session) {
  while (session.partial.length > MAX_PARTIAL_BYTES) {
    const end = unicodePrefixLength(session.partial, MAX_PARTIAL_BYTES);
    pushLine(session, session.partial.slice(0, end));
    session.partial = session.partial.slice(end);
    session.partialSplit = true;
  }
}

export function appendProcessOutput(session, chunk) {
  const combined = session.partial + chunk;
  const parts = combined.split('\n');
  session.partial = parts.pop() ?? '';
  for (const line of parts) pushLine(session, line);
  drainPartial(session);
  trimBuffer(session);
  session.lastActivityAt = Date.now();
  notify(session);
}

export function markProcessExited(session, code, signal) {
  if (session.exited) return;
  // The exit event can precede the final stdout/stderr chunks. Only close
  // proves that the last partial line is complete.
  if (!session.outputPending && session.partial) {
    pushLine(session, session.partial);
    session.partial = '';
  }
  session.exited = true;
  session.exitCode = code;
  session.signal = signal;
  session.finishedAt = Date.now();
  trimBuffer(session);
  notify(session);
  pruneCompletedHistory();
}

export function releaseProcessChild(session) {
  // exit may precede stdio close, so retain the child until streams finish.
  session.child = null;
  session.outputPending = false;
  session.outputClosedAt = Date.now();
  if (session.partial) { pushLine(session, session.partial); session.partial = ''; }
  trimBuffer(session);
  notify(session);
  pruneCompletedHistory();
}

export function getProcessSession(pid) {
  return processSessions.get(pid) || null;
}

export function listProcessSessions() {
  sweep();
  return [...processSessions.values()].sort((a, b) => a.startedAt - b.startedAt);
}

export function absoluteLine(session, index) {
  return session.droppedLines + index + 1;
}

export function totalLines(session) {
  return session.droppedLines + session.lines.length + (session.partial ? 1 : 0);
}

// Count JSON-escaped UTF-8 bytes before committing the output cursor.
function escapedBytes(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8') - 2;
}

function outputPrefixLength(value, chars, bytes, allowOneCharacter) {
  const end = unicodePrefixLength(value, chars, allowOneCharacter);
  if (!Number.isFinite(bytes) || escapedBytes(value.slice(0, end)) <= bytes) return end;
  let length = 0;
  let used = 0;
  for (const point of value.slice(0, end)) {
    const cost = escapedBytes(point);
    if (used + cost > bytes) break;
    used += cost;
    length += point.length;
  }
  return length;
}

export function readNewOutput(session, maxLines = Infinity, maxChars = Infinity, maxBytes = Infinity) {
  const parts = [];
  const lineLimit = Math.max(1, maxLines);
  let remaining = Math.max(1, maxChars);
  let remainingBytes = maxBytes;
  // If the buffer evicted a partially read line, its character offset does
  // not belong to the first remaining line; never skip that fresh output.
  if (session.cursor < session.droppedLines) {
    session.cursor = session.droppedLines;
    session.cursorColumn = 0;
    session.lastPartialRead = null;
    session.lastPartialLineIndex = null;
  }
  let from = session.cursor - session.droppedLines;
  while (from < session.lines.length && parts.length < lineLimit && remaining > 0) {
    const absolute = session.droppedLines + from;
    const line = session.lines[from];
    let skip = session.cursorColumn || 0;
    if (session.lastPartialLineIndex === absolute && session.lastPartialRead
        && line.startsWith(session.lastPartialRead)) {
      skip = Math.max(skip, session.lastPartialRead.length);
    }
    const suffix = line.slice(skip);
    const room = remaining - (parts.length ? 1 : 0);
    if (room <= 0) break;
    const byteRoom = remainingBytes - (parts.length ? 2 : 0);
    if (byteRoom < 0) break;
    const end = outputPrefixLength(suffix, room, byteRoom, parts.length === 0);
    if (end < suffix.length) {
      // Preserve the undispatched tail rather than consuming then truncating it.
      // If the next whole character does not fit, leave it for the next page.
      if (end > 0) {
        parts.push(suffix.slice(0, end));
        session.cursorColumn = skip + end;
      }
      break;
    }
    parts.push(suffix);
    remaining -= suffix.length + (parts.length > 1 ? 1 : 0);
    remainingBytes -= escapedBytes(suffix) + (parts.length > 1 ? 2 : 0);
    from++;
    session.cursor = session.droppedLines + from;
    session.cursorColumn = 0;
    if (session.lastPartialLineIndex === absolute) {
      session.lastPartialRead = null;
      session.lastPartialLineIndex = null;
    }
  }
  // Partial lines may be updated without a newline. Send only newly appended
  // characters, and track even a partial page of that unfinished line.
  if (session.cursor === session.droppedLines + session.lines.length
      && parts.length < lineLimit && remaining > 0 && session.partial
      && session.partial !== session.lastPartialRead) {
    const sent = session.lastPartialLineIndex === session.cursor
      && session.partial.startsWith(session.lastPartialRead || '')
      ? session.lastPartialRead || '' : '';
    const room = remaining - (parts.length ? 1 : 0);
    if (room > 0) {
      const suffix = session.partial.slice(sent.length);
      const end = outputPrefixLength(suffix, room, remainingBytes - (parts.length ? 2 : 0), parts.length === 0);
      const delta = suffix.slice(0, end);
      if (delta) {
        parts.push(delta);
        session.lastPartialRead = sent + delta;
        session.lastPartialLineIndex = session.cursor;
      }
    }
  }
  return parts;
}

export function hasNewOutput(session) {
  if (session.cursor < session.droppedLines + session.lines.length) return true;
  return Boolean(session.partial && session.partial !== session.lastPartialRead);
}

// A ranged read is a peek: it must not consume the new-output cursor, or reading a tail
// makes the lines before it undeliverable.
export function readOutputRange(session, offset, length, maxChars = Infinity, maxBytes = Infinity) {
  const snapshot = session.lines.concat(session.partial ? [session.partial] : []);
  const total = session.droppedLines + snapshot.length;
  const requested = Number.isFinite(Number(offset)) ? Math.trunc(Number(offset)) : 0;
  const start = requested < 0
    ? Math.max(0, snapshot.length + requested)
    : Math.max(0, Math.min(requested - session.droppedLines, snapshot.length));
  const limit = Math.min(snapshot.length, start + Math.max(1, Math.trunc(length || 200)));
  const slice = [];
  let chars = maxChars, bytes = maxBytes, partialLine = false;
  for (let index = start; index < limit; index++) {
    const line = snapshot[index];
    const separator = slice.length ? 1 : 0;
    const room = chars - separator, byteRoom = bytes - 2 * separator;
    if (room <= 0 || byteRoom < 0) break;
    const count = outputPrefixLength(line, room, byteRoom, !slice.length);
    if (count < line.length) {
      // Prefer complete lines. An oversized first line is an explicit preview;
      // the independent sequential cursor still exposes every character.
      if (!slice.length && count > 0) {
        slice.push(line.slice(0, count));
        partialLine = true;
      }
      break;
    }
    slice.push(line);
    chars -= separator + line.length;
    bytes -= 2 * separator + escapedBytes(line);
  }
  return {
    slice, start: session.droppedLines + start + 1,
    end: session.droppedLines + start + slice.length, total,
    limited: partialLine || slice.length < limit - start, partialLine,
  };
}

export async function waitForProcessActivity(session, timeoutMs, signal = null) {
  if ((session.exited && !session.outputPending) || signal?.aborted) return;
  await waiter(session, timeoutMs, signal);
}

export async function waitForProcessExit(session, timeoutMs) {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (!session.exited && Date.now() < deadline) {
    await waitForProcessActivity(session, Math.min(100, Math.max(10, deadline - Date.now())));
  }
}

export function createSearchSession({ type, pattern, path, filePattern }) {
  const session = {
    id: `search-${randomUUID()}`,
    type,
    pattern,
    path,
    filePattern: filePattern || null,
    startedAt: Date.now(),
    finishedAt: null,
    results: [],
    resultChars: 0,
    resultBudgetReached: false,
    status: 'running',
    error: null,
    warning: null,
    cancel: null,
    release: null,
    waiters: [],
    lastActivityAt: Date.now(),
  };
  searchSessions.set(session.id, session);
  return session;
}

export function appendSearchResults(session, results) {
  if (session.status !== 'running' || session.resultBudgetReached) return false;
  for (const result of results) {
    if (session.resultChars + result.length > MAX_SEARCH_CHARS) {
      session.resultBudgetReached = true;
      const warning = 'Search result memory budget reached; narrow the search to retrieve more matches.';
      session.warning = session.warning ? session.warning + '; ' + warning : warning;
      break;
    }
    session.results.push(result);
    session.resultChars += result.length;
  }
  session.lastActivityAt = Date.now();
  notify(session);
  return !session.resultBudgetReached;
}

export function finishSearchSession(session, status, error = null) {
  if (session.finishedAt !== null) return;
  session.status = status;
  session.error = error ? String(error) : null;
  session.finishedAt = Date.now();
  session.cancel = null;
  const release = session.release;
  session.release = null;
  try { if (release) void Promise.resolve(release()).catch(() => {}); } catch {}
  notify(session);
  pruneCompletedHistory();
}

export function getSearchSession(id) {
  return searchSessions.get(String(id)) || null;
}

export function listSearchSessions() {
  sweep();
  return [...searchSessions.values()].sort((a, b) => a.startedAt - b.startedAt);
}

export async function waitForSearchResults(session, count, timeoutMs, signal = null) {
  if (session.results.length >= count || session.status !== 'running') return;
  await waiter(session, timeoutMs, signal);
}

export function sweep(now = Date.now()) {
  for (const [pid, session] of processSessions) {
    const retainedSince = session.outputClosedAt ?? session.finishedAt;
    if (session.exited && !session.child && !session.outputPending && retainedSince && now - retainedSince > EXITED_SESSION_TTL_MS) processSessions.delete(pid);
  }
  for (const [id, session] of searchSessions) {
    if (session.status !== 'running' && session.finishedAt && now - session.finishedAt > EXITED_SESSION_TTL_MS) searchSessions.delete(id);
  }
  pruneCompletedHistory();
}

// Eviction used to run only inside list_sessions/list_searches, so an agent that never
// listed them kept abandoned sessions (and their result arrays) in memory forever.
let sweepTimer = null;
export function startSessionSweeper(intervalMs = 5 * 60 * 1000) {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => sweep(), intervalMs);
  sweepTimer.unref?.();
}

// The child is spawned detached on POSIX so it owns a process group; killing the group
// takes the whole tree with it (`sleep 20 | cat` used to survive `force_terminate`).
export function killSessionTree(session, signal = 'SIGKILL') {
  const child = session.child;
  if (!child || session.exited) return false;
  try {
    if (process.platform === 'win32') return child.kill(signal);
    if (child.pid) process.kill(-child.pid, signal);
    else return child.kill(signal);
    return true;
  } catch {
    try { return child.kill(signal); } catch { return false; }
  }
}

export function shutdownSessions() {
  if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null; }
  for (const session of processSessions.values()) {
    if (!session.exited) killSessionTree(session, 'SIGKILL');
  }
  for (const session of searchSessions.values()) {
    if (session.status === 'running' && session.cancel) {
      try { session.cancel(); } catch {}
    }
  }
}
