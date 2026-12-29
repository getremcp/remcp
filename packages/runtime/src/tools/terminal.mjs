import process from 'node:process';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { liveConfig, runtimeConfig } from '../config.mjs';
import { assertAllowedCommand, assertAllowedLiteralData } from '../policy.mjs';
import { recordEvent } from '../telemetry.mjs';
import {
  appendProcessOutput,
  createProcessSession,
  getProcessSession,
  hasNewOutput,
  killSessionTree,
  listProcessSessions,
  markProcessExited,
  releaseProcessChild,
  readNewOutput,
  readOutputRange,
  totalLines,
  waitForProcessActivity,
} from '../sessions.mjs';
import { clampInteger, fail, requireInteger, requireString, structured, text, truncate } from '../util.mjs';

// A managed agent can pin its own npm prefix for self-updates. That internal
// prefix must not break NVM in a terminal launched on behalf of the user.
// Preserve any unrelated npm prefix explicitly configured by the user.
export function terminalChildEnvironment(env = process.env, homeDir = env.HOME || os.homedir()) {
  const child = { ...env };
  if (process.platform === 'win32') return child;
  const managedPrefix = path.resolve(homeDir, '.local', 'share', 'remcp', 'managed-agent');
  for (const key of ['NPM_CONFIG_PREFIX', 'npm_config_prefix']) {
    if (typeof child[key] === 'string' && path.resolve(child[key]) === managedPrefix) {
      delete child[key];
    }
  }
  return child;
}

function shellCommand() {
  if (runtimeConfig.defaultShell) return runtimeConfig.defaultShell;
  if (process.platform === 'win32') return process.env.ComSpec || 'cmd.exe';
  return process.env.SHELL || '/bin/bash';
}

// Never infer stdin semantics from a shell command string or a PID. Only
// a directly launched, fixed system cat binary with no arguments is a data
// sink. All other children retain the original interactive command policy.
const literalDataChildren = new WeakSet();
function systemCat(command, shell) {
  if (!['linux','darwin'].includes(process.platform) || command.trim() !== 'cat' ||
      !/^\/(?:usr\/)?bin\/(?:bash|sh|dash|zsh|ksh)$/.test(shell)) return null;
  const binary = process.platform === 'darwin' ? '/bin/cat' : '/usr/bin/cat';
  try {
    const stat = statSync(binary);
    if (stat.isFile() && stat.uid === 0 && !(stat.mode & 0o022) && (stat.mode & 0o111)) return binary;
  } catch {}
  return null;
}

function usesWindowsCmd(shell) {
  return process.platform === 'win32' && /(?:^|[\\/])cmd(?:\.exe)?$/i.test(shell);
}

function shellArgs(command, shell) {
  // CMD parses its own quoting: wrap the full command and disable CRT escaping below.
  if (usesWindowsCmd(shell)) return ['/d', '/s', '/c', '"' + command + '"'];
  if (process.platform === 'win32' && /(?:^|[\\/])(?:powershell|pwsh)(?:\.exe)?$/i.test(shell)) {
    return ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command];
  }
  return ['-c', command];
}

function describeSession(session) {
  const status = session.exited ? `exited${session.signal ? ` (${session.signal})` : session.exitCode === null ? '' : ` (code ${session.exitCode})`}` : 'running';
  return {
    pid: session.pid,
    status,
    runtimeMs: (session.finishedAt || Date.now()) - session.startedAt,
    lines: totalLines(session),
    exited: Boolean(session.exited),
    exitCode: session.exitCode ?? null,
    signal: session.signal ?? null,
  };
}

function abortError() {
  return new Error('Tool call was cancelled by the client');
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError();
}

