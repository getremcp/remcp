import test from 'node:test';
import assert from 'node:assert/strict';
import {readPdfText} from '../src/documents.mjs';
function pdf(content){
 return Buffer.from('%PDF-1.4\n1 0 obj << /Length '+Buffer.byteLength(content,'latin1')+' >> stream\n'+content+'\nendstream\nendobj\n%%EOF','latin1');
}
test('PDF string escapes are decoded once and line continuation is removed',()=>{
 const content=String.raw`BT (Visible \\101 \\n \101 \q) Tj ET`;
 assert.equal(readPdfText(pdf(content)),String.raw`Visible \101 \n A q`);
 assert.equal(readPdfText(pdf('BT (continued\\\r\nline) Tj ET')),'continuedline');
});
test('PDF ignores text outside text objects and comments ending in CR',()=>{
 assert.equal(readPdfText(pdf('(not visible) Tj BT % hidden (not visible) Tj\r(Visible text) Tj ET')),'Visible text');
});
test('PDF text arrays ignore commented operands and require a complete operand',()=>{
 assert.equal(readPdfText(pdf('BT [(Visible) % (hidden)\r ( text)] TJ ET')),'Visible text');
 assert.throws(()=>readPdfText(pdf('BT <56697369626c652074657874 Tj ET')),/no extractable text/);
});
test('PDF unrelated operators cannot replay a stale text operand',()=>{
 assert.equal(readPdfText(pdf('BT (stale text) XX Tj (Visible text) Tj ET')),'Visible text');
});
test('PDF text object can span sequential content streams',()=>{
 const stream=(id,content)=>id+' 0 obj << /Length '+Buffer.byteLength(content,'latin1')+' >> stream\n'+content+'\nendstream\nendobj\n';
 const raw=Buffer.from('%PDF-1.4\n'+stream(1,'BT (First part) Tj')+stream(2,'( second part) Tj ET')+'%%EOF','latin1');
 assert.equal(readPdfText(raw),'First part second part');
});
