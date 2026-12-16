import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {freshWorkspace,body,isError} from './helpers.mjs';
const root=freshWorkspace('patch-relative-paths');
const {invokeTool}=await import('../src/invoke.mjs');

const patch=(...names)=>names.map(name=>[
 `--- a/${name}`,`+++ b/${name}`,'@@ -1 +1 @@','-old','+new','',
].join('\n')).join('');

test('standard paired a/b headers patch files relative to the working directory',async()=>{
 const cwd=process.cwd();process.chdir(root);
 try{
  mkdirSync('src');mkdirSync('b');
  writeFileSync('one.txt','old\n');writeFileSync('src/two.txt','old\n');writeFileSync('b/one.txt','old\n');
  const diff=patch('one.txt','src/two.txt');
  const preview=await invokeTool('apply_patch',{patch:diff,dry_run:true});
  assert.equal(isError(preview),false,body(preview));
  assert.equal(readFileSync('one.txt','utf8'),'old\n');
  const result=await invokeTool('apply_patch',{patch:diff});
  assert.equal(isError(result),false,body(result));
  assert.equal(readFileSync('one.txt','utf8'),'new\n');
  assert.equal(readFileSync('src/two.txt','utf8'),'new\n');
  assert.equal(readFileSync('b/one.txt','utf8'),'old\n');
  assert.equal(existsSync('b/src/two.txt'),false);
 }finally{process.chdir(cwd);}
});

test('unsafe traversal in paired diff headers is refused without modifying an existing target',async()=>{
 const cwd=process.cwd();process.chdir(root);
 try{
  writeFileSync('protected.txt','old\n');
  const result=await invokeTool('apply_patch',{patch:patch('../'+root.split(/[\\/]/).at(-1)+'/protected.txt')});
  assert.equal(isError(result),true,body(result));
  assert.equal(readFileSync('protected.txt','utf8'),'old\n');
 }finally{process.chdir(cwd);}
});

test('new-file patches require a missing target and exclusive creation',async()=>{
 const target=join(root,'new-file.txt');
 const diff='--- /dev/null\n+++ new-file.txt\n@@ -0,0 +1 @@\n+created\n';
 const preview=await invokeTool('apply_patch',{path:target,patch:diff,dry_run:true});
 assert.equal(isError(preview),false,body(preview));assert.equal(existsSync(target),false);
 const result=await invokeTool('apply_patch',{path:target,patch:diff});
 assert.equal(isError(result),false,body(result));assert.equal(readFileSync(target,'utf8'),'created\n');
 const retry=await invokeTool('apply_patch',{path:target,patch:diff});
 assert.equal(isError(retry),true,body(retry));assert.equal(readFileSync(target,'utf8'),'created\n');
 const {writeResolvedFile}=await import('../src/tools/files-secure-paths.mjs');
 await assert.rejects(writeResolvedFile(target,'unwanted',{exclusive:true}),{code:'EEXIST'});
 assert.equal(readFileSync(target,'utf8'),'created\n');
});

test('a malformed second file prevents all writes in a multi-file patch',async()=>{
 const cwd=process.cwd();process.chdir(root);
 try{
  writeFileSync('valid-first.txt','old\n');writeFileSync('bad-second.txt','old\n');
  const diff=patch('valid-first.txt')+'--- a/bad-second.txt\n+++ b/bad-second.txt\n@@ -1 +1,2 @@\n-old\n+new\n';
  const result=await invokeTool('apply_patch',{patch:diff});
  assert.equal(isError(result),true,body(result));
  assert.equal(readFileSync('valid-first.txt','utf8'),'old\n');
  assert.equal(readFileSync('bad-second.txt','utf8'),'old\n');
 }finally{process.chdir(cwd);}
});