// Terminal results have strict tool-specific output schemas. The generic structured() helper uses a
// schema-agnostic {truncated,bytes,preview} envelope above 256 KiB, which is valid for extended
// free-form tools but invalid for start_process/read_process_output and friends. Bound the few
// potentially large terminal strings before mirroring them so structuredContent always keeps the
// declared terminal shape.
function terminalStructured(value, fallbackText) {
  const bounded = { ...value };
  if (typeof bounded.output === 'string') bounded.output = truncate(bounded.output, 128 * 1024);
  if (typeof bounded.partial === 'string') bounded.partial = truncate(bounded.partial, 64 * 1024);
  if (typeof bounded.command === 'string') bounded.command = truncate(bounded.command, 16 * 1024);
  if (typeof bounded.warning === 'string') bounded.warning = truncate(bounded.warning, 8 * 1024);
  if (typeof bounded.pattern === 'string') bounded.pattern = truncate(bounded.pattern, 16 * 1024);
  return structured(bounded, fallbackText);
}

// Reserve room for the text mirror's header and optional warning. The same
// page can be returned as either output or partial, whose cap is 64 KiB.
function outputPageBudget(warning = '') {
  return Math.max(8, Math.min(64 * 1024, liveConfig('maxOutputBytes')) -
    256 - Buffer.byteLength(JSON.stringify(warning), 'utf8'));
}

// The start call promises initial output, not process completion. Return once
// useful output arrives, keeping a short grace window so quick commands can
// still report their real exit status without requiring a follow-up tool call.
// Explicit timeout_ms remains an upper bound, including for silent commands.
// Buffered output needs only a short exit-status grace: 175ms held long-running
// commands even after their first useful text was already ready. A 45ms window
// lets immediate exits report their final code without delaying live feedback.
async function waitForInitialOutput(session, timeoutMs, signal) {
  const deadline = Date.now() + timeoutMs;
  const graceUntil = Date.now() + Math.min(45, timeoutMs);
  while (!session.exited) {
    throwIfAborted(signal);
    const now = Date.now();
    if (now >= deadline || (now >= graceUntil && hasNewOutput(session))) break;
    const wakeAt = now < graceUntil ? Math.min(deadline, graceUntil) : deadline;
    await waitForProcessActivity(session, Math.min(100, Math.max(1, wakeAt - now)), signal);
  }
}

function hasMoreOutput(session) {
  return hasNewOutput(session) || (session.exited && session.outputPending);
}

export async function startProcessTool(args, extra = {}) {
  throwIfAborted(extra.signal);
  const command = requireString(args.command, 'command');
  const shell = shellCommand();
  const verdict = assertAllowedCommand(command, { shell });
  const timeoutMs = clampInteger(args.timeout_ms, 500, 0, 120000);
  // `detached` gives the child its own process group so a session can be stopped as a
  // tree; a pipeline such as `sleep 20 | cat` otherwise survives force_terminate.
  const dataConsumer = systemCat(command, shell);
  const child = spawn(dataConsumer || shell, dataConsumer ? [] : shellArgs(command, shell), {
    cwd: process.cwd(),
    env: terminalChildEnvironment(),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    windowsVerbatimArguments: usesWindowsCmd(shell),
    detached: process.platform !== 'win32',
  });
  // The error listener has to exist before anything can throw: a bogus REMCP_RUNTIME_SHELL
  // used to surface as an unhandled ENOENT that took the whole runtime down.
  child.on('error', error => {
    const session = child.remcpSession;
    if (session) {
      appendProcessOutput(session, `${error.message}\n`);
      markProcessExited(session, null, null);
    }
  });
  if (!child.pid) fail(`Could not start the command with ${shell}`);
  if (dataConsumer) literalDataChildren.add(child);
  const session = createProcessSession({ pid: child.pid, child, command, shell, outputPending: true });
  child.remcpSession = session;
  recordEvent('session_started', { sessionKind: 'process', success: true });

  if (child.stdin) {
    child.stdin.on('error', () => {});
    child.stdin.on('close', () => { session.stdinClosed = true; });
  }
  // Each stream needs its own incremental decoder: UTF-8 characters may
  // span multiple pipe chunks, and stderr must never complete stdout bytes.
  child.stdout?.setEncoding('utf8').on('data', chunk => appendProcessOutput(session, chunk));
  child.stderr?.setEncoding('utf8').on('data', chunk => appendProcessOutput(session, chunk));
  // `exit` carries the real status; `close` only follows once every stdio stream is done,
  // which for a backgrounded child can be seconds later.
  child.on('exit', (code, signal) => markProcessExited(session, code, signal));
  child.on('close', (code, signal) => {
    markProcessExited(session, code, signal);
    child.remcpSession = null;
    releaseProcessChild(session);
  });

  // Once launched, retain the owned session for list_sessions recovery.
  // Cancelling the response must not repeat or silently kill a running command.
  await waitForInitialOutput(session, timeoutMs, extra.signal);
  throwIfAborted(extra.signal);
  const headline = session.exited
    ? `Process ${session.pid} finished${session.exitCode === null ? '' : ` with code ${session.exitCode}`}${session.signal ? ` (${session.signal})` : ''}.`
    : `Process ${session.pid} is running.`;
  // Consume only what is actually returned. A burst can exceed the initial
  // response limit; the remainder must stay available via read_process_output.
  const warning = verdict.note ? truncate(String(verdict.note), Math.min(8192, Math.floor(liveConfig('maxOutputBytes') / 4))) : '';
  const page = readNewOutput(session, 200, 32 * 1024, outputPageBudget(warning));
  const partial = session.lastPartialRead ? page.pop() : '';
  const output = page.join('\n');
  const hasMore = hasMoreOutput(session);
  const next = hasMore ? 'Continue with read_process_output on the same computer and pid.' : '';
  const rendered = [warning, headline, next, output, partial].filter(Boolean).join('\n');
  const status = describeSession(session);
  return terminalStructured({
    ...status,
    hasMore,
    command,
    output,
    ...(partial ? { partial } : {}),
    ...(warning ? { warning } : {}),
  }, rendered);
}

