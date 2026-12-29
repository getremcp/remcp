import test from 'node:test';
import assert from 'node:assert/strict';
import { freshWorkspace, body, isError } from './helpers.mjs';
import { portableCommand } from './fixtures/portable-command.mjs';
freshWorkspace('terminal-output-reliability');
const {invokeTool}=await import('../src/invoke.mjs');
const {createProcessSession,appendProcessOutput,markProcessExited,releaseProcessChild}=await import('../src/sessions.mjs');
const {liveConfig,applyLiveConfig}=await import('../src/config.mjs');
let pid=9000000;
const session=()=>createProcessSession({pid:++pid,child:null,command:'test',shell:'test'});
test('wait matches a prompt without a trailing newline exactly once',async()=>{
  const s=session();
  appendProcessOutput(s,'Password prompt: ');
  const first=await invokeTool('wait_for_process_output',{pid:s.pid,pattern:'Password prompt:',timeout_ms:0});
  assert.equal(first.structuredContent?.matched,true,body(first));
  assert.match(first.structuredContent.output,/Password prompt:/);
  appendProcessOutput(s,'\n');
  const second=await invokeTool('wait_for_process_output',{pid:s.pid,pattern:'Password prompt:',timeout_ms:0});
  assert.equal(second.structuredContent?.matched,false,body(second));
  markProcessExited(s,0,null);
});
test('wait recalculates its absolute cursor when output evicts old lines',async()=>{
  const previous=liveConfig('maxBufferedLines');
  applyLiveConfig('maxBufferedLines',2);
  const s=session();
  try{
    appendProcessOutput(s,'old1\nold2\n');
    s.waitCursor=2;
    const pending=invokeTool('wait_for_process_output',{pid:s.pid,pattern:'NEW-MARKER',timeout_ms:500});
    const timer=setTimeout(()=>appendProcessOutput(s,'NEW-MARKER\nother\n'),20);
    const keepAlive=setTimeout(()=>{},600);
    try {
      const result=await pending;
      assert.equal(result.structuredContent?.matched,true,body(result));
      assert.match(result.structuredContent.output,/NEW-MARKER/);
    } finally {clearTimeout(timer);clearTimeout(keepAlive);}
  }finally{markProcessExited(s,0,null);applyLiveConfig('maxBufferedLines',previous);}
});
test('split UTF-8 bytes survive stdout chunk boundaries',async()=>{
  const started=await invokeTool('start_process',{command:portableCommand("printf '\\360\\237'; sleep 0.15; printf '\\230\\200\\n'","process.stdout.write(Buffer.from([240,159]));setTimeout(()=>process.stdout.write(Buffer.from([152,128,10])),150)"),timeout_ms:500});
  assert.equal(isError(started),false,body(started));
  const pid=started.structuredContent.pid;
  try{
    let result;
    for(let i=0;i<30;i++){
      result=await invokeTool('read_process_output',{pid,offset:0,length:10});
      if(result.structuredContent.exited)break;
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    assert.equal(result.structuredContent.output,'😀',body(result));
  }finally{await invokeTool('force_terminate',{pid});}
});
test('read consumption prevents an already-read partial prompt from matching again',async()=>{
  const s=session();
  try{
    appendProcessOutput(s,'OLD-PROMPT');
    const read=await invokeTool('read_process_output',{pid:s.pid});
    assert.match(read.structuredContent.output,/OLD-PROMPT/);
    const old=await invokeTool('wait_for_process_output',{pid:s.pid,pattern:'OLD-PROMPT',timeout_ms:0});
    assert.equal(old.structuredContent.matched,false);
    appendProcessOutput(s,' NEW-PROMPT');
    const next=await invokeTool('wait_for_process_output',{pid:s.pid,pattern:'NEW-PROMPT',timeout_ms:0});
    assert.equal(next.structuredContent.matched,true);
    assert.equal(next.structuredContent.output,' NEW-PROMPT');
  }finally{markProcessExited(s,0,null);}
});
test('cancelled pattern wait releases its waiter and leaves the watermark unchanged',async()=>{
  const s=session(),controller=new AbortController();
  appendProcessOutput(s,'unconsumed\n');
  try{
    const pending=invokeTool('wait_for_process_output',{pid:s.pid,pattern:'absent',timeout_ms:5000},{signal:controller.signal});
    assert.equal(s.waiters.length,1);
    controller.abort();
    const result=await pending;
    assert.equal(isError(result),true);
    assert.equal(s.waiters.length,0);
    assert.equal(s.waitCursor,0);
  }finally{markProcessExited(s,0,null);}
});
test('cancelled interaction wakes immediately instead of waiting for a polling timer',async()=>{
  const s=session(),controller=new AbortController();
  s.child={stdin:{destroyed:false,write(){return true;}}};
  try{
    const pending=invokeTool('interact_with_process',{pid:s.pid,input:'hello',timeout_ms:5000},{signal:controller.signal});
    assert.equal(s.waiters.length,1);
    controller.abort();
    assert.equal(s.waiters.length,0,'abort must detach the pending waiter synchronously');
    assert.equal(isError(await pending),true);
  }finally{markProcessExited(s,0,null);}
});
test('start_process does not silently consume unseen lines in a large initial burst',async()=>{
  const started=await invokeTool('start_process',{command:portableCommand('seq 1 500',"for(let i=1;i<=500;i++)console.log(i)"),timeout_ms:3000});
  assert.equal(isError(started),false,body(started));
  const pid=started.structuredContent.pid;
  const got=[started.structuredContent.output,started.structuredContent.partial].filter(Boolean).join('\n').split('\n').filter(Boolean);
  try{
    // Each activity can wake the reader after just one line, especially
    // on Windows. Bound elapsed time and total calls, not an assumed
    // number of lines per wake-up. Require real exit AND drained output.
    const deadline=performance.now()+15000;
    let drained=false;
    for(let i=0;i<2000&&performance.now()<deadline;i++){
      const read=await invokeTool('read_process_output',{pid,length:200,timeout_ms:100});
      assert.equal(isError(read),false,body(read));
      if(read.structuredContent.output)got.push(...read.structuredContent.output.split('\n').filter(Boolean));
      if(read.structuredContent.exited&&!read.structuredContent.hasMore){
        assert.equal(read.structuredContent.exitCode,0,body(read));
        drained=true;
        break;
      }
    }
    assert.ok(drained,'process and streams must complete; received '+got.length+' of 500 lines');
    assert.deepEqual(got,Array.from({length:500},(_,i)=>String(i+1)));
  }finally{await invokeTool('force_terminate',{pid});}
});

test('failed interaction preserves unread output and wait watermark',async()=>{
 for(const stdin of [{destroyed:true},{destroyed:false,write(){throw Error('closed fixture pipe');}}]){
  const s=session();s.child={stdin};appendProcessOutput(s,'unread fixture line\n');
  try{
   assert.equal(isError(await invokeTool('interact_with_process',{pid:s.pid,input:'hello',timeout_ms:0})),true);
   assert.equal(s.cursor,0);assert.equal(s.waitCursor,0);
   assert.match((await invokeTool('read_process_output',{pid:s.pid})).structuredContent.output,/unread fixture line/);
  }finally{markProcessExited(s,0,null);}
 }
});

test('oversized wait keeps unread output available without replaying the matched marker',async()=>{
 const s=session();const lines=Array.from({length:100},(_,i)=>`${i}:`+'x'.repeat(2000));lines.push('END-FIXTURE');
 appendProcessOutput(s,lines.join('\n')+'\n');
 try{
  const wait=await invokeTool('wait_for_process_output',{pid:s.pid,pattern:'END-FIXTURE',timeout_ms:0});
  assert.equal(wait.structuredContent.matched,true);assert.match(wait.structuredContent.output,/truncated/);
  assert.equal(s.cursor,0,'oversized wait cannot consume hidden output');
  const got=[];
  for(let i=0;i<20;i++){
   const read=await invokeTool('read_process_output',{pid:s.pid,length:200});
   got.push(...read.structuredContent.output.split('\n').filter(Boolean));
   const retry=await invokeTool('wait_for_process_output',{pid:s.pid,pattern:'END-FIXTURE',timeout_ms:0});
   assert.equal(retry.structuredContent.matched,false,'ordinary read cannot rewind the wait watermark');
   if(!read.structuredContent.hasMore)break;
  }
  assert.equal(got.join('').replace(/\n/g,''),lines.join(''));
 }finally{markProcessExited(s,0,null);}
});

test('terminal pages and partial buffering never split a Unicode code point',async()=>{
 const s=session();const value='x'.repeat(32767)+'😀tail';
 appendProcessOutput(s,value+'\n');
 try{
  const first=(await invokeTool('read_process_output',{pid:s.pid})).structuredContent;
  const second=(await invokeTool('read_process_output',{pid:s.pid})).structuredContent;
  assert.equal(first.output,'x'.repeat(32767));
  assert.equal(second.output,'😀tail');assert.equal(first.output+second.output,value);
 }finally{markProcessExited(s,0,null);}
 const long=session();
 try{
  appendProcessOutput(long,'x'.repeat(65535)+'😀tail');
  assert.equal(long.lines[0],'x'.repeat(65535));assert.equal(long.partial,'😀tail');
 }finally{markProcessExited(long,0,null);}
});

test('exit status does not hide late stdout or split an unfinished line',async()=>{
 const s=createProcessSession({pid:++pid,child:null,command:'test',shell:'test',outputPending:true});
 appendProcessOutput(s,'one\nlate-');
 markProcessExited(s,0,null);
 try{
  const first=(await invokeTool('read_process_output',{pid:s.pid,length:1})).structuredContent;
  assert.equal(first.exited,true);assert.equal(first.hasMore,true);assert.equal(first.output,'one');
  const second=(await invokeTool('read_process_output',{pid:s.pid})).structuredContent;
  assert.equal(second.output,'late-');assert.equal(second.hasMore,true);
  const pending=invokeTool('read_process_output',{pid:s.pid,timeout_ms:500});
  appendProcessOutput(s,'tail\nlast\n');
  releaseProcessChild(s);
  const final=(await pending).structuredContent;
  assert.equal(final.output,'tail\nlast');assert.equal(final.hasMore,false);
 }finally{releaseProcessChild(s);}
});

test('wait respects the configured live response budget before consuming unread output',async()=>{
 const previous=liveConfig('maxOutputBytes');
 const s=session();
 try{
  applyLiveConfig('maxOutputBytes',1024);
  const original=String.fromCharCode(1).repeat(600)+'MID😀'+String.fromCharCode(2).repeat(600)+' END-WAIT';
  appendProcessOutput(s,original+'\n');
  markProcessExited(s,0,null);
  const wait=await invokeTool('wait_for_process_output',{pid:s.pid,pattern:'END-WAIT',timeout_ms:0});
  assert.equal(wait.structuredContent.matched,true);
  assert.match(wait.structuredContent.output,/truncated/);
  assert.equal(s.cursor,0,'a preview cannot consume the omitted output');
  assert.match(body(wait),/Unread output remains available/);
  assert.ok(Buffer.byteLength(JSON.stringify(wait.content[0].text))<=1024);
  let got='';
  for(let i=0;i<100;i++){
   const read=await invokeTool('read_process_output',{pid:s.pid});
   got+=read.structuredContent.output;
   if(!read.structuredContent.hasMore)break;
  }
  assert.equal(got,original);
  const retry=await invokeTool('wait_for_process_output',{pid:s.pid,pattern:'END-WAIT',timeout_ms:0});
  assert.equal(retry.structuredContent.matched,false);
 }finally{markProcessExited(s,0,null);applyLiveConfig('maxOutputBytes',previous);}
});
test('small wait results remain exact and consumed under a small live budget',async()=>{
 const previous=liveConfig('maxOutputBytes');
 const s=session();
 try{
  applyLiveConfig('maxOutputBytes',1024);
  appendProcessOutput(s,'READY😀\n');
  markProcessExited(s,0,null);
  const wait=await invokeTool('wait_for_process_output',{pid:s.pid,pattern:'READY',timeout_ms:0});
  assert.equal(wait.structuredContent.matched,true);
  assert.equal(wait.structuredContent.output,'READY😀');
  assert.equal(s.cursor,1);
  assert.equal((await invokeTool('read_process_output',{pid:s.pid})).structuredContent.output,'');
 }finally{markProcessExited(s,0,null);applyLiveConfig('maxOutputBytes',previous);}
});

test('successful interaction retains previously unread output in chronological order',async()=>{
 const s=session();
 appendProcessOutput(s,'unread-before\n');
 s.child={stdin:{destroyed:false,write(){appendProcessOutput(s,'echo:hello\n');return true;}}};
 try{
  const result=await invokeTool('interact_with_process',{pid:s.pid,input:'hello',timeout_ms:0});
  assert.equal(isError(result),false,body(result));
  assert.equal(result.structuredContent.output,'unread-before\necho:hello');
  assert.equal((await invokeTool('read_process_output',{pid:s.pid})).structuredContent.output,'');
 }finally{markProcessExited(s,0,null);}
});
test('interaction does not replay a previously delivered partial prompt',async()=>{
 const s=session();
 appendProcessOutput(s,'READY:');
 await invokeTool('read_process_output',{pid:s.pid});
 s.child={stdin:{destroyed:false,write(){appendProcessOutput(s,' answer\n');return true;}}};
 try{
  const result=await invokeTool('interact_with_process',{pid:s.pid,input:'hello',timeout_ms:0});
  assert.equal(isError(result),false,body(result));
  assert.equal(result.structuredContent.output,' answer');
  assert.equal((await invokeTool('read_process_output',{pid:s.pid})).structuredContent.output,'');
 }finally{markProcessExited(s,0,null);}
});
test('cancelled interaction preserves output not yet delivered to any caller',async()=>{
 const s=session(),controller=new AbortController();
 appendProcessOutput(s,'unread-before\n');
 s.child={stdin:{destroyed:false,write(){return true;}}};
 try{
  const pending=invokeTool('interact_with_process',{pid:s.pid,input:'hello',timeout_ms:5000},{signal:controller.signal});
  assert.equal(s.waiters.length,1);
  controller.abort();
  assert.equal(isError(await pending),true);
  assert.equal((await invokeTool('read_process_output',{pid:s.pid})).structuredContent.output,'unread-before');
 }finally{markProcessExited(s,0,null);}
});

test('interaction pages an oversized backlog without hiding the new response',async()=>{
 const previous=liveConfig('maxOutputBytes');
 const s=session();
 try{
  applyLiveConfig('maxOutputBytes',1024);
  const backlog=String.fromCharCode(1).repeat(1000)+'😀';
  appendProcessOutput(s,backlog);
  s.child={stdin:{destroyed:false,write(){appendProcessOutput(s,' answer\n');return true;}}};
  const result=await invokeTool('interact_with_process',{pid:s.pid,input:'hello',timeout_ms:0});
  assert.equal(isError(result),false,body(result));
  assert.match(body(result),/Unread output remains available/);
  assert.ok(Buffer.byteLength(JSON.stringify(result.content[0].text))<=1024);
  let got=result.structuredContent.output;
  for(let i=0;i<100;i++){
   const read=await invokeTool('read_process_output',{pid:s.pid});
   got+=read.structuredContent.output;
   if(!read.structuredContent.hasMore)break;
  }
  assert.equal(got,backlog+' answer');
 }finally{markProcessExited(s,0,null);applyLiveConfig('maxOutputBytes',previous);}
});

test('start reports unread pages and a terminal read reports when to stop', async () => {
  const command = portableCommand("printf '%s\\n' " + 'x '.repeat(225), "process.stdout.write('x\\n'.repeat(225))");
  const started = await invokeTool('start_process', { command, timeout_ms: 5000 });
  assert.equal(isError(started), false, body(started));
  const first = started.structuredContent;
  assert.equal(first.hasMore, true);
  assert.match(body(started), /read_process_output/);
  const pages = [first.output];
  let page = first;
  for (let i=0; i<20 && (!page.exited || page.hasMore); i++) {
    page = (await invokeTool('read_process_output', { pid:first.pid, timeout_ms:500 })).structuredContent;
    if (page.output) pages.push(page.output);
  }
  assert.equal(page.exited, true);
  assert.equal(page.hasMore, false);
  assert.deepEqual(pages.join('\n').split('\n'), Array(225).fill('x'));
});
