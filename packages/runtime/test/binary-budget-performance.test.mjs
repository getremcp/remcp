import test from 'node:test';
import assert from 'node:assert/strict';
import {open,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {freshWorkspace,body,isError} from './helpers.mjs';
const root=freshWorkspace('binary-budget-performance');
const {invokeTool}=await import('../src/invoke.mjs');
const {liveConfig,applyLiveConfig}=await import('../src/config.mjs');
const path=join(root,'fixture-😀.bin');
const bytes=Buffer.alloc(1024*1024,0xa7);
await writeFile(path,bytes);
test('small output cap reads only bytes actually returned',async t=>{
 const h=await open(path,'r'),proto=Object.getPrototypeOf(h);await h.close();
 const read=proto.read;let total=0;
 t.mock.method(proto,'read',async function(buffer,offset,length,position){
  const result=await read.call(this,buffer,offset,length,position);
  total+=result.bytesRead;return result;
 });
 const previous=liveConfig('maxOutputBytes');
 applyLiveConfig('maxOutputBytes',4096);
 try{
  const result=await invokeTool('read_binary',{path,length_bytes:1024*1024});
  assert.equal(isError(result),false,body(result));
  const chunk=JSON.parse(body(result));
  assert.deepEqual(Buffer.from(chunk.data,'base64'),bytes.subarray(0,chunk.lengthBytes));
  assert.equal(total,chunk.lengthBytes);
  assert.ok(Buffer.byteLength(JSON.stringify(body(result)))<=4096);
 }finally{applyLiveConfig('maxOutputBytes',previous);}
});
test('budget selection agrees with actual JSON serialization at padding and final-offset boundaries',async()=>{
 const previous=liveConfig('maxOutputBytes');
 const request={path,offset_bytes:bytes.length-25,length_bytes:25};
 try{
  const full=JSON.parse(body(await invokeTool('read_binary',request)));
  for(let n=0;n<=25;n++){
   const end=request.offset_bytes+n;
   const candidate={...full,lengthBytes:n,nextOffsetBytes:end<bytes.length?end:null,complete:end>=bytes.length,data:bytes.subarray(request.offset_bytes,end).toString('base64')};
   const cap=Buffer.byteLength(JSON.stringify(JSON.stringify(candidate)));
   applyLiveConfig('maxOutputBytes',cap);
   const valid=[];
   for(let k=1;k<=25;k++){
    const stop=request.offset_bytes+k;
    const trial={...full,lengthBytes:k,nextOffsetBytes:stop<bytes.length?stop:null,complete:stop>=bytes.length,data:bytes.subarray(request.offset_bytes,stop).toString('base64')};
    if(Buffer.byteLength(JSON.stringify(JSON.stringify(trial)))<=cap)valid.push(k);
   }
   const result=await invokeTool('read_binary',request);
   if(!valid.length)assert.equal(isError(result),true);
   else{
    assert.equal(isError(result),false,body(result));
    assert.equal(JSON.parse(body(result)).lengthBytes,Math.max(...valid));
    assert.ok(Buffer.byteLength(JSON.stringify(body(result)))<=cap);
   }
  }
 }finally{applyLiveConfig('maxOutputBytes',previous);}
});
test('a live output budget reduction during reading still produces a complete JSON page',async t=>{
 const h=await open(path,'r'),proto=Object.getPrototypeOf(h);await h.close();
 const read=proto.read,previous=liveConfig('maxOutputBytes');
 let changed=false;
 applyLiveConfig('maxOutputBytes',2*1024*1024);
 t.mock.method(proto,'read',async function(...args){
  const result=await read.apply(this,args);
  if(!changed){changed=true;applyLiveConfig('maxOutputBytes',4096);}
  return result;
 });
 try{
  const result=await invokeTool('read_binary',{path,length_bytes:1024*1024});
  assert.equal(isError(result),false,body(result));
  const chunk=JSON.parse(body(result));
  assert.ok(chunk.lengthBytes>0&&chunk.lengthBytes<4096);
  assert.deepEqual(Buffer.from(chunk.data,'base64'),bytes.subarray(0,chunk.lengthBytes));
  assert.ok(Buffer.byteLength(JSON.stringify(body(result)))<=4096);
 }finally{applyLiveConfig('maxOutputBytes',previous);}
});
