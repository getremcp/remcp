import test from 'node:test';
import assert from 'node:assert/strict';
import {freshWorkspace} from './helpers.mjs';
freshWorkspace('terminal-unicode-pages');
const {createProcessSession,appendProcessOutput,markProcessExited,readNewOutput,hasNewOutput,readOutputRange}=await import('../src/sessions.mjs');
let pid=9100000;
const session=()=>createProcessSession({pid:++pid,child:null,command:'test',shell:'test'});
test('completed line pages never split a Unicode code point',()=>{
  const s=session();
  try{
    const original='a'.repeat(32767)+'😀'+'tail';
    appendProcessOutput(s,original+'\n');
    const first=readNewOutput(s,200,32768).join('\n');
    const second=readNewOutput(s,200,32768).join('\n');
    assert.ok(first.isWellFormed());
    assert.ok(second.isWellFormed());
    assert.equal(first+second,original);
    assert.equal(hasNewOutput(s),false);
  }finally{markProcessExited(s,0,null);}
});
test('unfinished line pages preserve the next full Unicode character',()=>{
  const s=session();
  try{
    const original='a'.repeat(32767)+'😀'+'tail';
    appendProcessOutput(s,original);
    const first=readNewOutput(s,200,32768).join('\n');
    const second=readNewOutput(s,200,32768).join('\n');
    assert.ok(first.isWellFormed());
    assert.ok(second.isWellFormed());
    assert.equal(first+second,original);
    assert.equal(hasNewOutput(s),false);
  }finally{markProcessExited(s,0,null);}
});
test('long unfinished lines split at a complete Unicode character',()=>{
  const s=session();
  try{
    const original='a'.repeat(65535)+'😀'+'tail';
    appendProcessOutput(s,original);
    const page=readOutputRange(s,0,10).slice;
    assert.ok(page.every(line=>line.isWellFormed()));
    assert.equal(page.join(''),original);
  }finally{markProcessExited(s,0,null);}
});
test('tiny page limit still makes progress on a supplementary character',()=>{
  const s=session();
  try{
    appendProcessOutput(s,'😀\n');
    assert.deepEqual(readNewOutput(s,1,1),['😀']);
    assert.equal(hasNewOutput(s),false);
  }finally{markProcessExited(s,0,null);}
});
test('bounded text truncation never introduces replacement characters',async()=>{
  const {truncate}=await import('../src/util.mjs');
  const input='😀'.repeat(10000);
  for(const cap of [1024,1025,4096,4097]){
    const result=truncate(input,cap);
    assert.doesNotMatch(result,/\uFFFD/);
    assert.ok(Buffer.byteLength(JSON.stringify(result))<=cap);
    assert.match(result,/output truncated/);
  }
});
test('escape-heavy text respects the final serialized limit',async()=>{
  const {truncate}=await import('../src/util.mjs');
  const input='\u0001'.repeat(100000);
  const result=truncate(input,1024);
  assert.ok(Buffer.byteLength(JSON.stringify(result))<=1024);
  assert.match(result,/output truncated/);
});
test('text and structured previews preserve complete supplementary characters',async()=>{
  const {text,structured}=await import('../src/util.mjs');
  const {liveConfig,applyLiveConfig}=await import('../src/config.mjs');
  const previous=liveConfig('maxOutputBytes');
  applyLiveConfig('maxOutputBytes',2*1024*1024);
  try{
    const input='a'.repeat(511)+'😀'+'b'.repeat(300000);
    assert.ok(text(input).structuredContent.text.isWellFormed());
    const fallback='a'.repeat(2047)+'😀'+'b'.repeat(300000);
    assert.ok(structured({value:input},fallback).structuredContent.preview.isWellFormed());
  }finally{applyLiveConfig('maxOutputBytes',previous);}
});
test('a whole supplementary character is deferred when the remaining page has one code unit',()=>{
  const s=session();
  try{
    appendProcessOutput(s,'a\n😀\n');
    assert.deepEqual(readNewOutput(s,200,3),['a']);
    assert.deepEqual(readNewOutput(s,200,3),['😀']);
    assert.equal(hasNewOutput(s),false);
  }finally{markProcessExited(s,0,null);}
});
test('real process output reconstructs complete Unicode across the initial page',async()=>{
  const {invokeTool}=await import('../src/invoke.mjs');
  const {portableCommand}=await import('./fixtures/portable-command.mjs');
  const expected='a'.repeat(32767)+'😀tail';
  const started=await invokeTool('start_process',{command:portableCommand("head -c 32767 /dev/zero | tr '\\000' a; printf '\\360\\237\\230\\200tail\\n'","process.stdout.write('a'.repeat(32767)+String.fromCodePoint(0x1f600)+'tail\\n')"),timeout_ms:1000});
  assert.equal(started.isError,undefined);
  const initial=started.structuredContent;
  let got=(initial.output||'')+(initial.partial||'');
  assert.ok(got.isWellFormed());
  try{
    for(let i=0;i<20;i++){
      const read=await invokeTool('read_process_output',{pid:initial.pid,length:200,timeout_ms:100});
      assert.equal(read.isError,undefined);
      const data=read.structuredContent;
      assert.ok(data.output.isWellFormed());
      got+=data.output;
      if(data.exited&&!data.hasMore)break;
    }
    assert.equal(got,expected);
  }finally{await invokeTool('force_terminate',{pid:initial.pid});}
});

