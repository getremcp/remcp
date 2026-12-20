import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { listDirectoryTool } from '../src/tools/files-read-traversal.mjs';

test('a late empty filesystem enumeration is marked incomplete, not empty', async t=>{
  const dir=await fs.mkdtemp(join(tmpdir(),'late-list-'));
  let now=0;
  t.mock.method(performance,'now',()=>now);
  const original=fs.readdir;
  fs.readdir=async(...args)=>{
    const entries=await original(...args);
    now=10_001;
    return entries;
  };
  syncBuiltinESMExports();
  try{
    const reply=await listDirectoryTool({path:dir});
    assert.match(reply.content[0].text,/directory listing truncated/);
    assert.doesNotMatch(reply.content[0].text,/\(empty\)/);
  }finally{
    fs.readdir=original;
    syncBuiltinESMExports();
    await fs.rmdir(dir);
  }
});

test('a late enumeration still throws cancellation before reporting truncation', async t=>{
  const dir=await fs.mkdtemp(join(tmpdir(),'late-list-abort-'));
  const controller=new AbortController();
  let now=0;
  t.mock.method(performance,'now',()=>now);
  const original=fs.readdir;
  fs.readdir=async(...args)=>{
    const entries=await original(...args);
    now=10_001;
    controller.abort();
    return entries;
  };
  syncBuiltinESMExports();
  try{
    await assert.rejects(listDirectoryTool({path:dir},{signal:controller.signal}),/cancel/i);
  }finally{
    fs.readdir=original;
    syncBuiltinESMExports();
    await fs.rmdir(dir);
  }
});

test('responsive listing retains directory-first order and file-only glob semantics', async ()=>{
  const dir=await fs.mkdtemp(join(tmpdir(),'ordered-list-'));
  try{
    await fs.mkdir(join(dir,'z-dir'));
    await fs.writeFile(join(dir,'a-ignore.bin'),'no');
    await fs.writeFile(join(dir,'b-filter.txt'),'xyz');
    const reply=await listDirectoryTool({path:dir,pattern:'*.txt'});
    assert.deepEqual(reply.content[0].text.split('\n').slice(1),['[DIR] z-dir','[FILE] b-filter.txt (3 bytes)']);
  }finally{await fs.rm(dir,{recursive:true});}
});