export async function readProcessOutputTool(args, extra = {}) {
  const pid = requireInteger(args.pid, 'pid');
  const session = getProcessSession(pid);
  if (!session) fail(`No ReMCP session with pid ${pid}; use list_sessions to refresh handles.`);
  const timeoutMs = clampInteger(args.timeout_ms, 0, 0, 120000);
  const maxLines = clampInteger(args.length, 200, 1, 5000);
  const hasOffset = args.offset !== undefined && args.offset !== null;
  let slice;
  let range;
  if (hasOffset) {
    // An explicit offset is a peek at a line range: it does not consume the new-output
    // cursor, so a caller can look at the tail and still read everything afterwards.
    // Zero-based from the first line the session produced; negative reads the last N.
    const page = readOutputRange(session, Number(args.offset), maxLines, 32 * 1024, outputPageBudget());
    slice = page.slice;
    range = `${page.start}-${page.end} of ${page.total}`;
    if (page.limited) range += page.partialLine
      ? ' (partial line preview; use sequential read for full output)'
      : ' (page limited by output budget; use sequential read for full output)';
  } else {
    // Wait for a process event, exit, cancellation or deadline. Repeated
    // 200ms wakeups multiplied unnecessarily across many concurrent sessions.
    if (timeoutMs && !hasNewOutput(session)) {
      const deadline = performance.now() + timeoutMs;
      while (!hasNewOutput(session) && (!session.exited || session.outputPending) && performance.now() < deadline) {
        throwIfAborted(extra.signal);
        await waitForProcessActivity(session, Math.max(0, deadline - performance.now()), extra.signal);
      }
    }
    throwIfAborted(extra.signal);
    const before = Math.max(session.cursor, session.droppedLines);
    // Budget the escaped representation before advancing the cursor.
    slice = readNewOutput(session, maxLines, 32 * 1024, outputPageBudget());
    advanceWaitWatermark(session);
    range = slice.length
      ? `${before + 1}-${before + slice.length} of ${totalLines(session)}`
      : `no new output (${totalLines(session)} lines total)`;
  }
  const status = describeSession(session);
  const header = `pid ${pid} ${status.status} · lines ${range}`;
  const output = slice.join('\n');
  return terminalStructured({
    ...status,
    range,
    output,
    explicitOffset:hasOffset,
    hasMore:!hasOffset && hasMoreOutput(session),
  }, `${header}\n${output}`);
}

