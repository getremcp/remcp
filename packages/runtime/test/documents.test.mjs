import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync, crc32 } from 'node:zlib';
import { documentKind, readDocxText, readPdfText } from '../src/documents.mjs';

// A stored ZIP entry is enough to prove the reader: the central directory is the only part the
// unpacker walks, and DOCX files in the wild mix stored and deflated entries.
function zip(name, contents, { deflate = false } = {}) {
  const nameBuffer = Buffer.from(name, 'utf8');
  const payload = Buffer.isBuffer(contents) ? contents : Buffer.from(contents, 'utf8');
  const body = deflate ? deflateRawSync(payload) : payload;
  const method = deflate ? 8 : 0;
  const crc = crc32(payload);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(payload.length, 22);
  local.writeUInt16LE(nameBuffer.length, 26);
  const localEntry = Buffer.concat([local, nameBuffer, body]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(payload.length, 24);
  central.writeUInt16LE(nameBuffer.length, 28);
  central.writeUInt32LE(0, 42);
  const centralEntry = Buffer.concat([central, nameBuffer]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralEntry.length, 12);
  end.writeUInt32LE(localEntry.length, 16);
  return Buffer.concat([localEntry, centralEntry, end]);
}

const documentXml = `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>
<w:p><w:r><w:t>Quarterly plan</w:t></w:r></w:p>
<w:p><w:r><w:t>Ship the </w:t></w:r><w:r><w:t>&amp; document reader</w:t></w:r><w:br/><w:r><w:t>Then rest.</w:t></w:r></w:p>
</w:body></w:document>`;

test('docx text is extracted, including entities and breaks', () => {
  const docx = zip('word/document.xml', documentXml, { deflate: true });
  const text = readDocxText(docx);
  assert.match(text, /Quarterly plan/);
  assert.match(text, /Ship the & document reader/);
  assert.match(text, /Then rest\./);
  assert.doesNotMatch(text, /<w:/);
});

test('docx markup scanning handles quoted greater-than signs and comments without leaking tags', () => {
  const tricky = '<?xml version="1.0"?><w:document xmlns:w="x"><w:body>\n'
    + '<w:p><w:r data-note="1 > 0"><w:t>Visible &lt;script&gt; text</w:t></w:r></w:p>\n'
    + '<!-- <w:t>hidden</w:t> --><w:p><w:r><w:t>Done</w:t></w:r></w:p>\n'
    + '</w:body></w:document>';
  const text = readDocxText(zip('word/document.xml', tricky));
  assert.match(text, /Visible <script> text/);
  assert.match(text, /Done/);
  assert.doesNotMatch(text, /hidden|data-note|<w:/);
});

test('a zip without a document part is refused with a clear message', () => {
  assert.throws(() => readDocxText(zip('word/other.xml', '<x/>')), /not a readable \.docx/);
});

test('pdf text is extracted from content streams', () => {
  const pdf = Buffer.from(`%PDF-1.4
1 0 obj << /Type /Catalog >> endobj
2 0 obj << /Length 74 >> stream
BT /F1 12 Tf 72 720 Td (Hello from ReMCP PDF) Tj 0 -18 Td (Second line) Tj ET
endstream endobj
trailer << /Root 1 0 R >>
%%EOF`, 'utf8');
  const text = readPdfText(pdf);
  assert.match(text, /Hello from ReMCP PDF/);
  assert.match(text, /Second line/);
});

test('pdf text parsing handles long escaped and unterminated literal strings without backtracking', () => {
  const hostile = 'BT (' + '\\Z'.repeat(50_000) + ' Tj ET';
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Length ' + hostile.length + ' >> stream\n'
    + hostile + '\nendstream endobj\ntrailer <<>>\n%%EOF', 'latin1');
  assert.throws(() => readPdfText(pdf), /no extractable text/);
});

test('a pdf with no extractable text says so instead of returning noise', () => {
  const scanned = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF', 'utf8');
  assert.throws(() => readPdfText(scanned), /no extractable text/);
});

test('only the two document extensions take the document path', () => {
  assert.equal(documentKind('/tmp/a.docx'), 'docx');
  assert.equal(documentKind('/tmp/A.PDF'), 'pdf');
  assert.equal(documentKind('/tmp/a.txt'), '');
  assert.equal(documentKind('/tmp/a.pdfx'), '');
});

