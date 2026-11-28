import test from 'node:test';
import assert from 'node:assert/strict';
import {readWorksheetCells,workbookSheetPath,readSharedStrings} from '../src/extended/documents-reading.mjs';

test('self-closing cells cannot consume the next cell',()=>{
 const xml='<worksheet><sheetData><row><c r="A1"/><c r="B1"><v>42</v></c><c r="C1" t="inlineStr"><is><t>text</t></is></c></row></sheetData></worksheet>';
 assert.deepEqual(readWorksheetCells(xml,[],10),[{ref:'A1',value:''},{ref:'B1',value:42},{ref:'C1',value:'text'}]);
});
test('cached text, errors, dates and booleans preserve their declared cell types',()=>{
 const xml='<row><c r="A1" t="str"><f>TEXT(7,"000")</f><v>007</v></c><c r="B1" t="e"><v>#N/A</v></c><c r="C1" t="d"><v>2026-11-26</v></c><c r="D1" t="b"/><c r="E1" t="b"><v>1</v></c></row>';
 assert.deepEqual(readWorksheetCells(xml,[],10),[{ref:'A1',value:'007',formula:'TEXT(7,"000")'},{ref:'B1',value:'#N/A'},{ref:'C1',value:'2026-11-26'},{ref:'D1',value:''},{ref:'E1',value:true}]);
});
test('sheet and relationship attributes can appear in arbitrary order and use single quotes',()=>{
 const workbook="<workbook><sheets><sheet r:id='rId1' sheetId='1' name='Data'/></sheets></workbook>";
 const rels="<Relationships><Relationship Target='worksheets/sheet1.xml' Type='http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet' Id='rId1'/></Relationships>";
 assert.deepEqual(workbookSheetPath(workbook,rels,'Data'),{name:'Data',relative:'xl/worksheets/sheet1.xml'});
});
test('external or nonworksheet relationship cannot be treated as a worksheet path',()=>{
 const workbook='<workbook><sheets><sheet name="Data" r:id="rId1"/></sheets></workbook>';
 for(const extra of ['TargetMode="External"','Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles"']){
  const rels='<Relationships><Relationship Id="rId1" Target="styles.xml" '+extra+'/></Relationships>';
  assert.throws(()=>workbookSheetPath(workbook,rels,'Data'),/relationship/i);
 }
});
test('shared strings preserve empty indices, numeric entities and exclude phonetic annotations',()=>{
 const xml='<sst><si/><si><r><t>Za&#380;ółć</t></r><rPh><t>PHONETIC</t></rPh></si><si><t><![CDATA[<!--literal--> &amp;]]></t></si></sst>';
 assert.deepEqual(readSharedStrings(xml),['','Zażółć','<!--literal--> &amp;']);
});
test('worksheet ignores cell-like content in comments and CDATA and rejects malformed nesting',()=>{
 const xml='<worksheet><!-- <c r="A1"><v>99</v></c> --><row><c r="B1" t="inlineStr"><is><t><![CDATA[<c r="C1"/>]]></t></is></c><c r="D1"><v>4</v></c></row></worksheet>';
 assert.deepEqual(readWorksheetCells(xml,[],10),[{ref:'B1',value:'<c r="C1"/>'},{ref:'D1',value:4}]);
 assert.throws(()=>readWorksheetCells('<row><c r="A1"><v>1</v><c r="B1"><v>2</v></c></row>',[],10),/malformed/i);
});
test('worksheet relationships reject duplicate attributes and incomplete attribute syntax',()=>{
 const workbook='<workbook><sheet name="Data" r:id="rId1"/></workbook>';
 for(const rel of ['<Relationship Id="rId1" Target="sheet1.xml" Target="sheet2.xml"/>','<Relationship Id="rId1" Target="sheet1.xml" invalid/>']){
  assert.throws(()=>workbookSheetPath(workbook,'<Relationships>'+rel+'</Relationships>','Data'),/attribute|relationship/i);
 }
});
