import test from 'node:test';
import assert from 'node:assert/strict';
import { open } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freshWorkspace, body, isError } from './helpers.mjs';

const root=freshWorkspace('binary-integrity');
const file=join(root,'source.bin');
const payload=Buffer.from([1,2,3,4,5,6,7,8,9]);
writeFileSync(file,payload);
const {invokeTool}=await import('../src/invoke.mjs');

async function interceptRead(t, replacement) {
  const handle=await open(file,'r');
  const proto=Object.getPrototypeOf(handle);
  await handle.close();
  const original=proto.read;
  t.mock.method(proto,'read',function(...args){return replacement.call(this,original,...args);});
}

test('binary read returns actual bytes even when OS reads a partial chunk',async t=>{
  await interceptRead(t,function(original,buffer,offset,length,position){
    return original.call(this,buffer,offset,Math.min(length,2),position);
  });
  const result=await invokeTool('read_binary',{path:file,offset_bytes:1,length_bytes:7});
  assert.equal(isError(result),false,body(result));
  const chunk=JSON.parse(body(result));
  assert.deepEqual(Buffer.from(chunk.data,'base64'),payload.subarray(1,8));
  assert.equal(chunk.nextOffsetBytes,8);
});
test('binary read fails instead of reporting invented bytes after premature EOF',async t=>{
  await interceptRead(t,async function(original,buffer){return {bytesRead:0,buffer};});
  const result=await invokeTool('read_binary',{path:file,length_bytes:8});
  assert.equal(isError(result),true,body(result));
});
test('invalid base64 never rewrites or appends to existing data',async()=>{
  for(const mode of ['rewrite','append']){
    for(const data of ['@@@','AA!A','a','YQ===','Y=Q=','YQ==junk','YR==']){
      const dest=join(root,'dest.bin');
      writeFileSync(dest,payload);
      const result=await invokeTool('write_binary',{path:dest,data,mode});
      assert.equal(isError(result),true,mode+': '+data+' '+body(result));
      assert.deepEqual(readFileSync(dest),payload);
    }
  }
});

test('binary read rejects modification during a chunk instead of returning mixed data',async t=>{
  const original=Buffer.from(payload);
  let mutated=false;
  await interceptRead(t,async function(read,buffer,offset,length,position){
    const result=await read.call(this,buffer,offset,Math.min(length,2),position);
    if(!mutated){
      mutated=true;
      writeFileSync(file,Buffer.alloc(payload.length+1,0x33));
    }
    return result;
  });
  try {
    const result=await invokeTool('read_binary',{path:file,length_bytes:8});
    assert.equal(isError(result),true,body(result));
  } finally {writeFileSync(file,original);}
});

test('read_binary checks cancellation between partial reads',async t=>{
  const controller=new AbortController();
  await interceptRead(t,async function(read,buffer,offset,length,position){
    const result=await read.call(this,buffer,offset,Math.min(length,2),position);
    controller.abort();
    return result;
  });
  const result=await invokeTool('read_binary',{path:file,length_bytes:8},{signal:controller.signal});
  assert.equal(isError(result),true,body(result));
});

test('valid padded, unpadded, wrapped and URL-safe base64 remain compatible',async()=>{
  for(const [data,expected] of [['YQ==','61'],['YQ','61'],[' Y Q = =\n','61'],['_w','ff'],['/w==','ff'],['','']]){
    const dest=join(root,'valid.bin');
    const result=await invokeTool('write_binary',{path:dest,data});
    assert.equal(isError(result),false,body(result));
    assert.equal(readFileSync(dest).toString('hex'),expected);
  }
});

test('a response cap that permits metadata but no data fails instead of looping at the same offset',async()=>{
  const {liveConfig,applyLiveConfig}=await import('../src/config.mjs');
  const full=JSON.parse(body(await invokeTool('read_binary',{path:file,length_bytes:1})));
  const empty=JSON.stringify({...full,lengthBytes:0,nextOffsetBytes:0,data:''});
  const previous=liveConfig('maxOutputBytes');
  applyLiveConfig('maxOutputBytes',Buffer.byteLength(JSON.stringify(empty)));
  try {
    const result=await invokeTool('read_binary',{path:file,length_bytes:1});
    assert.equal(isError(result),true,body(result));
  } finally {applyLiveConfig('maxOutputBytes',previous);}
});
test('malformed binary payload never creates a new file',async()=>{
  const dest=join(root,'new-invalid.bin');
  const result=await invokeTool('write_binary',{path:dest,data:'YQ==garbage'});
  assert.equal(isError(result),true,body(result));
  assert.equal(existsSync(dest),false);
});

test('inline file read refuses premature EOF and growth beyond the reviewed size',async t=>{
 const {readRegularBuffer}=await import('../src/tools/files-secure-paths.mjs');
 await interceptRead(t,async function(original,buffer){return {bytesRead:0,buffer};});
 await assert.rejects(readRegularBuffer(file,payload.length),/changed|ended/);
});
test('inline file read handles partial reads without zero-filled bytes',async t=>{
 const {readRegularBuffer}=await import('../src/tools/files-secure-paths.mjs');
 await interceptRead(t,function(original,buffer,offset,length,position){return original.call(this,buffer,offset,Math.min(length,2),position);});
 assert.deepEqual((await readRegularBuffer(file,payload.length)).buffer,payload);
});