test('read_file document parsing allows the event loop to deliver cancellation',async()=>{
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {readFileTool}=await import('../src/tools/files-read-traversal.mjs');
 const root=await mkdtemp(join(tmpdir(),'remcp-doc-cancel-'));
 const file=join(root,'document.pdf');
 // Real parser work, no production data.
 const stream='BT ('+'A'.repeat(2_000_000)+') Tj ET';
 await writeFile(file,Buffer.from('%PDF-1.4\nstream\n'+stream+'\nendstream\n%%EOF'));
 const controller=new AbortController();
 try{
  const result=readFileTool({path:file},{signal:controller.signal});
  const timer=setTimeout(()=>controller.abort(),5);
  try{await assert.rejects(result,/cancel/i);}
  finally{clearTimeout(timer);}
 }finally{await rm(root,{recursive:true,force:true});}
});
test('malformed zip metadata never extracts partial or unrelated content',()=>{
 const original=zip('word/document.xml',documentXml);
 const end=original.length-22;
 const central=original.readUInt32LE(end+16);
 for(const mutate of [
  b=>b.writeUInt32LE(0xffffffff,central+42),
  b=>b.writeUInt32LE(0xffffffff,central+20),
  b=>b.writeUInt32LE(0,0),
  b=>b.writeUInt16LE(1,central+8),
  b=>b.writeUInt16LE(1,end+4),
  b=>b.writeUInt16LE(65535,central+28),
  b=>b.writeUInt32LE(0,central+24),
 ]){
  const bad=Buffer.from(original);mutate(bad);
  assert.throws(()=>readDocxText(bad),/not a readable \.docx/);
 }
 assert.throws(()=>readDocxText(Buffer.from([0x50,0x4b,0x05,0x06])),/not a readable \.docx/);
});

test('worker document extraction has matching output, bounded admission and recovery after cancellation',async()=>{
 const {extractDocumentText}=await import('../src/document-text-task.mjs');
 const valid=zip('word/document.xml',documentXml,{deflate:true});
 assert.equal(await extractDocumentText('docx',valid),readDocxText(valid));
 const pdf=Buffer.from('%PDF-1.4\nstream\nBT (A readable PDF document) Tj ET\nendstream\n%%EOF');
 assert.equal(await extractDocumentText('pdf',pdf),readPdfText(pdf));
 const controller=new AbortController();
 const content=Buffer.from('%PDF-1.4\nstream\nBT ('+'A'.repeat(2_000_000)+') Tj ET\nendstream\n%%EOF');
 const pending=extractDocumentText('pdf',content,{signal:controller.signal});
 // The worker has been constructed before the promise is returned.
 const rejection=assert.rejects(pending,/cancel/i);
 await assert.rejects(extractDocumentText('docx',valid),/busy/);
 const timer=setTimeout(()=>controller.abort(),10);
 try{await rejection;}finally{clearTimeout(timer);}
 assert.equal(await extractDocumentText('docx',valid),readDocxText(valid));
 await assert.rejects(extractDocumentText('docx',Buffer.from([1,2,3])),/not a readable/);
 assert.equal(await extractDocumentText('pdf',pdf),readPdfText(pdf));
});
test('normal zip comments, backslash entry names and streaming data descriptors remain readable',()=>{
 const original=zip('word/document.xml',documentXml);
 const end=original.length-22;
 const comment=Buffer.from([0x50,0x4b,0x05,0x06,0x01]);
 original.writeUInt16LE(comment.length,end+20);
 assert.match(readDocxText(Buffer.concat([original,comment])),/Quarterly plan/);
 assert.match(readDocxText(zip('word'+String.fromCharCode(92)+'document.xml',documentXml)),/Quarterly plan/);
 for(const signature of [false,true]){
  const streamed=zip('word/document.xml',documentXml,{deflate:true});
  const end=streamed.length-22;
  const central=streamed.readUInt32LE(end+16);
  streamed.writeUInt16LE(8,6);
  streamed.writeUInt16LE(8,central+8);
  streamed.writeUInt32LE(0,14);
  streamed.writeUInt32LE(0,18);streamed.writeUInt32LE(0,22);
  const descriptor=Buffer.alloc(signature?16:12);
  const offset=signature?4:0;
  if(signature)descriptor.writeUInt32LE(0x08074b50,0);
  streamed.copy(descriptor,offset,central+16,central+28);
  streamed.writeUInt32LE(central+descriptor.length,end+16);
  const archive=Buffer.concat([streamed.subarray(0,central),descriptor,streamed.subarray(central)]);
  assert.match(readDocxText(archive),/Quarterly plan/);
  const populated=Buffer.from(archive);
  descriptor.copy(populated,14,offset,offset+12);
  assert.match(readDocxText(populated),/Quarterly plan/);
  for(const field of [14,18,22]){
   const conflicting=Buffer.from(populated);
   conflicting.writeUInt32LE((conflicting.readUInt32LE(field)^1)>>>0,field);
   assert.throws(()=>readDocxText(conflicting),/not a readable/);
  }
  const wrong=Buffer.from(archive);
  wrong[central+offset]^=1;
  assert.throws(()=>readDocxText(wrong),/not a readable/);
 }
});

