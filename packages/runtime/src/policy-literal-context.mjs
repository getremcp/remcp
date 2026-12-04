// A deliberately bounded recognizer of literal, read-only shell operations.
// It is not a shell parser or a security boundary. Unsupported syntax must fall
// back to the existing guardrail; never infer that an unknown operation is safe.
// This view is used only when the caller knows the actual shell grammar.

const READ_ONLY = Object.freeze({
  posix: new Set(['grep', 'cat', 'head', 'tail', 'cmp', 'diff', 'wc', 'nl', 'pwd', 'echo', 'cut', 'ls']),
  cmd: new Set(['findstr', 'find', 'type', 'fc', 'echo']),
  powershell: new Set(['select-string', 'get-content', 'get-filehash', 'compare-object', 'write-output', 'write-host']),
});
const POSIX_SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh']);
const MAX_LENGTH = 16_384;
const MAX_DEPTH = 4;
const MAX_WORDS = 256;

function dialectFor(shell) {
  const name = String(shell || '').split(/[\\/]/).at(-1).replace(/\.exe$/i, '').toLowerCase();
  if (POSIX_SHELLS.has(name)) return 'posix';
  if (name === 'cmd') return 'cmd';
  if (name === 'powershell' || name === 'pwsh') return 'powershell';
  return null;
}

function literalCommands(source, dialect) {
  // Do not attempt to interpret expansions, escaping, alternate quote forms,
  // redirections, here-docs, executable expressions or dynamic command names.
  if (!source || source.length > MAX_LENGTH || /[\u0000-\u0008\u000b-\u001f\u007f\u2018-\u201f]/u.test(source)) return null;
  if (dialect === 'cmd' && /[%!^\n]|\\(?=")/.test(source)) return null;
  if (dialect === 'powershell' && /%/.test(source)) return null;

  const commands = [];
  let words = [];
  let word = '';
  let quote = '';
  let quoted = false;
  let active = false;
  let count = 0;
  let afterPipe = false;
  function flushWord() {
    if (!active) return true;
    if (++count > MAX_WORDS) return false;
    words.push({ text: word, quoted });
    afterPipe = false;
    word = '';
    quoted = false;
    active = false;
    return true;
  }
  function flushCommand() {
    if (!flushWord() || !words.length) return false;
    commands.push(words);
    words = [];
    return true;
  }

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) {
        quote = '';
      } else {
        // Single-quoted strings are literal in POSIX and PowerShell.
        // Double-quoted strings may contain active interpolation or escapes.
        if (quote === '"' &&
            ((dialect === 'posix' && /[\\$\x60!]/.test(ch)) ||
             (dialect === 'powershell' && /[$\x60]/.test(ch)))) return null;
        word += ch;
      }
      continue;
    }
    if (ch === '"' || (ch === "'" && dialect !== 'cmd')) {
      // Only whole-token literals: concatenated/escaped quote grammars are
      // deliberately delegated to the legacy classifier.
      if (active) return null;
      active = true;
      quoted = true;
      quote = ch;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      if (!flushWord()) return null;
      continue;
    }
    if (ch === '\n' || ch === ';' || ch === '|' || ch === '&') {
      // CMD reparses pipeline text and PowerShell has version-specific
      // chaining operators. Do not infer safety for those forms here.
      if (dialect === 'posix' && ch === '\n' && afterPipe && !active && !words.length) continue;
      if (dialect !== 'posix' || !flushCommand()) return null;
      if (ch === '&') {
        if (source[++i] !== '&') return null;
      } else if (ch === '|' && source[i + 1] === '|') {
        i++;
      } else if (ch === '|') {
        afterPipe = true;
      }
      continue;
    }
    // A bare '*' is recognised only provisionally; the command-specific
    // check below permits a simple extension glob on grep operands only.
    const staticWordChar = /^[A-Za-z0-9_./:=,+-]$/.test(ch) || (dialect === 'posix' && ch === '*') ||
      (dialect !== 'posix' && ch === '\\');
    if (quoted || !staticWordChar) return null;
    active = true;
    word += ch;
  }
  if (quote || !flushCommand()) return null;
  return commands;
}

function verifiedView(source, dialect, depth) {
  if (depth > MAX_DEPTH) return null;
  const groups = literalCommands(source, dialect);
  if (!groups) return null;
  const view = [];
  for (const group of groups) {
    // Recognise only the literal POSIX command wrapper around grep. Do not
    // accept arbitrary paths, command flags, or executable expressions.
    const tokens = dialect === 'posix' && !group[0].quoted && group[0].text === 'command' &&
      group.length > 1 && !group[1].quoted && ['grep','/usr/bin/grep','/bin/grep'].includes(group[1].text)
      ? group.slice(1) : group;
    const command = tokens[0];
    if (command.quoted) return null;
    const name = dialect === 'posix' ? (['/usr/bin/grep','/bin/grep'].includes(command.text) ? 'grep' : command.text) : command.text.toLowerCase();
    const globs = tokens.map((token, index) => ({...token,index})).filter(token => !token.quoted && token.text.includes('*'));
    if (globs.length && !(dialect === 'posix' && name === 'grep' &&
      globs.every(token => token.index >= 2 && /^(?:\.\/)?\*\.[A-Za-z0-9_-]+$/.test(token.text)))) return null;
    if (READ_ONLY[dialect].has(name)) {
      // All remaining words are static data; the recognised operations do not
      // interpret those arguments as shell programs or accept output redirects.
      view.push(name);
      continue;
    }
    // The Bash printf builtin has variable-assignment and arithmetic-capable
    // formats. Recognise only literal printing and plain string substitution.
    if (dialect === 'posix' && name === 'printf' && tokens.length >= 2 &&
        !tokens[1].text.startsWith('-') && /^(?:[^%]|%%|%s)*$/su.test(tokens[1].text)) {
      view.push(name);
      continue;
    }
    // sed is a programming language, not inherently read-only. Only admit
    // the precise numeric-address print form, without extra options.
    if (dialect === 'posix' && name === 'sed' &&
        tokens.length >= 3 && !tokens[1].quoted && tokens[1].text === '-n' &&
        /^[0-9]+(?:,[0-9]+)?p$/.test(tokens[2].text) &&
        tokens.slice(3).every(token => !token.text.startsWith('-'))) {
      view.push(name);
      continue;
    }
    // Shell syntax inspection is distinct from execution of script contents.
    if (dialect === 'posix' && POSIX_SHELLS.has(name) &&
        tokens.length === 3 && !tokens[1].quoted && tokens[1].text === '-n' &&
        !tokens[2].text.startsWith('-')) {
      view.push(name);
      continue;
    }
    if (dialect === 'posix' && POSIX_SHELLS.has(name) &&
        tokens.length === 3 && !tokens[1].quoted && tokens[1].text === '-c' &&
        tokens[2].quoted) {
      const nested = verifiedView(tokens[2].text, 'posix', depth + 1);
      if (nested === null) return null;
      view.push(name, nested);
      continue;
    }
    return null;
  }
  return view.join('; ');
}

export function literalReadOnlyPolicyView(command, shell) {
  const dialect = dialectFor(shell);
  if (!dialect) return null;
  return verifiedView(String(command), dialect, 0);
}