test('inline file read rejects actual growth during descriptor reads',async t=>{
 let changed=false;
 await interceptRead(t,async function(read,buffer,offset,length,position){
  const result=await read.call(this,buffer,offset,Math.min(length,2),position);
  if(!changed){changed=true;writeFileSync(file,Buffer.concat([payload,Buffer.from([10])]));}
  return result;
 });
 try{
  const {readRegularBuffer}=await import('../src/tools/files-secure-paths.mjs');
  await assert.rejects(readRegularBuffer(file,payload.length),/changed/);
 }finally{writeFileSync(file,payload);}
});
test('hash_file rejects incomplete reads rather than hashing unverified bytes',async t=>{
 await interceptRead(t,async function(original,buffer){return {bytesRead:0,buffer};});
 const result=await invokeTool('hash_file',{path:file});
 assert.equal(isError(result),true,body(result));
});
test('hash_file matches independent digest through partial reads and supports cancellation',async t=>{
 const {createHash}=await import('node:crypto');
 const controller=new AbortController();let cancel=false;
 await interceptRead(t,async function(read,buffer,offset,length,position){
  const result=await read.call(this,buffer,offset,Math.min(length,2),position);
  if(cancel)controller.abort();return result;
 });
 const result=await invokeTool('hash_file',{path:file});
 assert.equal(isError(result),false,body(result));
 assert.match(body(result),new RegExp(createHash('sha256').update(payload).digest('hex')));
 cancel=true;
 assert.equal(isError(await invokeTool('hash_file',{path:file},{signal:controller.signal})),true);
});

test('zero-size metadata with nonempty readable content must not report an empty snapshot',async t=>{
 const empty=join(root,'zero-size.bin');writeFileSync(empty,Buffer.alloc(0));
 const {readRegularBuffer}=await import('../src/tools/files-secure-paths.mjs');
 await interceptRead(t,async function(original,buffer,offset){buffer[offset]=1;return {bytesRead:1,buffer};});
 await assert.rejects(readRegularBuffer(empty,1),/changed|size/);
 assert.equal(isError(await invokeTool('hash_file',{path:empty})),true);
 assert.equal(isError(await invokeTool('read_binary',{path:empty})),true);
});

test('inline text and image reads stop after cancellation during partial I/O',async t=>{
 const textPath=join(root,'cancel-inline.txt');
 const svgPath=join(root,'cancel-inline.svg');
 const pdfPath=join(root,'cancel-inline.pdf');
 writeFileSync(textPath,'text payload for cancellation');
 writeFileSync(pdfPath,'%PDF-1.7 synthetic cancellation fixture');
 writeFileSync(svgPath,'<svg xmlns="http://www.w3.org/2000/svg"></svg>');
 let controller,reads;
 await interceptRead(t,async function(read,buffer,offset,length,position){
  const result=await read.call(this,buffer,offset,Math.min(length,2),position);
  reads++;
  controller.abort();
  return result;
 });
 for(const [name,args] of [
  ['read_file',{path:textPath}],
  ['read_file',{path:pdfPath}],
  ['read_image',{path:svgPath}],
  ['read_multiple_files',{paths:[textPath]}],
 ]){
  controller=new AbortController();reads=0;
  const result=await invokeTool(name,args,{signal:controller.signal});
  assert.equal(isError(result),true,name+' '+body(result));
  assert.equal(reads,1,name+' must not continue reading or probe EOF after cancellation');
 }
});

test('inline descriptor read respects a pre-aborted signal',async t=>{
 const {readRegularBuffer}=await import('../src/tools/files-secure-paths.mjs');
 const controller=new AbortController();controller.abort();
 let reads=0;
 await interceptRead(t,function(read,...args){reads++;return read.apply(this,args);});
 await assert.rejects(readRegularBuffer(file,payload.length,{signal:controller.signal}),/cancel/i);
 assert.equal(reads,0);
});

test('cancellation at the EOF probe cannot return a successful file snapshot',async t=>{
 let controller,probes;
 await interceptRead(t,async function(read,buffer,offset,length,position){
  const result=await read.call(this,buffer,offset,length,position);
  if(position===payload.length){probes++;controller.abort();}
  return result;
 });
 const {readRegularBuffer}=await import('../src/tools/files-secure-paths.mjs');
 controller=new AbortController();probes=0;
 await assert.rejects(readRegularBuffer(file,payload.length,{signal:controller.signal}),/cancel/i);
 assert.equal(probes,1);
 for(const name of ['read_binary','hash_file']){
  controller=new AbortController();probes=0;
  assert.equal(isError(await invokeTool(name,{path:file},{signal:controller.signal})),true);
  assert.equal(probes,1);
 }
});

test('read_binary refuses unsafe descriptor size before attempting allocation or read',async t=>{
 const handle=await open(file,'r');
 const proto=Object.getPrototypeOf(handle);
 await handle.close();
 const original=proto.stat;
 t.mock.method(proto,'stat',async function(...args){
  const info=await original.apply(this,args);
  if(info.isFile())info.size=Number.MAX_SAFE_INTEGER+1;
  return info;
 });
 let reads=0;
 await interceptRead(t,function(read,...args){reads++;return read.apply(this,args);});
 const result=await invokeTool('read_binary',{path:file,offset_bytes:Number.MAX_SAFE_INTEGER});
 assert.equal(isError(result),true,body(result));
 assert.match(body(result),/Invalid file size/);
 assert.equal(reads,0);
});
