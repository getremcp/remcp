import test from 'node:test';
import assert from 'node:assert/strict';
import {createWaylandInput} from '../src/wayland-remote-desktop-input.mjs';
const input=createWaylandInput(async()=>{throw Error('unexpected session creation')});
function fixture(fail=()=>false){
  const events=[];
  const state={backend:'xdg-eis',send:async event=>{events.push(event);if(fail(event,events.length))throw Error('transport failed');}};
  return {state,events};
}
const key=(keycode,pressed)=>({op:'key',keycode,pressed});
test('unsupported final key is rejected before pressing any modifier',async()=>{
  const {state,events}=fixture();
  await assert.rejects(input.portalShortcut('Ctrl+Shift+unsupported',{state}),/unsupported/i);
  assert.deepEqual(events,[]);
});
test('failed key press releases all potentially pressed keys in reverse order',async()=>{
  const {state,events}=fixture((e,n)=>n===3);
  await assert.rejects(input.portalShortcut('Ctrl+Shift+A',{state}),/transport failed/);
  assert.deepEqual(events,[key(29,true),key(42,true),key(30,true),key(30,false),key(42,false),key(29,false)]);
});
test('typing failure does not leave Shift pressed',async()=>{
  const {state,events}=fixture((e,n)=>n===2);
  await assert.rejects(input.portalTypeText('AB',{state,delayMs:0}),/transport failed/);
  assert.deepEqual(events,[key(42,true),key(30,true),key(30,false),key(42,false)]);
});
test('legacy DBus also prevalidates the entire shortcut',async()=>{
  const events=[];
  const state={backend:'xdg-dbus',session:'/fixture',remote:{NotifyKeyboardKeysym:async(...a)=>events.push(a)}};
  await assert.rejects(input.portalShortcut('Ctrl+unsupported',{state}),/unsupported/i);
  assert.deepEqual(events,[]);
});
test('release failure still releases remaining modifiers',async()=>{
  const {state,events}=fixture((e,n)=>n===4);
  await assert.rejects(input.portalShortcut('Ctrl+Shift+A',{state}),/transport failed/);
  assert.deepEqual(events,[key(29,true),key(42,true),key(30,true),key(30,false),key(42,false),key(29,false)]);
});
test('legacy DBus preserves literal spaces when typing',async()=>{
  const events=[];
  const state={backend:'xdg-dbus',session:'/fixture',remote:{NotifyKeyboardKeysym:async(...a)=>events.push(a.slice(-2))}};
  await input.portalTypeText('a b',{state,delayMs:0});
  assert.deepEqual(events,[[97,1],[97,0],[32,1],[32,0],[98,1],[98,0]]);
});
test('invalid pointer button is rejected before any gesture',async()=>{
  const {state,events}=fixture();
  await assert.rejects(input.portalPointerButton('typo',true,{state}),/button/i);
  assert.deepEqual(events,[]);
});
test('shared gesture cleanup releases mouse button after a failed drag',async()=>{
  const {withPressedInput}=await import('../src/desktop-input-transaction.mjs');
  const events=[];
  await assert.rejects(withPressedInput(['left'],async (code,pressed)=>events.push([code,pressed]),async()=>{throw Error('move failed');}),/move failed/);
  assert.deepEqual(events,[['left',1],['left',0]]);
});
test('all native adapters refuse unknown mouse buttons before invoking OS input',async()=>{
  for(const name of ['desktop-linux-input','desktop-macos','desktop-windows']){
    const adapter=await import('../src/extended/'+name+'.mjs');
    await assert.rejects(adapter.pointer({action:'click',button:'invalid'}),/unsupported pointer button/i);
  }
});
test('shared gesture cleanup holds the button throughout the movement and delay',async()=>{
  const {withPressedInput}=await import('../src/desktop-input-transaction.mjs');
  const events=[];
  await withPressedInput(['left'],async (code,pressed)=>events.push([code,pressed]),async()=>{
    events.push('move');
    await new Promise(resolve=>setTimeout(resolve,1));
    events.push('settled');
  });
  assert.deepEqual(events,[['left',1],'move','settled',['left',0]]);
});
test('invalid modifier, duplicate aliases and empty chord components never reach portal input',async()=>{
  for(const chord of ['A+B','Ctrl+Control+A','Ctrl++A','Ctrl+','Ctrl+Shift+Shift+A']){
    const {state,events}=fixture();
    await assert.rejects(input.portalShortcut(chord,{state}),/shortcut|modifier|duplicate/i);
    assert.deepEqual(events,[]);
  }
});
test('bad modifiers fail in shared preflight before desktop input',async()=>{
  const {parseKeyboardShortcut}=await import('../src/desktop-input-transaction.mjs');
  for(const shortcut of ['unknown+A','Ctrl++A','Ctrl+Control+A']){
    assert.throws(()=>parseKeyboardShortcut(shortcut),/shortcut|modifier|duplicate/i);
  }
});
test('Wayland unsupported chord does not request desktop permission',async()=>{
  let grants=0;
  const local=createWaylandInput(async()=>{grants++;throw Error('unexpected grant');});
  await assert.rejects(local.portalShortcut('A+B'),/modifier/i);
  assert.equal(grants,0);
});
test('platform keyboard plans map special keys and escape literal SendKeys metacharacters',async()=>{
 const {macKeyboardPlan,windowsKeyboardSequence,xKeyboardPlan}=await import('../src/desktop-input-transaction.mjs');
 assert.deepEqual(macKeyboardPlan('CMD+F4'),{code:118,key:'F4',mods:['command down']});
 assert.deepEqual(macKeyboardPlan('CTRL+ESC'),{code:53,key:'ESC',mods:['control down']});
 assert.equal(windowsKeyboardSequence('ALT+F4'),'%{F4}');
 assert.equal(windowsKeyboardSequence('CTRL+A'),'^a');
 assert.equal(macKeyboardPlan('CMD+A').key,'a');
 assert.equal(windowsKeyboardSequence('CTRL+^'),'^{^}');
 assert.equal(windowsKeyboardSequence('%'),'{%}');
 assert.equal(windowsKeyboardSequence('~'),'{~}');
 assert.deepEqual(xKeyboardPlan('Command+PageDown'),{modifiers:['super'],key:'Page_Down'});
 assert.deepEqual(xKeyboardPlan('CTRL+ENTER'),{modifiers:['ctrl'],key:'Return'});
 for(const key of ['unknown','F999','--help','Enter)']){
  assert.throws(()=>macKeyboardPlan(key),/unsupported/i);
  assert.throws(()=>windowsKeyboardSequence(key),/unsupported/i);
  assert.throws(()=>xKeyboardPlan(key),/unsupported/i);
 }
 assert.throws(()=>windowsKeyboardSequence('CMD+A'),/modifier/i);
});
test('coercible array or object input fields cannot select a pointer button or keyboard shortcut',async()=>{
 const {parseKeyboardShortcut,keyboardShortcutFromArgs,normalizePointerButton}=await import('../src/desktop-input-transaction.mjs');
 assert.throws(()=>normalizePointerButton(['left']),/button/i);
 assert.throws(()=>parseKeyboardShortcut(keyboardShortcutFromArgs({shortcut:['Ctrl','A']})),/shortcut/i);
 assert.throws(()=>keyboardShortcutFromArgs({keys:['Ctrl',42]}),/shortcut/i);
 assert.equal(keyboardShortcutFromArgs({keys:['Ctrl','A']}),'Ctrl+A');
});
test('concurrent keyboard commands fail rather than interleave or queue stale input',async()=>{
 const events=[];
 let release,entered;
 const hold=new Promise(resolve=>{release=resolve;});
 const started=new Promise(resolve=>{entered=resolve;});
 const state={backend:'xdg-eis',send:async event=>{
  events.push(event);
  if(events.length===1){entered();await hold;}
 }};
 const a=input.portalShortcut('Ctrl+A',{state});
 await started;
 try{
  await assert.rejects(input.portalShortcut('Shift+B',{state}),/busy/i);
  assert.equal(events.length,1);
 }finally{release();await a;}
 assert.deepEqual(events,[key(29,true),key(30,true),key(30,false),key(29,false)]);
 await input.portalShortcut('Shift+B',{state});
 assert.deepEqual(events.slice(4),[key(42,true),key(48,true),key(48,false),key(42,false)]);
});
test('legacy DBus validates all text before pressing any key and preserves nonbreaking space',async()=>{
 const events=[];
 const state={backend:'xdg-dbus',session:'/fixture',remote:{NotifyKeyboardKeysym:async(...a)=>events.push(a.slice(-2))}};
 await assert.rejects(input.portalTypeText('a\u0000b',{state,delayMs:0}),/unsupported/i);
 assert.deepEqual(events,[]);
 await input.portalTypeText('a\u00a0b',{state,delayMs:0});
 assert.deepEqual(events,[[97,1],[97,0],[160,1],[160,0],[98,1],[98,0]]);
});
