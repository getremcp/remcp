import test from 'node:test';
import assert from 'node:assert/strict';
import {windowsDesktopSessionStatus} from '../src/extended/desktop-windows-session.mjs';
import {submitPointer} from '../src/extended/windows-checked-pointer.mjs';
import {checkWindowsTarget,keyboard,typeTextKeys,uiAction} from '../src/extended/desktop-windows.mjs';
const probe = extras => windowsDesktopSessionStatus({runPowerShellFn:async()=>({
 stdout:JSON.stringify({sessionId:1,userInteractive:true,integrity:'medium',...extras})
})});
test('inactive input desktop cannot be advertised even in session 1',async()=>{
 assert.equal((await probe({inputDesktop:false})).available,false);
});
test('missing input desktop evidence is unknown',async()=>{
 assert.equal((await probe({})).available,null);
});
test('active console reports bounded integrity without window details',async()=>{
 const status=await probe({inputDesktop:true,window:'private'});
 assert.equal(status.integrity,'medium');
 assert.equal(status.window,undefined);
 assert.equal((await probe({integrity:'private',inputDesktop:true})).integrity,'unknown');
});
test('higher target refusal survives the receipt boundary',async()=>{
 await assert.rejects(submitPointer('',async()=>({stdout:'REMCP_POINTER_BLOCKED:higher_integrity'}),'click'),/higher_integrity/);
});
test('typed text requires verified foreground and exact insertion receipt',async()=>{
 // Check generated code only, never dispatch to the active desktop.
 const source=typeTextKeys.toString();
 assert.match(source,/CheckForeground/);
 assert.match(source,/SendUnicodeText/);
 assert.doesNotMatch(source,/SendKeys/);
});
test('automatic UIA click checks target privilege before invoking',async()=>{
 let program;
 await uiAction({action:'click',name:'QA'},{runPowerShellFn:async script=>{
  program=script;return {stdout:'{"action":"click","backend":"InvokePattern"}'};
 }});
 assert.match(program,/CheckTarget[\s\S]*\.Invoke\(\)/);
});
test('paste shortcut uses the counted native chord',()=>{
 assert.match(keyboard.toString(),/SendKeyChord/);
});
test('UIA fallback restores only its own cursor position',async()=>{
 let program;
 await uiAction({action:'click',name:'QA'},{runPowerShellFn:async script=>{
  program=script;return {stdout:'{"action":"click","backend":"pointer"}'};
 }});
 assert.match(program,/Send-RemcpClick 2 4[\s\S]*finally[\s\S]*Restore-RemcpCursor/);
});
test('semantic edits also guard the resolved target',async()=>{
 let program;
 await uiAction({action:'set_value',name:'QA',value:'test'},{runPowerShellFn:async script=>{
  program=script;return {stdout:'{"action":"set_value","backend":"ValuePattern"}'};
 }});
 assert.match(program,/CheckTarget[\s\S]*\.SetValue\(/);
});

test('strict semantic target preflight fails closed before dispatch',async()=>{
 await assert.rejects(checkWindowsTarget('1',()=>assert.fail()),/Invalid Windows target/);
 await assert.rejects(checkWindowsTarget(123,async script=>{
  assert.match(script,/CheckTarget\(123\)/);
  return {stdout:'REMCP_POINTER_BLOCKED:higher_integrity'};
 }),/higher_integrity/);
});
