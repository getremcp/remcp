import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,open,writeFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {freshWorkspace,body,isError} from './helpers.mjs';
const root=freshWorkspace('file-traversal-budget');
const {invokeTool}=await import('../src/invoke.mjs');
const {collectTree}=await import('../src/tools/files-read-traversal.mjs');
const {liveConfig,applyLiveConfig}=await import('../src/config.mjs');
test('glob-first read applies max_files to matches rather than unrelated entries',async()=>{
 const dir=join(root,'glob');await mkdir(dir);
 for(let i=0;i<20;i++)await writeFile(join(dir,'file-'+i+'.bin'),'ignored');
 await writeFile(join(dir,'selected.txt'),'selected content');
 const result=await invokeTool('read_files',{path:dir,pattern:'*.txt',max_files:1});
 assert.equal(isError(result),false);
 assert.match(body(result),/selected content/);
});
test('directory walk does not return a successful partial result after final accept callback cancels',async()=>{
 const dir=join(root,'cancel');await mkdir(dir);
 await writeFile(join(dir,'one.txt'),'one');
 const controller=new AbortController();
 await assert.rejects(collectTree(dir,{signal:controller.signal,acceptFile:async()=>{controller.abort();return true;}}),/cancel/i);
});
test('large directory listing stops metadata work when output cannot fit another row',async t=>{
 const dir=join(root,'listing');await mkdir(dir);
 for(let i=0;i<180;i++)await writeFile(join(dir,'entry-'+String(i).padStart(3,'0')+'.txt'),'test');
 const handle=await open(join(dir,'entry-000.txt'),'r'),proto=Object.getPrototypeOf(handle);await handle.close();
 const stat=proto.stat;let stats=0;
 t.mock.method(proto,'stat',function(...args){stats++;return stat.apply(this,args);});
 const previous=liveConfig('maxOutputBytes');applyLiveConfig('maxOutputBytes',1024);
 try{
  const result=await invokeTool('list_directory',{path:dir});
  assert.equal(isError(result),false,body(result));
  assert.match(body(result),/entry-000/);
  assert.match(body(result),/truncated/i);
  assert.ok(Buffer.byteLength(JSON.stringify(body(result)))<=1024);
  assert.ok(stats<90,'unexpected descriptor stat count '+stats);
 }finally{applyLiveConfig('maxOutputBytes',previous);}
});