// The wait watermark uses absolute line and character offsets. Recompute the
// relative index after every append because the bounded ring buffer can evict
// old lines while a call is waiting.
function waitOutputLines(session, cursor, column) {
  const relative = Math.max(0, cursor - session.droppedLines);
  const lines = session.lines.slice(relative);
  if (session.partial) lines.push(session.partial);
  if (lines.length && cursor >= session.droppedLines && column > 0) {
    lines[0] = lines[0].slice(column);
    if (!lines[0]) lines.shift();
  }
  return lines;
}

function setWaitWatermark(session, cursor, column) {
  if (cursor > session.waitCursor || (cursor === session.waitCursor && column > (session.waitCursorColumn || 0))) {
    session.waitCursor = cursor;
    session.waitCursorColumn = column;
  }
}
function readCursorColumn(session) {
  return Math.max(session.cursorColumn || 0,
    session.lastPartialLineIndex === session.cursor ? (session.lastPartialRead || '').length : 0);
}
function advanceWaitWatermark(session) {
  setWaitWatermark(session, session.cursor, readCursorColumn(session));
}

function compileWaiter(pattern) {
  try { return { regex: new RegExp(pattern) }; } catch { return { literal: pattern }; }
}

function waiterMatches(lines, matcher) {
  if (matcher.literal) return lines.some(line => line.includes(matcher.literal));
  matcher.regex.lastIndex = 0;
  return lines.some(line => matcher.regex.test(line));
}

export async function waitForProcessOutputTool(args, extra = {}) {
  const pid = requireInteger(args.pid, 'pid');
  const session = getProcessSession(pid);
  if (!session) fail(`No ReMCP session with pid ${pid}; use list_sessions to refresh handles.`);
  const pattern = requireString(args.pattern, 'pattern');
  const matcher = compileWaiter(pattern);
  const timeoutMs = clampInteger(args.timeout_ms, 10000, 0, 120000);
  const waitCursor = Number.isInteger(session.waitCursor) ? session.waitCursor : session.cursor;
  const waitColumn = session.waitCursorColumn || 0;
  let slice = waitOutputLines(session, waitCursor, waitColumn);
  const bufferedMatch = waiterMatches(slice, matcher);
  const deadline = performance.now() + timeoutMs;
  let matched = bufferedMatch;
  while (!matched && (!session.exited || session.outputPending) && performance.now() < deadline) {
    throwIfAborted(extra.signal);
    await waitForProcessActivity(session, Math.max(0, deadline - performance.now()), extra.signal);
    throwIfAborted(extra.signal);
    slice = waitOutputLines(session, waitCursor, waitColumn);
    matched = waiterMatches(slice, matcher);
  }
  throwIfAborted(extra.signal);
  const fullOutput = slice.join('\n');
  // The text mirror also obeys the live response cap, including its header
  // and unread-output notice. Bound the preview before committing the cursor.
  const output = truncate(fullOutput, outputPageBudget('Unread output remains available via read_process_output.'));
  const end = session.droppedLines + session.lines.length;
  // Wait matching and ordinary reading have separate watermarks. Never
  // consume unread output that was omitted by this response or an earlier wait.
  const coversReadCursor = waitCursor < session.cursor ||
    (waitCursor === session.cursor && waitColumn <= readCursorColumn(session));
  if (output === fullOutput && (coversReadCursor || session.cursor < session.droppedLines)) {
    session.cursor = end;
    session.cursorColumn = 0;
    session.lastPartialRead = session.partial || null;
    session.lastPartialLineIndex = session.partial ? end : null;
  }
  setWaitWatermark(session, end, session.partial.length);
  const status = describeSession(session);
  const headline = matched
    ? `pid ${pid} ${status.status} · pattern matched${bufferedMatch ? ' (already buffered)' : ''}`
    : `pid ${pid} ${status.status} · pattern not matched within ${timeoutMs}ms`;
  return terminalStructured({
    ...status,
    pattern,
    matched,
    bufferedMatch,
    timeoutMs,
    output,
  }, [headline, output, output !== fullOutput ? 'Unread output remains available via read_process_output.' : ''].filter(Boolean).join('\n'));
}

