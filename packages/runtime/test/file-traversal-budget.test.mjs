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

test('bulk read stops opening file contents once the response budget is exhausted',async t=>{
 const dir=join(root,'bulk-output');await mkdir(dir);
 for(let i=0;i<24;i++)await writeFile(join(dir,`file-${i}.txt`),'visible text '.repeat(400)+'\n');
 const handle=await open(join(dir,'file-0.txt'),'r'),proto=Object.getPrototypeOf(handle);await handle.close();
 const read=proto.read;let reads=0;
 t.mock.method(proto,'read',function(...args){reads++;return read.apply(this,args);});
 const previous=liveConfig('maxOutputBytes');applyLiveConfig('maxOutputBytes',1024);
 try{
  const result=await invokeTool('read_files',{path:dir,pattern:'*.txt',max_files:24});
  assert.equal(isError(result),false,body(result));
  assert.match(body(result),/truncated|output budget/i);
  assert.match(body(result),/visible text/);
  assert.ok(Buffer.byteLength(JSON.stringify(body(result)))<=1024);
  assert.ok(reads<=3,'unexpected file content reads '+reads);
 }finally{applyLiveConfig('maxOutputBytes',previous);}
});

test('read-only tree scan reports incomplete results when its visited entry budget runs out',async()=>{
 const dir=join(root,'bounded-scan');await mkdir(dir);
 for(let i=0;i<20;i++)await writeFile(join(dir,`ignored-${i}.bin`),'x');
 let considered=0;
 const result=await collectTree(dir,{maxEntries:5,acceptPath:()=>{considered++;return false;}});
 assert.equal(result.scanLimited,true);
 assert.equal(considered,5);
 assert.deepEqual(result.files,[]);
});

test('Linux directory listing reuses its live parent descriptor instead of reopening it per entry',{skip:process.platform!=='linux'},async()=>{
 const dir=join(root,'listing-reuse');await mkdir(dir);
 for(let i=0;i<40;i++)await writeFile(join(dir,`entry-${i}.txt`),'test');
 const {default:fs}=await import('node:fs/promises');
 const {syncBuiltinESMExports}=await import('node:module');
 const original=fs.open;let parentReopens=0;
 fs.open=(target,...args)=>{
  if(/^\/proc\/self\/fd\/\d+\/\.$/.test(String(target)))parentReopens++;
  return original(target,...args);
 };
 syncBuiltinESMExports();
 try{
  const result=await invokeTool('list_directory',{path:dir});
  assert.equal(isError(result),false,body(result));
  assert.equal((body(result).match(/\[FILE\]/g)||[]).length,40);
  assert.ok(parentReopens<=1,'redundant directory descriptor opens '+parentReopens);
 }finally{fs.open=original;syncBuiltinESMExports();}
});

test('Linux descriptor reuse still refuses a leaf replaced by a symlink during listing',{skip:process.platform!=='linux'},async()=>{
 const dir=join(root,'listing-race');await mkdir(dir);
 const outside=join(root,'outside-secret.txt');await writeFile(outside,'secret'.repeat(100));
 const leaf=join(dir,'target.txt');await writeFile(leaf,'safe');
 const {default:fs,unlink,symlink}=await import('node:fs/promises');
 const {syncBuiltinESMExports}=await import('node:module');
 const original=fs.open;let swapped=false;
 fs.open=async(target,...args)=>{
  if(!swapped&&/^\/proc\/self\/fd\/\d+\/target\.txt$/.test(String(target))){
   swapped=true;await unlink(leaf);await symlink(outside,leaf);
  }
  return original(target,...args);
 };
 syncBuiltinESMExports();
 try{
  const result=await invokeTool('list_directory',{path:dir});
  assert.equal(isError(result),false,body(result));assert.equal(swapped,true);
  assert.match(body(result),/\[DENIED\] target\.txt/);
  assert.doesNotMatch(body(result),/600 bytes/);
 }finally{fs.open=original;syncBuiltinESMExports();}
});