test('escaped output is paginated before the cursor advances',async()=>{
  const {invokeTool}=await import('../src/invoke.mjs');
  const {liveConfig,applyLiveConfig}=await import('../src/config.mjs');
  const previous=liveConfig('maxOutputBytes');
  for(const cap of [1024,2*1024*1024]){
    const s=session();
    try{
      applyLiveConfig('maxOutputBytes',cap);
      const original='\u0001'.repeat(15500)+'MIDDLE😀'+'\u0002'.repeat(15500);
      appendProcessOutput(s,original+'\n');
      markProcessExited(s,0,null);
      let got='';
      for(let i=0;i<500;i++){
        const reply=await invokeTool('read_process_output',{pid:s.pid,length:200});
        assert.equal(reply.isError,undefined);
        const data=reply.structuredContent;
        assert.ok(data.output.length>0);
        assert.doesNotMatch(data.output,/output truncated/);
        assert.ok(data.output.isWellFormed());
        assert.ok(reply.content.every(item=>item.type!=='text'||!item.text.includes('output truncated')));
        got+=data.output;
        if(!data.hasMore)break;
      }
      assert.equal(got,original);
      assert.equal(hasNewOutput(s),false);
    }finally{markProcessExited(s,0,null);applyLiveConfig('maxOutputBytes',previous);}
  }
});
test('negative offsets respect length without consuming the cursor',()=>{
  const s=session();
  try{
    appendProcessOutput(s,'one\ntwo\nthree\nfour\nfive\n');
    assert.deepEqual(readOutputRange(s,-4,2).slice,['two','three']);
    assert.deepEqual(readNewOutput(s,10,100),['one','two','three','four','five']);
  }finally{markProcessExited(s,0,null);}
});

test('explicit peek reports only delivered lines and preserves the sequential cursor',async()=>{
  const {invokeTool}=await import('../src/invoke.mjs');
  const {liveConfig,applyLiveConfig}=await import('../src/config.mjs');
  const previous=liveConfig('maxOutputBytes');
  const s=session();
  try{
    applyLiveConfig('maxOutputBytes',1024);
    const lines=Array.from({length:5},(_,i)=>String(i)+':'+String.fromCharCode(1).repeat(100));
    appendProcessOutput(s,lines.join('\n')+'\n');
    markProcessExited(s,0,null);
    const peek=await invokeTool('read_process_output',{pid:s.pid,offset:-5,length:5});
    assert.equal(peek.isError,undefined);
    assert.equal(peek.structuredContent.output,lines[0]);
    assert.match(peek.structuredContent.range,/^1-1 of 5 \(page limited/);
    assert.equal(peek.structuredContent.explicitOffset,true);
    assert.ok(peek.content.every(item=>item.type!=='text'||!item.text.includes('output truncated')));
    assert.deepEqual(readNewOutput(s,10,10000),lines);
  }finally{markProcessExited(s,0,null);applyLiveConfig('maxOutputBytes',previous);}
});
test('explicit oversized line is an identified Unicode-safe preview',async()=>{
  const {invokeTool}=await import('../src/invoke.mjs');
  const {liveConfig,applyLiveConfig}=await import('../src/config.mjs');
  const previous=liveConfig('maxOutputBytes');
  const s=session();
  try{
    applyLiveConfig('maxOutputBytes',1024);
    const original='😀'.repeat(1000)+'tail';
    appendProcessOutput(s,original+'\n');
    markProcessExited(s,0,null);
    const peek=await invokeTool('read_process_output',{pid:s.pid,offset:0,length:1});
    const result=peek.structuredContent;
    assert.equal(peek.isError,undefined);
    assert.match(result.range,/^1-1 of 1 \(partial line preview/);
    assert.ok(result.output.length>0&&result.output.length<original.length);
    assert.ok(result.output.isWellFormed());
    assert.ok(original.startsWith(result.output));
    assert.ok(peek.content.every(item=>item.type!=='text'||!item.text.includes('output truncated')));
    assert.deepEqual(readNewOutput(s,10,10000),[original]);
  }finally{markProcessExited(s,0,null);applyLiveConfig('maxOutputBytes',previous);}
});