export async function interactWithProcessTool(args, extra = {}) {
  const pid = requireInteger(args.pid, 'pid');
  const session = getProcessSession(pid);
  if (!session) fail(`No ReMCP session with pid ${pid}; use list_sessions to refresh handles.`);
  if (session.exited) fail(`Process ${pid} already exited`);
   const input = typeof args.input === 'string' ? args.input : fail('input must be a string');
   if (session.child && literalDataChildren.has(session.child)) assertAllowedLiteralData(input);
   else assertAllowedCommand(input);
   const timeoutMs = clampInteger(args.timeout_ms, 1000, 0, 120000);

  throwIfAborted(extra.signal);
  const initialCursor = session.droppedLines + session.lines.length;
  const initialColumn = session.partial.length;
  const stdin = session.child?.stdin;
  if (!stdin || stdin.destroyed || session.stdinClosed) {
    fail(`Process ${pid} no longer accepts input`);
  }
  try {
    stdin.write(`${input}\n`);
  } catch (error) {
    // A closed read end used to raise an async EPIPE that killed the runtime.
    session.stdinClosed = true;
    fail(`Could not write to process ${pid}: ${error instanceof Error ? error.message : String(error)}`);
  }
  // Wait for activity after the write boundary, independently of whether
  // the sequential cursor still has unread output. Sending stdin must not
  // discard that backlog or rewind a partial line already delivered.
  const hasResponse = () => {
    const end = session.droppedLines + session.lines.length;
    return end > initialCursor || (end === initialCursor && session.partial.length > initialColumn);
  };
  const deadline = performance.now() + timeoutMs;
  while (!hasResponse() && (!session.exited || session.outputPending) && performance.now() < deadline) {
    throwIfAborted(extra.signal);
    await waitForProcessActivity(session, Math.max(0, deadline - performance.now()), extra.signal);
  }
  throwIfAborted(extra.signal);
  const unreadNotice = 'Unread output remains available via read_process_output.';
  const slice = readNewOutput(session, 200, 32 * 1024, outputPageBudget(unreadNotice));
  advanceWaitWatermark(session);
  const status = describeSession(session);
  const output = slice.join('\n');
  return terminalStructured({
    ...status,
    output,
  }, [`pid ${pid} ${status.status}`, output, hasNewOutput(session) ? unreadNotice : ''].filter(Boolean).join('\n'));
}

export async function forceTerminateTool(args) {
  const pid = requireInteger(args.pid, 'pid');
  const session = getProcessSession(pid);
  if (!session) fail(`No ReMCP session with pid ${pid}; use list_sessions to refresh handles.`);
  if (session.exited) {
    const status = describeSession(session);
    return terminalStructured({ ...status, terminated:false, alreadyExited:true, escalated:false }, `Process ${pid} already exited.`);
  }
  killSessionTree(session, 'SIGTERM');
  const deadline = Date.now() + 2000;
  while (!session.exited && Date.now() < deadline) await waitForProcessActivity(session, 100);
  let escalated = false;
  if (!session.exited) {
    escalated = true;
    killSessionTree(session, 'SIGKILL');
    await waitForProcessActivity(session, 1000);
  }
  const status = describeSession(session);
  return terminalStructured(
    { ...status, terminated:Boolean(session.exited), alreadyExited:false, escalated },
    `Terminated session ${pid}${status.status.startsWith('exited') ? '' : ' (still running)'}. Status: ${status.status}.`,
  );
}

export async function listSessionsTool() {
  const sessions = listProcessSessions();
  const facts = sessions.map(session => {
    const status = describeSession(session);
    const blocked = session.exited ? '' : session.partial ? 'blocked-possibly' : 'idle-or-running';
    return { ...status, blocked, command:session.command.slice(0, 120) };
  });
  if (!facts.length) return terminalStructured({ sessions:[] }, 'No active terminal sessions.');
  const rows = facts.map(session =>
    `pid ${session.pid} · ${session.status} · ${Math.round(session.runtimeMs / 1000)}s · ${session.blocked} · ${session.command}`
  );
  return terminalStructured({ sessions:facts }, rows.join('\n'));
}

export const terminalToolHandlers = {
  start_process: startProcessTool,
  read_process_output: readProcessOutputTool,
  wait_for_process_output: waitForProcessOutputTool,
  interact_with_process: interactWithProcessTool,
  force_terminate: forceTerminateTool,
  list_sessions: listSessionsTool,
};
