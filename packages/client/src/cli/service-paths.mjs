// Shared service launcher/path escaping across the three supported platforms.
import fs from 'node:fs';
import path from 'node:path';
import { stableMacCliPath } from './mac-release-anchor.mjs';

export function resolvedCliScript(cliPath) {
  if (process.platform === 'darwin' || (process.env.NODE_ENV==='test' && process.env.REMCP_TEST_PLATFORM==='darwin')) return stableMacCliPath(cliPath);
  return fs.existsSync(cliPath) ? fs.realpathSync(cliPath) : path.resolve(cliPath);
}

export function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

export function xmlEscape(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

export function quoteSystemd(value) {
  // The ':' prefix disables environment expansion without changing the executable path.
  const literal = String(value).includes('$') ? ':' : '';
  return literal + `"${String(value).replaceAll('%', '%%').replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

// Keep precisely one managed entry first, preserving other PATH components
// (including empty components and whitespace). This is POSIX shell syntax.
export const cliPathBlockStart = '# >>> ReMCP CLI PATH >>>';
export const cliPathBlockEnd = '# <<< ReMCP CLI PATH <<<';
export const legacyCliPathBlock = [cliPathBlockStart,
  'case ":$PATH:" in',
  '  *":$HOME/.local/bin:"*) ;;',
  '  *) export PATH="$HOME/.local/bin:$PATH" ;;',
  'esac', cliPathBlockEnd].join('\n');
export const managedCliPathBlock = [cliPathBlockStart,
  '_remcp_cli_path="$HOME/.local/bin"',
  'if [ "${PATH+x}" = x ]; then',
  '  _remcp_cli_rest="$PATH:"',
  '  while [ -n "$_remcp_cli_rest" ]; do',
  '    _remcp_cli_entry=${_remcp_cli_rest%%:*}',
  '    _remcp_cli_rest=${_remcp_cli_rest#*:}',
  '    if [ "$_remcp_cli_entry" != "$HOME/.local/bin" ]; then',
  '      _remcp_cli_path="$_remcp_cli_path:$_remcp_cli_entry"',
  '    fi',
  '  done',
  'fi',
  'export PATH="$_remcp_cli_path"',
  'unset _remcp_cli_path _remcp_cli_rest _remcp_cli_entry',
  cliPathBlockEnd].join('\n');