test('DOCX rejects corrupted payload and inconsistent ZIP CRC for stored and deflated entries',()=>{
 for(const deflate of [false,true]){
  const original=zip('word/document.xml',documentXml,{deflate});
  const central=original.readUInt32LE(original.length-22+16);
  const mismatch=Buffer.from(original);
  mismatch.writeUInt32LE((mismatch.readUInt32LE(central+16)^1)>>>0,central+16);
  assert.throws(()=>readDocxText(mismatch),/not a readable/);
  const wrong=Buffer.from(mismatch);
  wrong.writeUInt32LE(wrong.readUInt32LE(central+16),14);
  assert.throws(()=>readDocxText(wrong),/not a readable/);
 }
 const stored=zip('word/document.xml',documentXml);
 const start=30+stored.readUInt16LE(26);
 stored[start+documentXml.indexOf('Quarterly')]=0x58;
 assert.throws(()=>readDocxText(stored),/not a readable/);
});

test('DOCX visible text excludes field instructions and deleted revisions',()=>{
  const xml='<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Current </w:t></w:r>'+
    '<w:del><w:r><w:delText>REMOVED</w:delText></w:r><w:r><w:t>OLD</w:t></w:r></w:del>'+
    '<w:r><w:instrText>HIDDEN FIELD</w:instrText><w:t>result</w:t></w:r></w:p></w:body></w:document>';
  assert.equal(readDocxText(zip('word/document.xml',xml)),'Current result');
});
test('DOCX decodes numeric XML entities without decoding literal CDATA or twice decoding text',()=>{
  const xml='<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>&#x1F600; &#233; &amp;lt; <![CDATA[&amp;]]></w:t></w:r></w:p></w:body></w:document>';
  assert.equal(readDocxText(zip('word/document.xml',xml)),'😀 é &lt; &amp;');
});
test('DOCX rejects malformed UTF-8 rather than returning replacement characters',()=>{
  const payload=Buffer.concat([Buffer.from('<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>'),Buffer.from([0xc3,0x28]),Buffer.from('</w:t></w:r></w:p></w:body></w:document>')]);
  assert.throws(()=>readDocxText(zip('word/document.xml',payload)),/not a readable|UTF-8/i);
});
test('DOCX handles UTF-16 BOMs, excludes moved-away text and retains inserted text',()=>{
 const xml='<w:document xmlns:w="x"><w:body><w:p><w:moveFrom><w:r><w:t>OLD</w:t></w:r></w:moveFrom><w:ins><w:r><w:t>Zażółć 😀</w:t></w:r></w:ins></w:p></w:body></w:document>';
 const le=Buffer.from(xml,'utf16le');
 for(const payload of [Buffer.concat([Buffer.from([255,254]),le]),Buffer.concat([Buffer.from([254,255]),Buffer.from(le).swap16()])]){
  assert.equal(readDocxText(zip('word/document.xml',payload)),'Zażółć 😀');
 }
});
test('DOCX refuses incomplete nesting, DTDs and invalid XML code points',()=>{
 for(const xml of ['<w:document><w:p><w:t>unfinished</w:p></w:document>','<!DOCTYPE x [<!ENTITY x "hidden">]><w:document/>','<w:document><w:t>&#xD800;</w:t></w:document>','<w:document><w:t>&#0;</w:t></w:document>']){
  assert.throws(()=>readDocxText(zip('word/document.xml',xml)),/not a readable|Invalid DOCX/);
 }
});
test('both DOCX reader routes share strict XML decoding',async()=>{
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {readDocxDocument}=await import('../src/extended/documents-reading.mjs');
 const root=await mkdtemp(join(tmpdir(),'remcp-docx-encoding-'));
 try{
  const path=join(root,'test.docx');
  const xml='<w:document xmlns:w="x"><w:body><w:p><w:t>Visible &#233;</w:t><w:instrText>HIDDEN</w:instrText></w:p></w:body></w:document>';
  const bytes=zip('word/document.xml',Buffer.concat([Buffer.from([255,254]),Buffer.from(xml,'utf16le')]));
  await writeFile(path,bytes);
  assert.equal(await readDocxDocument(path),readDocxText(bytes));
 }finally{await rm(root,{recursive:true,force:true});}
});
test('DOCX recognizes alternate WordprocessingML prefixes without accepting unrelated text namespaces',()=>{
 const xml='<p:document xmlns:p="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:o="urn:other"><p:body><p:p><p:r><p:t>One</p:t><o:t>HIDDEN</o:t><p:tab/><p:t>Two</p:t></p:r><p:del><p:t>REMOVED</p:t></p:del></p:p></p:body></p:document>';
 assert.equal(readDocxText(zip('word/document.xml',xml)),'One\tTwo');
});
test('DOCX recognizes default and strict WordprocessingML namespaces and scoped shadowing',()=>{
 const xml='<document xmlns="http://purl.oclc.org/ooxml/wordprocessingml/main"><body><p><r><t>Visible</t><x xmlns="urn:other"><t>HIDDEN</t></x><t> text</t></r></p></body></document>';
 assert.equal(readDocxText(zip('word/document.xml',xml)),'Visible text');
});

