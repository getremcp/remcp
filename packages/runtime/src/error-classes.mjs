import { ToolError } from './util.mjs';
// Error telemetry is a small closed vocabulary. Never return an error message,
// path, URL, selector, command, or arbitrary error.code to account telemetry.
const PERMISSION_CODES = new Set(['EACCES', 'EPERM']);
const MISSING_CODES = new Set(['ENOENT', 'ENOTDIR']);
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ETIME']);
const CONNECTION_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH']);
const STORAGE_CODES = new Set(['ENOSPC', 'EDQUOT']);

export const MISSING_HUNK_GUIDANCE = 'patch does not contain any @@ hunks. For one exact change use edit_block. For a unified diff pass path and preview with dry_run. Example:\n@@ -1,1 +1,1 @@\n-before\n+after';

export function classifyRuntimeToolError(error, toolName = '') {
  const code = typeof error?.code === 'string' ? error.code.toUpperCase() : '';
  const message = typeof error?.message === 'string' ? error.message.slice(0, 2048).toLowerCase() : '';
  const browserTool = typeof toolName === 'string' && toolName.startsWith('browser_');
  if (PERMISSION_CODES.has(code)) return 'permission';
  if (MISSING_CODES.has(code)) return 'not_found';
  if (STORAGE_CODES.has(code)) return 'resource_exhausted';
  if (code === 'EBUSY') return 'busy';
  if (TIMEOUT_CODES.has(code)) return 'timeout';
  if (browserTool && CONNECTION_CODES.has(code)) return 'browser_unavailable';
  if (browserTool && code === 'BROWSER_TARGET_DISAPPEARED') return 'browser_target_stale';
  if (/\bcancelled\b|\bcanceled\b|\baborted by the client\b/.test(message)) return 'cancelled';
  if (/blocked (?:by|local|private)|outside the directories this device allows|private browser destination|blocked local browser scheme/.test(message)) return 'blocked';
  if (browserTool && /(?:browser|the configured) cdp endpoint is unavailable|browser control is unavailable|cdp websocket (?:error|connection timed out)|local cdp endpoint did not become ready/.test(message)) {
    return 'browser_unavailable';
  }
  if (browserTool) {
    if (message.startsWith('browser control is disabled for remote runtime;')) return 'blocked';
    // Match only fixed CDP failure signatures; never emit the error text, tab ID,
    // destination URL or selector as a telemetry category.
    if (/browser child guard failed|browser request guard failed|browser safety guard failed/.test(message)) {
      return 'browser_guard_failed';
    }
    if (/browser cdp target disappeared|target (?:was )?closed|no target with given id|target with given id not found|inspected target navigated or closed/.test(message)) {
      return 'browser_target_stale';
    }
    if (/cdp websocket (?:closed|is not open)|session with given id not found|cdp session (?:closed|disconnected)/.test(message)) {
      return 'browser_session_lost';
    }
    if (/browser navigation failed|cannot navigate (?:back|forward)|net::err_[a-z_]+/.test(message)) {
      return 'browser_navigation_failed';
    }
  }
  // Expected, local session expiry and nonmatching edit requests should not be
  // indistinguishable from runtime crashes. Use only fixed signatures scoped to
  // the affected tool; never emit process IDs, file content or error messages.
  if (error instanceof ToolError) {
    if(['edit_block','apply_patch'].includes(toolName)&&message==='file changed since the edit was prepared; read it again')return 'busy';
    if (toolName === 'apply_patch') {
      if (error.message === MISSING_HUNK_GUIDANCE) return 'invalid_input';
      if (message === 'patch context was not found') return 'not_found';
      if (/^(?:invalid patch hunk counts; regenerate the unified diff|patch target path is required|new-file patch target already exists|unsafe relative path in paired git diff headers; pass an explicit path|patch does not contain any @@ hunks|patch must be a unified diff|patch deletion is unsupported; use delete_path explicitly|patch rename or unsupported git headers; use an explicit file operation|a single explicit path cannot be used for multiple patched files|duplicate patch target; combine its hunks into one file section)$/.test(message)) return 'invalid_input';
    }
    if (['read_process_output','wait_for_process_output','force_terminate','interact_with_process']
      .includes(toolName) && /^no remcp session with pid [0-9]+(?:; use list_sessions to refresh handles\.)?$/.test(message)) return 'not_found';
    if (['get_more_search_results','stop_search'].includes(toolName) && message === 'no search session; use list_searches to refresh handles.') return 'not_found';
    if (toolName === 'edit_block') {
      if(message==='overlapping fuzzy matches; add more surrounding context')return 'invalid_input';
      if (/^old_string was not found in the file(?:, even after whitespace normalization)?$/.test(message)) return 'not_found';
      if (/^expected [0-9]+ occurrence\(s\) of old_string but found [0-9]+\. add more surrounding context\.$/.test(message) ||
          /^old_string matched [0-9]+ block\(s\) after whitespace normalization, expected [0-9]+\. add more surrounding context\.$/.test(message)) {
        return 'invalid_input';
      }
    }
  }
  if (/permission denied|access is denied|not authorized|not authorised|accessibility permission/.test(message)) return 'permission';
  if (/\b(?:file|path|source) not found\b|\bis not a directory\b/.test(message)) return 'not_found';
  if (/timed out|timeout after|time limit exceeded/.test(message)) return 'timeout';
  if (/element not found|no element matches|no matching ui window|target not found|not found in the current/.test(message)) return 'not_found';
  if (/requires .*|must be (?:a |an |positive |between )|invalid (?:argument|selector|field|parameter)/.test(message)) return 'invalid_input';
  return error instanceof ToolError ? 'tool_error' : 'runtime_error';
}

// Aggregate errors stay associated with the in-process result, not its MCP
// payload. Classify exceptions before losing their code; never send raw text.
const resultErrorKinds = new WeakMap();
export function annotateResultFailures(result, errors, toolName) {
  const kinds = new Set(errors.map(error => classifyRuntimeToolError(error, toolName)));
  if (result?.isError === true && kinds.size === 1) resultErrorKinds.set(result, kinds.values().next().value);
  return result;
}
export function resultFailureKind(result) {
  return resultErrorKinds.get(result) || 'tool_error';
}
