import test from 'node:test';
import assert from 'node:assert/strict';
import {freshWorkspace} from './helpers.mjs';
freshWorkspace('session-memory-budget');
const {createSearchSession,appendSearchResults,finishSearchSession,createProcessSession,appendProcessOutput,markProcessExited,getProcessSession,getSearchSession}=await import('../src/sessions.mjs');
const search=()=>createSearchSession({type:'content',pattern:'needle',path:'/qa'});
test('search result retention has a character budget independent of result count',()=>{
 const s=search();
 try{
  const result='needle '+ 'x'.repeat(1024*1024);
  for(let i=0;i<8;i++)appendSearchResults(s,[result]);
  assert.ok(s.results.reduce((n,x)=>n+x.length,0)<=4*1024*1024);
  assert.match(s.warning,/budget/i);
 }finally{finishSearchSession(s,'capped');}
});
test('finished searches ignore late results and cannot replace final status or release twice',()=>{
 const s=search();let releases=0;
 s.release=()=>{releases++};
 appendSearchResults(s,['before']);
 finishSearchSession(s,'stopped');
 const at=s.finishedAt;
 appendSearchResults(s,['late']);
 finishSearchSession(s,'failed','late error');
 assert.deepEqual(s.results,['before']);
 assert.equal(s.status,'stopped');
 assert.equal(s.finishedAt,at);
 assert.equal(releases,1);
});
test('completed history has a global retention budget without evicting active sessions',()=>{
 const active=createProcessSession({pid:981001,child:null,command:'active',shell:'test'});
 const finished=[];
 for(let i=0;i<20;i++){
  const s=createProcessSession({pid:981100+i,child:null,command:'done',shell:'test'});
  appendProcessOutput(s,'x'.repeat(4*1024*1024));
  markProcessExited(s,0,null);
  finished.push(s.pid);
 }
 assert.equal(getProcessSession(active.pid),active);
 assert.equal(getProcessSession(finished.at(-1))?.exited,true);
 assert.equal(getProcessSession(finished[0]),null);
 const retained=finished.map(getProcessSession).filter(Boolean);
 assert.ok(retained.reduce((n,s)=>n+s.bufferedChars,0)<=32*1024*1024);
 markProcessExited(active,0,null);
});
test('completed metadata is also bounded for silent sessions',()=>{
 for(let i=0;i<530;i++){
  const s=createProcessSession({pid:982000+i,child:null,command:'done',shell:'test'});
  markProcessExited(s,0,null);
 }
 assert.equal(getProcessSession(982000),null);
 assert.ok(getProcessSession(982529));
});
test('synchronous resource-release errors cannot strand search waiters',()=>{
 const s=search();
 s.release=()=>{throw Error('cleanup failed');};
 let woke=0;s.waiters.push(()=>{woke++});
 assert.doesNotThrow(()=>finishSearchSession(s,'stopped'));
 assert.equal(s.release,null);
 assert.equal(woke,1);
});
test('ripgrep long match is bounded and subsequent matches still arrive',async t=>{
 const {spawnSync}=await import('node:child_process');
 if(spawnSync('rg',['--version'],{stdio:'ignore'}).status!==0){t.skip('ripgrep unavailable');return;}
 const {writeFile}=await import('node:fs/promises');
 const {join}=await import('node:path');
 const {invokeTool}=await import('../src/invoke.mjs');
 const {waitFor,body}=await import('./helpers.mjs');
 const dir=freshWorkspace('search-long-line');
 const file=join(dir,'long.txt');
 await writeFile(file,'needle '+ '😀'.repeat(100000)+'\nneedle SECOND\n');
 const started=await invokeTool('start_search',{path:file,pattern:'needle',literalSearch:true});
 const id=body(started).match(/searchId: (\S+)/)?.[1];
 assert.ok(id);
 assert.ok(await waitFor(()=>getSearchSession(id)?.status!=='running'));
 const s=getSearchSession(id);
 assert.ok(s.results.every(line=>line.length<=66000&&line.isWellFormed()));
 assert.ok(s.results.some(line=>line.includes('SECOND')));
 assert.match(s.warning,/truncat/i);
});
test('stdio close releases the child and retains late partial output',async()=>{
 const {releaseProcessChild}=await import('../src/sessions.mjs');
 const s=createProcessSession({pid:983001,child:{},command:'qa',shell:'test'});
 appendProcessOutput(s,'early\n');markProcessExited(s,0,null);
 appendProcessOutput(s,'late output');
 releaseProcessChild(s);
 assert.equal(s.child,null);
 assert.equal(s.partial,'');
 assert.deepEqual(s.lines,['early','late output']);
});

test('expiration cannot discard a process whose output pipe has not closed',async()=>{
 const {sweep,releaseProcessChild}=await import('../src/sessions.mjs');
 const s=createProcessSession({pid:983002,child:{},command:'fixture',shell:'test',outputPending:true});
 markProcessExited(s,0,null);s.finishedAt=Date.now()-31*60*1000;
 sweep();assert.equal(getProcessSession(s.pid),s);
 const originalExit=s.finishedAt;
 appendProcessOutput(s,'late line\n');releaseProcessChild(s);sweep();
 assert.equal(s.finishedAt,originalExit,'runtime duration must retain actual exit time');
 assert.equal(getProcessSession(s.pid),s);assert.deepEqual(s.lines,['late line']);
 sweep(s.outputClosedAt+31*60*1000);assert.equal(getProcessSession(s.pid),null);
});
test('search handles are opaque and unique rather than restarting at search-1',()=>{
 const a=search(),b=search();
 try{assert.match(a.id,/^search-[0-9a-f-]{36}$/);assert.notEqual(a.id,b.id);}
 finally{finishSearchSession(a,'completed');finishSearchSession(b,'completed');}
});