test('DOCX rejects extra bytes concealed in a declared deflate span',()=>{
 const original=zip('word/document.xml',documentXml,{deflate:true});
 const end=original.length-22;
 const central=original.readUInt32LE(end+16);
 const size=original.readUInt32LE(18);
 const extra=Buffer.from([1,2,3,4]);
 original.writeUInt32LE(size+extra.length,18);
 original.writeUInt32LE(size+extra.length,central+20);
 original.writeUInt32LE(central+extra.length,end+16);
 const archive=Buffer.concat([original.subarray(0,central),extra,original.subarray(central)]);
 assert.throws(()=>readDocxText(archive),/not a readable/);
});

test('DOCX decodes numeric XML references exactly once and preserves literal CDATA', () => {
  const xml = '<w:p><w:t>&#65; &#x1F600; &amp;#65; <![CDATA[&amp; &#65;]]></w:t></w:p>';
  assert.equal(readDocxText(zip('word/document.xml', xml)), 'A 😀 &#65; &amp; &#65;');
});

test('DOCX does not decode references assembled across XML tags and rejects invalid code points', () => {
  const xml = '<w:p><w:t>&amp;</w:t><w:t>lt; &#0; &#xD800; &#1114112; &#xFFFE;</w:t></w:p>';
  assert.throws(()=>readDocxText(zip('word/document.xml', xml)), /Invalid DOCX/);
  const valid = '<w:p><w:t>&amp;</w:t><w:t>lt;</w:t></w:p>';
  assert.equal(readDocxText(zip('word/document.xml', valid)), '&lt;');
  const split = '<w:p><w:t>&am</w:t><w:t>p;</w:t></w:p>';
  assert.equal(readDocxText(zip('word/document.xml', split)), '&amp;');
});

test('PDF literal strings decode escapes once, including continuations and octal bytes', () => {
  const literal = String.raw`(Path C:\\123; \101; \q; \501; line` + '\\\r\n' + 'continued)';
  const stream = 'BT ' + literal + ' Tj ET';
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Length ' + stream.length + ' >> stream\n' + stream + '\nendstream endobj\n%%EOF', 'latin1');
  assert.match(readPdfText(pdf), /Path C:\\123; A; q; A; linecontinued/);
});
