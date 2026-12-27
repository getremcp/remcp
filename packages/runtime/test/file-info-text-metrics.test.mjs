import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileInfoTextMetrics} from '../src/tools/file-info-text-metrics.mjs';
import {getFileInfoTool} from '../src/tools/files-read-traversal.mjs';
import {decodeText, looksBinary, splitLines} from '../src/util.mjs';
import {detectEol} from '../src/tools/files-secure-paths.mjs';

function encoded(text, type) {
  if (type === 'utf8') return Buffer.from(text);
  if (type === 'utf8bom') return Buffer.concat([Buffer.from([239,187,191]),Buffer.from(text)]);
  const big = type === 'utf16be';
  const data = Buffer.from(text, 'utf16le');
  return Buffer.concat([Buffer.from(big ? [254,255] : [255,254]),big ? data.swap16() : data]);
}

test('metadata metrics match existing line/encoding/EOL semantics', () => {
  const values = ['', '\r','\n','\r\n', 'x','x\n','x\r','\r\n\n','\n\r\r\n','ą🌍\r\n終'];
  for (const a of values) for (const b of values)
    for (const enc of ['utf8','utf8bom','utf16le','utf16be']) {
      const buf = encoded(a+b,enc), decoded = decodeText(buf);
      const n = splitLines(decoded.text).length;
      const expected = {lineCount:n,lastLine:Math.max(0,n-1),eol:detectEol(decoded.text)==='\r\n'?'CRLF':'LF'};
      if (decoded.encoding !== 'utf8') expected.encoding=decoded.encoding;
      assert.deepEqual(fileInfoTextMetrics(buf), expected);
    }
  const binary=Buffer.from([55,0,10,75]);
  assert.ok(looksBinary(binary));
  assert.deepEqual(fileInfoTextMetrics(binary), {});
  assert.deepEqual(fileInfoTextMetrics(Buffer.from([0xe2,13,10,0x80])), {lineCount:2,lastLine:1,eol:'CRLF'});
});

test('metadata totals for a multi-line log do not need an array of lines', () => {
  const rows=32768, buf=Buffer.from('event ok\r\n'.repeat(rows));
  assert.deepEqual(fileInfoTextMetrics(buf), {lineCount:rows,lastLine:rows-1,eol:'CRLF'});
});

test('metadata of an incomplete UTF-16 file survives and explicitly reports incomplete text', async t => {
  const root=await mkdtemp(join(tmpdir(),'remcp-file-info-metrics-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  for (const enc of ['utf16le','utf16be']) {
    const path=join(root,enc+'.txt'), data=Buffer.concat([encoded('ok\r\n',enc),Buffer.from([1])]);
    await writeFile(path,data);
    const info=JSON.parse((await getFileInfoTool({path})).content[0].text);
    assert.equal(info.type,'file');assert.equal(info.size,data.length);assert.equal(info.encoding,enc);
    assert.equal(info.textMetricsWarning,'incomplete_utf16_code_unit');
    assert.equal(info.lineCount,1);assert.equal(info.eol,'CRLF');
  }
  await assert.rejects(getFileInfoTool({path:join(root,'does-not-exist')}),/not found/i);
});

test('Mac directory probe preserves missing paths but refuses files and final symlinks', {skip:process.platform==='win32'}, async t => {
  const { openMacDirectory } = await import('../src/tools/files-macos-paths.mjs');
  const { symlink } = await import('node:fs/promises');
  const { constants } = await import('node:fs');
  const root=await mkdtemp(join(tmpdir(),'remcp-dir-info-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const flags=constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW;
  await writeFile(join(root,'file'),'fixture');
  await symlink(root,join(root,'link'),'dir');
  await assert.rejects(openMacDirectory(join(root,'missing'),{flags}),{code:'ENOENT'});
  for(const name of ['file','link'])
    await assert.rejects(openMacDirectory(join(root,name),{flags}),/not a safe directory/i);
  const approved=await openMacDirectory(root,{flags});
  try { assert.equal((await approved.handle.stat()).isDirectory(),true); }
  finally { await approved.close(); }
});
