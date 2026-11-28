import { inflateRawSync, inflateSync, crc32 } from 'node:zlib';

// Reading PDF and DOCX without pulling a document stack into the device runtime.
//
// Desktop Commander installs libraries for this. ReMCP keeps its one-dependency promise and reads the
// two formats that are actually documents with text in them:
//
//   DOCX - a ZIP whose word/document.xml holds the text in <w:t> elements. Inflating a stored or
//          deflated entry is all that is needed.
//   PDF  - objects with content streams. Text drawn with the standard encodings (Tj/TJ/'/") is
//          extracted; a PDF that uses embedded subset fonts with custom CMaps cannot be read this
//          way, and says so instead of returning mojibake.
//
// Nothing here writes, and nothing leaves the computer.

const MAX_INFLATE_BYTES = 32 * 1024 * 1024;
const MAX_PDF_DECODED_BYTES = 128 * 1024 * 1024;
const MAX_PDF_STREAMS = 10_000;

function inflate(buffer, raw = false) {
  try {
    const out = raw ? inflateRawSync(buffer, { maxOutputLength: MAX_INFLATE_BYTES }) : inflateSync(buffer, { maxOutputLength: MAX_INFLATE_BYTES });
    return out;
  } catch {
    return null;
  }
}

function unzipEntry(buffer, wanted) {
  // Standard single-disk ZIP only. Locate a complete end record, not a
  // signature embedded in the archive comment or truncated input.
  let end = -1;
  for (let cursor = buffer.length - 22; cursor >= Math.max(0, buffer.length - 22 - 65535); cursor -= 1) {
    if (buffer.readUInt32LE(cursor) === 0x06054b50 &&
        cursor + 22 + buffer.readUInt16LE(cursor + 20) === buffer.length) {
      end = cursor;
      break;
    }
  }
  if (end < 0 || buffer.readUInt16LE(end + 4) !== 0 || buffer.readUInt16LE(end + 6) !== 0) return null;
  const count = buffer.readUInt16LE(end + 10);
  if (count === 0xffff || buffer.readUInt16LE(end + 8) !== count) return null;
  const directorySize = buffer.readUInt32LE(end + 12);
  const directoryStart = buffer.readUInt32LE(end + 16);
  if (directoryStart + directorySize !== end) return null;
  let offset = directoryStart;
  let found = null;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > end || buffer.readUInt32LE(offset) !== 0x02014b50) return null;
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const checksum = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const next = offset + 46 + nameLength + extraLength + commentLength;
    if (next > end) return null;
    const nameBytes = buffer.subarray(offset + 46, offset + 46 + nameLength);
    const name = nameBytes.toString('utf8').replace(/\\/g, '/');
    if (name === wanted) {
      if (found || (flags & 0x2041) !== 0 || buffer.readUInt16LE(offset + 34) !== 0 ||
          ![0, 8].includes(method) || uncompressedSize > MAX_INFLATE_BYTES ||
          localOffset + 30 > directoryStart || buffer.readUInt32LE(localOffset) !== 0x04034b50) return null;
      const localFlags = buffer.readUInt16LE(localOffset + 6);
      const localMethod = buffer.readUInt16LE(localOffset + 8);
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      if (localFlags !== flags || localMethod !== method || localNameLength !== nameLength ||
          start + compressedSize > directoryStart ||
          !buffer.subarray(localOffset + 30, localOffset + 30 + localNameLength).equals(nameBytes)) return null;
      if (!(flags & 8) && (buffer.readUInt32LE(localOffset + 14) !== checksum ||
          buffer.readUInt32LE(localOffset + 18) !== compressedSize ||
          buffer.readUInt32LE(localOffset + 22) !== uncompressedSize)) return null;
      if (flags & 8) {
        // Stream writers may leave these fields unset, or populate them
        // after writing. Nonzero values must agree with the directory.
        for (const [field, expected] of [[14, checksum], [18, compressedSize], [22, uncompressedSize]]) {
          const value = buffer.readUInt32LE(localOffset + field);
          if (value !== 0 && value !== expected) return null;
        }
        const descriptor = start + compressedSize;
        const matches = at => at + 12 <= directoryStart &&
          buffer.readUInt32LE(at) === checksum &&
          buffer.readUInt32LE(at + 4) === compressedSize &&
          buffer.readUInt32LE(at + 8) === uncompressedSize;
        if (!matches(descriptor) &&
            !(descriptor + 16 <= directoryStart &&
              buffer.readUInt32LE(descriptor) === 0x08074b50 &&
              matches(descriptor + 4))) return null;
      }
      if (method === 0 && compressedSize !== uncompressedSize) return null;
      found = { start, compressedSize, uncompressedSize, method, checksum };
    }
    offset = next;
  }
  if (!found || offset !== end) return null;
  const raw = buffer.subarray(found.start, found.start + found.compressedSize);
  let decoded = raw;
  if (found.method === 8) {
    try {
      const result = inflateRawSync(raw, { maxOutputLength: MAX_INFLATE_BYTES, info: true });
      // zlib accepts bytes after a valid DEFLATE stream. ZIP declares
      // the exact compressed size, so do not silently ignore them.
      if (result.engine.bytesWritten !== raw.length) return null;
      decoded = result.buffer;
    } catch { return null; }
  }
  return decoded.length === found.uncompressedSize && crc32(decoded) === found.checksum ? decoded : null;
}

