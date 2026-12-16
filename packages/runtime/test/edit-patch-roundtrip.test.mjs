import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync,readFileSync,existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {freshWorkspace,body,isError} from './helpers.mjs';
import {unifiedDiff} from '../src/diff.mjs';
import {parseUnifiedDiff,applyHunks} from '../src/patch.mjs';
const root=freshWorkspace('edit-patch-roundtrip');
const {invokeTool}=await import('../src/invoke.mjs');
function roundtrip(before,after){const diff=unifiedDiff(before,after);assert.ok(diff);const [f]=parseUnifiedDiff(diff);const r=applyHunks(before,f.hunks);assert.equal(r.failed.length,0,diff);assert.equal(r.updated,after,diff);}
test('generated diffs roundtrip with context and zero-length ranges',()=>{
 for(const [a,b] of [['one\ntwo\nthree\n','one\nTWO\nthree\n'],['one\n','one\ntwo\n'],['one\ntwo\n','one\n'],['one\n',''],['','new\n'],['one\n','one'],['one','one\n'],['a\nb','a\nB'],['a\nb','a\nB\n']])roundtrip(a,b);
 roundtrip('a\nb\nc\nd\n','a\nb\nNEW\nc\nd\n');
});
test('strict LF input finds CRLF exact multiline block and preserves line endings',async()=>{
 const p=join(root,'strict-crlf.txt');writeFileSync(p,'a\r\n  b\r\nc\r\n');
 const r=await invokeTool('edit_block',{file_path:p,old_string:'  b\nc',new_string:'  B\nC',allow_fuzzy:false});assert.equal(isError(r),false,body(r));assert.equal(readFileSync(p,'utf8'),'a\r\n  B\r\nC\r\n');
});
test('overlapping fuzzy matches are rejected without editing any line',async()=>{
 const p=join(root,'overlap.txt');writeFileSync(p,' x\n x\n x\n');
 const r=await invokeTool('edit_block',{file_path:p,old_string:'x\nx',new_string:'Y',expected_replacements:2});assert.equal(isError(r),true,body(r));assert.equal(readFileSync(p,'utf8'),' x\n x\n x\n');
});
test('edits and patches retain UTF-8 BOM and UTF-16 LE/BE encoding',async()=>{
 for(const [name,bom,encode] of [['utf8bom',Buffer.from([239,187,191]),s=>Buffer.from(s)],['utf16le',Buffer.from([255,254]),s=>Buffer.from(s,'utf16le')],['utf16be',Buffer.from([254,255]),s=>Buffer.from(s,'utf16le').swap16()]]){
  const p=join(root,name+'.txt');const bytes=s=>Buffer.concat([bom,encode(s)]);writeFileSync(p,bytes('alpha\r\nbeta\r\n'));
  const edit=await invokeTool('edit_block',{file_path:p,old_string:'beta',new_string:'BETA'});assert.equal(isError(edit),false,body(edit));assert.deepEqual(readFileSync(p),bytes('alpha\r\nBETA\r\n'));
  const patch=await invokeTool('apply_patch',{path:p,patch:'@@ -2 +2 @@\n-BETA\n+gamma\n'});assert.equal(isError(patch),false,body(patch));assert.deepEqual(readFileSync(p),bytes('alpha\r\ngamma\r\n'));
 }
});
test('context failure in second file prevents all writes in a multi-file patch',async()=>{
 const a=join(root,'first.txt'),b=join(root,'second.txt');writeFileSync(a,'old\n');writeFileSync(b,'other\n');
 const patch=`--- ${a}\n+++ ${a}\n@@ -1 +1 @@\n-old\n+new\n--- ${b}\n+++ ${b}\n@@ -1 +1 @@\n-old\n+new\n`;
 const r=await invokeTool('apply_patch',{patch});assert.equal(isError(r),true,body(r));assert.equal(readFileSync(a,'utf8'),'old\n');assert.equal(readFileSync(b,'utf8'),'other\n');
});
test('Git new file headers target the actual relative path and retain terminal LF',async()=>{
 const cwd=process.cwd();process.chdir(root);try{mkdirSync('b',{recursive:true});const patch='diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+new\n';
 const r=await invokeTool('apply_patch',{patch});assert.equal(isError(r),false,body(r));assert.equal(readFileSync('new.txt','utf8'),'new\n');assert.equal(existsSync('b/new.txt'),false);
 }finally{process.chdir(cwd);}
});
test('delete and rename diffs cannot silently truncate or change an unrelated path',async()=>{
 const cwd=process.cwd();process.chdir(root);try{writeFileSync('source.txt','old\n');writeFileSync('b/dest.txt','old\n');for(const patch of ['--- a/source.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n','diff --git a/source.txt b/dest.txt\n--- a/source.txt\n+++ b/dest.txt\n@@ -1 +1 @@\n-old\n+new\n']){const r=await invokeTool('apply_patch',{patch});assert.equal(isError(r),true,body(r));}assert.equal(readFileSync('source.txt','utf8'),'old\n');assert.equal(readFileSync('b/dest.txt','utf8'),'old\n');}finally{process.chdir(cwd);}
});

