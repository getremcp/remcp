import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blockedPointerError, isPointerBlockReason, isTerminalPointerError,
  pointerChecks, submitPointer,
} from '../src/extended/windows-checked-pointer.mjs';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pointer, dragDrop, scroll, uiAction } from '../src/extended/desktop-windows.mjs';
import { routeAutomaticClick } from '../src/extended/desktop-click-routing.mjs';

const reasons=[
  'cursor_move_refused','cursor_position_unverified','button_event_refused',
  'click_events_refused','wheel_event_refused','target_changed','cursor_clipped',
];
const blocked='REMCP_POINTER_BLOCKED';
const unknown='REMCP_POINTER_OUTCOME_UNKNOWN';
const result=stdout=>async()=>({stdout});
const expectBlocked=(reason)=>(error)=>{
  assert.ok(isTerminalPointerError(error));
  assert.ok(error.message.startsWith(blocked+': '+reason));
  return true;
};
const expectUnknown=(error)=>{
  assert.ok(isTerminalPointerError(error));
  assert.ok(error.message.startsWith(unknown+':'));
  return true;
};

test('checked pointer reports bounded refusal subtypes without pretending to diagnose UIPI',async()=>{
  for(const reason of reasons){
    assert.equal(isPointerBlockReason(reason),true);
    assert.ok(blockedPointerError(reason).message.startsWith(blocked+': '+reason));
    await assert.rejects(submitPointer(pointerChecks,result(blocked+':'+reason),'mock'),expectBlocked(reason));
  }
  assert.match(blockedPointerError('button_event_refused').message,/higher-integrity applications; other causes are possible/);
  assert.match(blockedPointerError('cursor_position_unverified').message,/clipping/);
  assert.match(blockedPointerError('target_changed').message,/foreground/);
  assert.doesNotMatch(blockedPointerError('click_events_refused').message,/UIPI caused|run as administrator|elevate ReMCP/i);
});

test('unknown or composite pointer receipt is a terminal uncertain result, never echoed as a reason',async()=>{
  for(const subtype of ['constructor','__proto__','toString','', 'unknown',
    'button_event_refused\nsecret details','button_event_refused:extra']){
    await assert.rejects(submitPointer(pointerChecks,result(blocked+':'+subtype),'mock'),expectUnknown);
  }
  await assert.rejects(submitPointer(pointerChecks,async()=>{throw new Error(blocked+':button_event_refused')},'mock'),expectUnknown);
  await assert.rejects(submitPointer(pointerChecks,result(blocked),'mock'),/Windows refused input or cursor verification/);
});

test('UIA accepts an exact known blocked reason only; mixed success/error is terminal uncertain',async()=>{
  for(const reason of reasons){
    await assert.rejects(uiAction({action:'click',name:'QA'},{runPowerShellFn:result(JSON.stringify({
      action:'click',input_status:'blocked',input_reason:reason,
    }))}),expectBlocked(reason));
  }
  for(const receipt of [
    {action:'click',input_status:'blocked',input_reason:'unknown'},
    {action:'click',input_status:'blocked',input_reason:'cursor_move_refused',backend:'pointer'},
    {action:'click',input_status:'target_not_found',backend:'pointer'},
    {action:'click',input_reason:'target_changed',backend:'InvokePattern'},
    {action:'click',input_status:'blocked',input_reason:null},
  ]){
    await assert.rejects(uiAction({action:'click',name:'QA'},{runPowerShellFn:result(JSON.stringify(receipt))}),expectUnknown);
  }
});

test('known blocked UIA reason never falls back to CDP, OCR or coordinates',async()=>{
  const forbidden=()=>assert.fail('must not dispatch another input');
  await assert.rejects(routeAutomaticClick({
    nativeWindows:true,
    clickUi:()=>uiAction({action:'click',name:'QA'},{runPowerShellFn:result(JSON.stringify({
      action:'click',input_status:'blocked',input_reason:'target_changed',
    }))}),
    browserAvailable:forbidden,clickBrowser:forbidden,clickOcr:forbidden,clickCoordinates:forbidden,
  }),expectBlocked('target_changed'));
});