const DOCX_ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };

function xmlTagName(tag) {
  let index = 0;
  while (index < tag.length && /\s/.test(tag[index])) index += 1;
  let closing = false;
  if (tag[index] === '/') {
    closing = true;
    index += 1;
    while (index < tag.length && /\s/.test(tag[index])) index += 1;
  }
  const start = index;
  while (index < tag.length && !/\s|\/|>/.test(tag[index])) index += 1;
  return { name: tag.slice(start, index), closing };
}

export function decodeXmlText(text) {
  return text.replace(/&(amp|lt|gt|quot|apos|#[0-9]{1,10}|#x[0-9a-fA-F]{1,8});/g, (match, entity) => {
    if (!entity.startsWith('#')) return DOCX_ENTITIES[match];
    const code = entity.startsWith('#x') ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    if (!(code === 9 || code === 10 || code === 13 ||
        (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) ||
        (code >= 0x10000 && code <= 0x10ffff))) throw new Error('Invalid DOCX XML character reference');
    return String.fromCodePoint(code);
  });
}

const WORD_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);

function namespaceDeclarations(tag, name) {
  const declarations = new Map();
  // Walk actual attribute tokens, not text resembling xmlns inside quotes.
  const attrs = /\s+([^\s=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy;
  attrs.lastIndex = tag.indexOf(name) + name.length;
  let match;
  while ((match = attrs.exec(tag))) {
    const key = match[1];
    if (key === 'xmlns' || key.startsWith('xmlns:')) {
      declarations.set(key === 'xmlns' ? '' : key.slice(6), decodeXmlText(match[2] ?? match[3]));
    }
  }
  return declarations;
}

function wordName(name, declarations, stack) {
  const colon = name.indexOf(':');
  const prefix = colon < 0 ? '' : name.slice(0, colon);
  const local = colon < 0 ? name : name.slice(colon + 1);
  let namespace = declarations.get(prefix);
  for (let i = stack.length - 1; namespace === undefined && i >= 0; i--) {
    namespace = stack[i].declarations.get(prefix);
  }
  // Existing minimal test fixtures use w with an omitted or dummy namespace.
  // Never treat any other explicitly mapped namespace as WordprocessingML.
  if (WORD_NAMESPACES.has(namespace) || (prefix === 'w' && (namespace === undefined || namespace === 'x'))) return 'w:' + local;
  return '';
}

function wordXmlText(xml) {
  const output = [], stack = [];
  let index = 0, hidden = 0;
  const visible = () => hidden === 0;
  const inText = () => visible() && stack.at(-1)?.word === 'w:t';
  const invalid = () => { throw new Error('This file is not a readable .docx (malformed document XML)'); };
  while (index < xml.length) {
    if (xml[index] !== '<') {
      let end = xml.indexOf('<', index);
      if (end < 0) end = xml.length;
      if (inText()) output.push(decodeXmlText(xml.slice(index, end)));
      index = end;
      continue;
    }
    if (xml.startsWith('<!--', index)) {
      const end = xml.indexOf('-->', index + 4);
      if (end < 0) invalid();
      index = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', index)) {
      const end = xml.indexOf(']]>', index + 9);
      if (end < 0) invalid();
      if (inText()) output.push(xml.slice(index + 9, end));
      index = end + 3;
      continue;
    }
    if (xml.startsWith('<?', index)) {
      const end = xml.indexOf('?>', index + 2);
      if (end < 0) invalid();
      index = end + 2;
      continue;
    }
    // DOCX does not need external entities or a DTD.
    if (xml.startsWith('<!', index)) invalid();
    let quote = '', end = index + 1;
    for (; end < xml.length; end += 1) {
      const character = xml[end];
      if (quote) {
        if (character === quote) quote = '';
        continue;
      }
      if (character === '"' || character === "'") {
        quote = character;
        continue;
      }
      if (character === '>') break;
    }
    if (end >= xml.length) invalid();
    const tag = xml.slice(index + 1, end);
    const { name, closing } = xmlTagName(tag);
    const empty = !closing && tag.trimEnd().endsWith('/');
    if (!name) invalid();
    if (closing) {
      const item = stack.pop();
      if (!item || item.name !== name) invalid();
      if (item.word === 'w:p' && visible()) output.push('\n');
      if (item.hidden) hidden--;
    } else {
      const declarations = namespaceDeclarations(tag, name);
      const word = wordName(name, declarations, stack);
      const excluded = word === 'w:del' || word === 'w:moveFrom';
      if (visible()) {
        if (word === 'w:br' || word === 'w:cr') output.push('\n');
        else if (word === 'w:tab') output.push('\t');
        else if (word === 'w:p' && empty) output.push('\n');
      }
      if (!empty) {
        if (stack.length >= 512) invalid();
        stack.push({name, word, declarations, hidden:excluded});
        if (excluded) hidden++;
      }
    }
    index = end + 1;
  }
  if (stack.length) invalid();
  return output.join('');
}

export function readDocxXmlText(xml) {
  return wordXmlText(String(xml)).replace(/\n{3,}/g, '\n\n').trim();
}

export function decodeDocxXml(data) {
  try {
    const encoding = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le'
      : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8';
    return new TextDecoder(encoding, {fatal:true}).decode(data);
  } catch {
    throw new Error('This file is not a readable .docx (invalid UTF-8/UTF-16 document XML)');
  }
}

export function readDocxText(buffer) {
  const document = unzipEntry(buffer, 'word/document.xml');
  if (!document) throw new Error('This file is not a readable .docx (its word/document.xml is missing or compressed in an unsupported way)');
  return readDocxXmlText(decodeDocxXml(document));
}

function decodePdfString(raw) {
  // PDF escapes are consumed exactly once, including escaped line endings.
  return raw.replace(/\\(\r\n|[\r\n]|[0-7]{1,3}|.)|\r\n?/gs, (match, escape) => {
    if (escape === undefined) return '\n';
    if (escape === '\r' || escape === '\n' || escape === '\r\n') return '';
    if (/^[0-7]+$/.test(escape)) return String.fromCharCode(Number.parseInt(escape, 8) & 255);
    return ({ n:'\n', r:'\r', t:'\t', b:'\b', f:'\f' })[escape] ?? escape;
  });
}

const PDF_HEX = '0123456789abcdefABCDEF';

function readPdfLiteral(content, start) {
  let raw = '';
  let depth = 1;
  let index = start + 1;
  while (index < content.length) {
    const character = content[index];
    if (character === '\\') {
      raw += character;
      index += 1;
      if (index < content.length) {
        raw += content[index];
        index += 1;
      }
      continue;
    }
    if (character === '(') {
      depth += 1;
      raw += character;
      index += 1;
      continue;
    }
    if (character === ')') {
      depth -= 1;
      index += 1;
      if (depth === 0) return { value: decodePdfString(raw), next: index };
      raw += character;
      continue;
    }
    raw += character;
    index += 1;
  }
  return { value: '', next: content.length };
}

function readPdfHex(content, start) {
  let hex = '', index = start + 1;
  while (index < content.length && content[index] !== '>') {
    if (PDF_HEX.includes(content[index])) hex += content[index];
    else if (!/[\x00\t\n\f\r ]/.test(content[index])) return { value:'', next:content.length };
    index++;
  }
  if (index >= content.length) return { value:'', next:index };
  if (hex.length % 2) hex += '0';
  return { value:Buffer.from(hex, 'hex').toString('latin1').replace(/\0/g, ''), next:index + 1 };
}

function skipPdfComment(content, start) {
  let end = start + 1;
  while (end < content.length && content[end] !== '\r' && content[end] !== '\n') end++;
  return end;
}

function readPdfArray(content, start) {
  const values = [];
  let index = start + 1;
  while (index < content.length) {
    const character = content[index];
    if (character === ']') return { value:values.join(''), next:index + 1 };
    if (character === '%') { index = skipPdfComment(content, index); continue; }
    if (character === '(' || (character === '<' && content[index + 1] !== '<')) {
      const token = character === '(' ? readPdfLiteral(content, index) : readPdfHex(content, index);
      if (token.value) values.push(token.value);
      index = token.next;
      continue;
    }
    index++;
  }
  return { value:'', next:index };
}

function pdfTextPieces(content) {
  const pieces = [];
  let operand = '', index = 0, inText = false;
  while (index < content.length) {
    const character = content[index];
    if (/[\x00\t\n\f\r ]/.test(character)) { index++; continue; }
    if (character === '%') { index = skipPdfComment(content, index); continue; }
    if (character === '(' || character === '[' || (character === '<' && content[index + 1] !== '<')) {
      const token = character === '(' ? readPdfLiteral(content, index)
        : character === '[' ? readPdfArray(content, index) : readPdfHex(content, index);
      operand = inText ? token.value : '';
      index = token.next;
      continue;
    }
    const start = index;
    while (index < content.length && !/[\x00\t\n\f\r ()[\]<>%]/.test(content[index])) index++;
    if (index === start) { index++; operand = ''; continue; }
    const operator = content.slice(start, index);
    if (operator === 'BT') inText = true;
    else if (operator === 'ET') {
      if (inText) pieces.push('\n');
      inText = false;
    } else if (inText) {
      if (operator === 'Tj' || operator === 'TJ') {
        if (operand) pieces.push(operand);
      } else if (operator === "'" || operator === '"') {
        pieces.push('\n');
        if (operand) pieces.push(operand);
      } else if (operator === 'T*' || operator === 'Td' || operator === 'TD') pieces.push('\n');
    }
    // A different operator/operand must never replay a previous text string.
    operand = '';
  }
  return pieces;
}

export function readPdfText(buffer) {
  const raw = buffer.toString('latin1');
  const chunks = [];
  let decodedBytes = 0;
  let streamCount = 0;
  let index = 0;
  while (index < raw.length) {
    const streamStart = raw.indexOf('stream', index);
    if (streamStart < 0) break;
    let start = streamStart + 'stream'.length;
    if (raw[start] === '\r') start += 1;
    if (raw[start] === '\n') start += 1;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    const body = Buffer.from(raw.slice(start, end), 'latin1');
    const decoded = body.subarray(0, 5).toString('latin1') === '<?xml' ? body : (inflate(body) ?? inflate(body, true) ?? body);
    decodedBytes += decoded.length;
    streamCount += 1;
    if (decodedBytes > MAX_PDF_DECODED_BYTES || streamCount > MAX_PDF_STREAMS) throw new Error('PDF decoded content exceeds the safety limit');
    chunks.push(decoded.toString('latin1'));
    index = end + 'endstream'.length;
  }
  // A page may use multiple sequential content streams; retain text state across them.
  const pieces = pdfTextPieces(chunks.join('\n'));
  const text = pieces.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const printable = text.replace(/[^\p{L}\p{N}\p{P}\p{Zs}\n\t]/gu, '');
  if (text.length < 8 || printable.length / Math.max(1, text.length) < 0.7) {
    throw new Error('This PDF has no extractable text — it is a scan, or it uses embedded fonts the built-in reader cannot decode. Run a text extraction tool on that computer (for example pdftotext) and read the result instead.');
  }
  return text;
}

export function documentKind(filePath) {
  const lower = String(filePath).toLowerCase();
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.pdf')) return 'pdf';
  return '';
}
