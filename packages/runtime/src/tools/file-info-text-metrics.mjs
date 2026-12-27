import {looksBinary} from '../util.mjs';

// Metadata needs totals, not a decoded copy of every line. Scan the same
// verified buffer used by the caller; never reopen a path for text metrics.
export function fileInfoTextMetrics(bytes) {
  let offset = 0, width = 1, bigEndian = false;
  const result = {};
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    result.encoding = 'utf16le'; offset = 2; width = 2;
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    result.encoding = 'utf16be'; offset = 2; width = 2; bigEndian = true;
  } else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    result.encoding = 'utf8bom'; offset = 3;
  } else if (looksBinary(bytes)) {
    return result;
  }

  let end = bytes.length;
  if (width === 2 && (end - offset) % 2 !== 0) {
    // Metadata is still valid. Report the incomplete unit explicitly; only
    // complete code units contribute to text statistics (both byte orders).
    end--;
    result.textMetricsWarning = 'incomplete_utf16_code_unit';
  }
  let lines = 0, crlf = 0, loneLf = 0, last = -1;
  for (; offset < end; offset += width) {
    const unit = width === 1 ? bytes[offset] : bigEndian
      ? (bytes[offset] << 8) | bytes[offset + 1]
      : bytes[offset] | (bytes[offset + 1] << 8);
    if (unit === 13) lines++;
    else if (unit === 10) {
      if (last === 13) crlf++;
      else { loneLf++; lines++; }
    }
    last = unit;
  }
  if (last !== -1 && last !== 10 && last !== 13) lines++;
  result.lineCount = lines;
  result.lastLine = Math.max(0, lines - 1);
  result.eol = crlf > loneLf ? 'CRLF' : 'LF';
  return result;
}