test('PowerShell failure receipt uses source-fixed reasons and preserves partial-action unknown status',async()=>{
  for(const reason of reasons.slice(0,5))assert.ok(pointerChecks.includes("'"+reason+"'"));
  assert.match(pointerChecks,/if\(\$script:remcpMouseTouched\)\{\$script:remcpPointerFailureStatus='REMCP_POINTER_OUTCOME_UNKNOWN'/);
  assert.match(pointerChecks,/\$script:remcpPointerFailureReason=\$code/);
  let generated;
  await submitPointer(pointerChecks,async script=>{
    generated=script;
    return {stdout:'REMCP_POINTER_ACCEPTED'};
  },'mock');
  assert.match(generated,/'REMCP_POINTER_BLOCKED:'\+\$script:remcpPointerFailureReason/);
  assert.match(generated,/'REMCP_POINTER_OUTCOME_UNKNOWN'/);
});

test('native Windows generated pointer and UIA refusal wrappers parse without executing any input', {
  skip:process.platform!=='win32',timeout:30000,
},async t=>{
  const generated=[];
  // Only capture generated programs. This test never executes the pointer
  // programs, even when running on the signed-in desktop.
  const capture={runPowerShellFn:async script=>{
    generated.push(script);
    return {stdout:'REMCP_POINTER_ACCEPTED'};
  }};
  await pointer({action:'move',x:10,y:15},capture);
  await pointer({action:'click',x:10,y:15},capture);
  await dragDrop({from_x:25,from_y:10,to_x:60,to_y:40},capture);
  await scroll({delta_y:1},capture);
  await uiAction({action:'click',name:'QA'},{runPowerShellFn:async script=>{
    generated.push(script);
    return {stdout:'{"action":"click","backend":"InvokePattern"}'};
  }});
  const directory=mkdtempSync(join(tmpdir(),'remcp-pointer-diagnostics-parser-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const payload=join(directory,'scripts.json');
  writeFileSync(payload,JSON.stringify(generated),'utf8');
  const escaped=payload.replace(/'/g,"''");
  const program=`$ErrorActionPreference='Stop';$scripts=[IO.File]::ReadAllText('${escaped}',[Text.Encoding]::UTF8)|ConvertFrom-Json;foreach($s in $scripts){$tokens=$null;$errors=$null;[void][Management.Automation.Language.Parser]::ParseInput($s,[ref]$tokens,[ref]$errors);if($errors.Count){throw ($errors|Out-String)}};'POINTER_PARSE_OK '+$scripts.Count`;
  const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',program],{
    encoding:'utf8',timeout:25000,windowsHide:true,
  });
  assert.equal(r.error,undefined);
  assert.equal(r.status,0,r.stderr||r.stdout);
  assert.match(r.stdout,/POINTER_PARSE_OK 5/);
});

test('ambiguous duplicate UIA receipt keys are terminal; neither status order enables fallback',async()=>{
  for(const raw of [
    '{"action":"click","input_status":"blocked","input_status":"target_not_found"}',
    '{"action":"click","input_status":"target_not_found","input_status":"blocked"}',
    '{"action":"click","input_\\u0073tatus":"blocked","input_status":"target_not_found"}',
    '{"action":"click","input_status":"target_not_found","input_\\u0073tatus":"blocked"}',
    '{"action":"click","\\u0061ction":"click","input_status":"target_not_found"}',
    '{"action":"click","backend":"pointer","backend":"InvokePattern"}',
    '{"action":"click","input_status":"blocked","input_reason":"target_changed","input_reaso\\u006e":"cursor_move_refused"}',
  ]){
    const forbidden=()=>assert.fail('an ambiguous receipt cannot dispatch more input');
    await assert.rejects(routeAutomaticClick({
      nativeWindows:true,
      clickUi:()=>uiAction({action:'click',name:'QA'},{runPowerShellFn:result(raw)}),
      browserAvailable:forbidden,clickBrowser:forbidden,clickOcr:forbidden,clickCoordinates:forbidden,
    }),expectUnknown);
  }
});

test('unique receipt keys preserve genuine fallback and safely ignore key-like control-name text',async()=>{
  const text='control: "input_status": "blocked", {"action":"not a receipt"}, \\"';
  const success=await uiAction({action:'click',name:'QA'},{runPowerShellFn:result(JSON.stringify({
    action:'click',backend:'InvokePattern',name:text,details:[{input_status:'blocked'},{}],
  }))});
  assert.equal(JSON.parse(success.content[0].text).name,text);
  let dispatches=0;
  const recovered=await routeAutomaticClick({
    nativeWindows:true,
    clickUi:()=>uiAction({action:'click',name:'QA'},{runPowerShellFn:result('{"action":"click","input_\\u0073tatus":"target_not_found"}')}),
    clickCoordinates:async()=>{dispatches++;return 'fallback';},
  });
  assert.equal(recovered,'fallback');
  assert.equal(dispatches,1);
});

test('WebRTC validates the clipping rectangle before moving and before starting a drag', async()=>{
  const {windowsWebRtcInputScript}=await import('../src/extended/desktop-windows-webrtc-input.mjs');
  const program=windowsWebRtcInputScript();
  const clipping=program.indexOf('[System.Windows.Forms.Cursor]::Clip');
  assert.ok(clipping>0 && clipping<program.indexOf('[RMMouse]::SetCursorPos'));
  const check=program.indexOf('MovePointer $q.to_x $q.to_y -CheckOnly');
  assert.ok(check>0 && check<program.indexOf('MovePointer $q.from_x $q.from_y'));
  assert.doesNotMatch(program,/::Clip\s*=/);
});