test('exact drifted match takes precedence over a nearer whitespace-only match',()=>{
 const [file]=parseUnifiedDiff('@@ -1 +1 @@\n- a\n+NEW\n');
 const r=applyHunks('  a\nmiddle\n a\n',file.hunks);
 assert.equal(r.failed.length,0);assert.equal(r.updated,'  a\nmiddle\nNEW\n');
});
test('equally close exact matches and overlapping hunks fail closed',()=>{
 const [ambiguous]=parseUnifiedDiff('@@ -2 +2 @@\n-old\n+new\n');
 assert.equal(applyHunks('old\nmiddle\nold\n',ambiguous.hunks).failed.length,1);
 const [overlap]=parseUnifiedDiff('@@ -2 +2 @@\n-new\n+changed\n@@ -2 +2 @@\n-old\n+new\n');
 assert.ok(applyHunks('first\nold\nlast\n',overlap.hunks).failed.length);
});
test('a late target replacement is refused before truncation',async()=>{
 const {readTextFile}=await import('../src/tools/files-read-traversal.mjs');
 const {writeEditedSnapshot}=await import('../src/tools/text-edit-snapshot.mjs');
 const p=join(root,'race.txt');writeFileSync(p,'original');const {info}=await readTextFile(p,{allowParentAlias:false});
 writeFileSync(p,'concurrent change');
 await assert.rejects(writeEditedSnapshot(p,Buffer.from('obsolete'),info),/File changed since the edit/);
 assert.equal(readFileSync(p,'utf8'),'concurrent change');
});
test('unsupported metadata in a mixed Git patch cannot be silently ignored',async()=>{
 const p=join(root,'metadata.txt');writeFileSync(p,'old\n');
 const patch='--- '+p+'\n+++ '+p+'\n@@ -1 +1 @@\n-old\n+new\ndiff --git a/source.txt b/dest.txt\nsimilarity index 100%\nrename from source.txt\nrename to dest.txt\n';
 const r=await invokeTool('apply_patch',{patch});assert.equal(isError(r),true,body(r));assert.equal(readFileSync(p,'utf8'),'old\n');
});
test('explicit path cannot redirect a deletion diff into a truncation',async()=>{
 const p=join(root,'keep-deletion.txt');writeFileSync(p,'keep\n');
 const r=await invokeTool('apply_patch',{path:p,patch:'--- a/keep-deletion.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-keep\n'});
 assert.equal(isError(r),true,body(r));assert.equal(readFileSync(p,'utf8'),'keep\n');
});

test('large zero-context insertions do not overflow argument stack',()=>{
 const rows=Array.from({length:150000},()=>'+line');
 const [file]=parseUnifiedDiff('@@ -0,0 +1,150000 @@\n'+rows.join('\n')+'\n');
 const r=applyHunks('',file.hunks);assert.equal(r.failed.length,0);assert.equal(r.updated,'line\n'.repeat(150000));
});
test('linear matching agrees with a sliding-window oracle, including overlapping matches',async()=>{
 const {lineMatchStarts,normalizeMatchLine}=await import('../src/line-match.mjs');
 let seed=93;const rnd=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
 for(let i=0;i<300;i++){
  const lines=Array.from({length:rnd(50)},()=>['a',' b ','c','a\tb'][rnd(4)]);
  const target=Array.from({length:1+rnd(10)},()=>['a','b','c','a b'][rnd(4)]);
  const first=rnd(lines.length+1),end=first+rnd(lines.length-first+1),expected=[];
  for(let j=first;j+target.length<=end;j++)if(target.every((v,k)=>normalizeMatchLine(lines[j+k])===v))expected.push(j);
  assert.deepEqual(lineMatchStarts(lines,target,{normalize:normalizeMatchLine,start:first,end}),expected);
 }
});
