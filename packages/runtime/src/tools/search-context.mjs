import { displayPath } from '../util.mjs';

export function formatContentResult(file, lineNumber, line, contextLines) {
  const rows = [`${displayPath(file)}:${lineNumber}: ${line}`];
  for (const entry of contextLines) rows.push(`${displayPath(file)}-${entry.number}- ${entry.text}`);
  return rows.join('\n');
}

// Ripgrep emits a union of match/context rows. Group that stream into the
// same per-match entries as the fallback scanner, with bounded lookbehind
// and pending matches. Adjacent matches also serve as one another's context.
export function createRipgrepContextCollector(resolveFile, contextLines, maxResults, append, collected, stopped) {
  let file = null, previousNumber = 0, recent = [], pending = [];
  function flush(through) {
    while (pending.length && !stopped() && pending[0].number + contextLines <= through) {
      const match = pending.shift();
      append(formatContentResult(resolveFile(file), match.number, match.text, match.context));
    }
  }
  return {
    push(nextFile, number, matched, line) {
      if (nextFile !== file) {
        flush(Infinity);
        if (stopped()) return;
        file = nextFile;
        previousNumber = 0;
        recent = [];
      }
      if (!Number.isSafeInteger(number) || number <= previousNumber) throw new Error('Invalid ripgrep context line number');
      previousNumber = number;
      const row = { number, text: line };
      recent = recent.filter(entry => number - entry.number <= contextLines);
      for (const match of pending) {
        if (number - match.number <= contextLines) match.context.push(row);
      }
      if (matched && collected() + pending.length < maxResults) {
        pending.push({ ...row, context: [...recent] });
      }
      recent.push(row);
      flush(number);
    },
    finish() { flush(Infinity); },
  };
}
