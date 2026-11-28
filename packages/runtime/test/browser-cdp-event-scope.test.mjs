import test from 'node:test';
import assert from 'node:assert/strict';
import { CdpSession } from '../src/extended/browser-session.mjs';

function openSession(t) {
  const session=new CdpSession('ws://127.0.0.1:9222/devtools/page/test',1000);
  session.closed=false;
  session.socket={readyState:1,send(){}};
  t.after(()=>session.close());
  return session;
}
function emit(session,message) {
  session.onMessage({data:JSON.stringify(message)});
}
test('root and attached targets do not share event waiters',async t=>{
  const session=openSession(t);
  const root=session.waitFor('Page.loadEventFired');
  const child=session.waitFor('Page.loadEventFired',1000,null,'child-a');
  emit(session,{method:'Page.loadEventFired',sessionId:'child-a',params:{timestamp:1}});
  assert.equal((await child).timestamp,1);
  assert.equal(session.waiters.size,1,'root waiter must remain pending');
  emit(session,{method:'Page.loadEventFired',params:{timestamp:2}});
  assert.equal((await root).timestamp,2);
});
test('nonobject JSON and malformed session IDs do not crash or dispatch',async t=>{
  const session=openSession(t);
  let observations=0;
  session.observe('Page.loadEventFired',()=>observations++);
  const pending=session.waitFor('Page.loadEventFired');
  pending.catch(()=>{});
  for(const payload of [null,[],true,42,'text',{method:'Page.loadEventFired',sessionId:42},{method:'Page.loadEventFired',sessionId:null}]){
    assert.doesNotThrow(()=>emit(session,payload));
  }
  assert.equal(observations,0);
  assert.equal(session.waiters.size,1);
  emit(session,{method:'Page.loadEventFired',params:{timestamp:3}});
  assert.equal((await pending).timestamp,3);
  assert.equal(observations,1);
});
test('response IDs cannot be reinterpreted as events',async t=>{
  const session=openSession(t);
  const pending=session.waitFor('Page.loadEventFired');
  pending.catch(()=>{});
  emit(session,{id:999,method:'Page.loadEventFired',params:{timestamp:1}});
  assert.equal(session.waiters.size,1);
  emit(session,{method:'Page.loadEventFired',params:{timestamp:2}});
  assert.equal((await pending).timestamp,2);
});
test('root-scoped diagnostic observers never receive attached target events; guard observers still do',t=>{
  const session=openSession(t);
  const root=[],all=[];
  const stopRoot=session.observe('Network.requestWillBeSent',(p,id)=>root.push([p.requestId,id]),{sessionId:''});
  const stopAll=session.observe('Network.requestWillBeSent',(p,id)=>all.push([p.requestId,id]));
  emit(session,{method:'Network.requestWillBeSent',sessionId:'child',params:{requestId:'same'}});
  emit(session,{method:'Network.requestWillBeSent',params:{requestId:'same'}});
  assert.deepEqual(root,[['same','']]);
  assert.deepEqual(all,[['same','child'],['same','']]);
  stopRoot();stopAll();
  assert.equal(session.observers.size,0);
});
test('console diagnostics exclude child-session messages',async t=>{
  const session=openSession(t);
  const {sampleBrowserDevtools}=await import('../src/extended/browser-devtools.mjs');
  session.send=async method=>{
    if(method==='Runtime.enable'){
      emit(session,{method:'Runtime.consoleAPICalled',sessionId:'child',params:{args:[{type:'string',value:'child-only'}]}});
      emit(session,{method:'Runtime.consoleAPICalled',params:{args:[{type:'string',value:'root-only'}]}});
    }
    return {};
  };
  const report=await sampleBrowserDevtools(session,'console',1,10);
  assert.deepEqual(report.events.map(e=>e.message),['root-only']);
});
test('a malformed reply cannot report command success',async t=>{
  const session=openSession(t);
  for(const payload of [{},{result:null},{result:[]},{result:false},{result:{},error:{message:'failure'}}]){
    const pending=session.send('Page.enable');
    pending.catch(()=>{});
    emit(session,{id:session.nextId-1,...payload});
    await assert.rejects(pending,/invalid CDP response/i);
    assert.equal(session.pending.size,0);
  }
  const ok=session.send('Page.enable');
  emit(session,{id:session.nextId-1,result:{}});
  assert.deepEqual(await ok,{});
});
