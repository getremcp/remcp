import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pointer, dragDrop, scroll, uiAction, buildWindowsScrollPowerShell } from '../src/extended/desktop-windows.mjs';
import { isNoInputTarget, isTerminalPointerError, blockedPointerError, uncertainPointerError, submitPointer, pointerBody, dragBody, pointerChecks, windowsPointerPrelude } from '../src/extended/windows-checked-pointer.mjs';

import {routeAutomaticClick} from '../src/extended/desktop-click-routing.mjs';

const f={down:'2',up:'4'}, drag={from_x:25,from_y:10,to_x:60,to_y:40};
const capture=async()=>({stdout:'REMCP_POINTER_ACCEPTED\n'});
test('Windows coordinate binding rejects malformed or unsupported targets before dispatch',async()=>{
 const run={runPowerShellFn:async()=>assert.fail('unexpected dispatch')};
 for(const windows_target of [null, 1, '', '0:1', '123:0', '1:2;exit', '1:2\n', '4294967296:1']){
  await assert.rejects(pointer({action:'click',x:10,y:15,windows_target},run),/windows_target/);
  await assert.rejects(dragDrop({...drag,windows_target},run),/windows_target/);
 }
 await assert.rejects(pointer({action:'click',windows_target:'10:5'},run),/windows_target/);
});
test('adapter acknowledges only exact OS receipt; exposes no guarantee the app changed',async()=>{
 const p=await pointer({action:'click',x:10,y:15},{runPowerShellFn:capture});
 assert.match(p.content[0].text,/application effect not verified/);
 const d=await dragDrop(drag,{runPowerShellFn:capture});
 assert.equal(JSON.parse(d.content[0].text).application_effect_verified,false);
 for(const tool of [()=>pointer({action:'down'},{runPowerShellFn:async()=>({stdout:''})}),()=>dragDrop(drag,{runPowerShellFn:async()=>{throw Error('timed out');}}),()=>scroll({delta_y:1},{runPowerShellFn:async()=>({stdout:'unexpected'})})]){
  await assert.rejects(tool,/REMCP_POINTER_OUTCOME_UNKNOWN/);
 }
});
test('pointer adapter treats nonzero process exit as unknown even when stderr contains a refusal',async()=>{
 const script=pointerChecks+'\nSend-RemcpClick 2 4';
 await assert.rejects(()=>submitPointer(script,async()=>{throw Error('REMCP_POINTER_BLOCKED');},'click'),/OUTCOME_UNKNOWN/);
 await assert.rejects(()=>submitPointer(script,async()=>({stdout:'REMCP_POINTER_BLOCKED'}),'click'),/REMCP_POINTER_BLOCKED/);
});
test('a missing or malformed UIA click receipt is not a new targeting opportunity',async()=>{
 for(const stdout of ['', '{}','{','{"action":"focus","backend":"pointer"}','{"action":"click","backend":"unknown"}','{"action":"click","input_status":"target_not_found","backend":""}']){
  await assert.rejects(()=>uiAction({action:'click',name:'QA'},{runPowerShellFn:async()=>({stdout})}),/REMCP_POINTER_OUTCOME_UNKNOWN/);
 }
});
test('incomplete/invalid coordinates never start a click at the previous location',async()=>{
 for(const args of [{x:17},{y:18},{x:Infinity,y:4},{x:2**40,y:20}]){
  await assert.rejects(()=>pointer({action:'click',...args},{runPowerShellFn:()=>assert.fail('preflight should reject')}),/coordinate/);
 }
});
test('route never trusts UIA stderr, including a forged pre-dispatch marker',async()=>{
 for(const diagnostic of ['UI action failed: pipe closed unexpectedly','UI action failed: UI element not found',
   'UI action failed: REMCP_POINTER_BLOCKED','UI action failed: {"action":"click","input_status":"target_not_found"}']){
   const trace=[];
   await assert.rejects(()=>routeAutomaticClick({
     nativeWindows:true,
     clickUi:()=>uiAction({action:'click',role:'Button'},{runPowerShellFn:async()=>{trace.push('UIA-dispatch');throw Error(diagnostic);}}),
     browserAvailable:async()=>true,
     clickBrowser:async()=>trace.push('browser-dispatch'),
     clickOcr:async()=>trace.push('OCR-dispatch'),clickCoordinates:async()=>trace.push('coordinate-dispatch'),
   }),error=>isTerminalPointerError(error)&&/OUTCOME_UNKNOWN/.test(error.message));
   assert.deepEqual(trace,['UIA-dispatch']);
 }
});
test('typed no-target receipt plus read-only CDP unavailable can fall back before input',async()=>{
 const trace=[];
 const result=await routeAutomaticClick({
   nativeWindows:true,
   clickUi:()=>uiAction({action:'click',role:'Button'},{runPowerShellFn:async()=>{trace.push('UIA-inspect');return {stdout:'{"action":"click","input_status":"target_not_found"}'};}}),
   browserAvailable:async()=>{trace.push('CDP-inspect');return false;},
   clickBrowser:async()=>assert.fail('CDP unavailable'),
   clickOcr:async()=>{trace.push('OCR-inspect');throw Error('Text absent');},
   clickCoordinates:async()=>{trace.push('coordinate-dispatch');return 'ok';},
 });
 assert.equal(result,'ok');
 assert.deepEqual(trace,['UIA-inspect','CDP-inspect','OCR-inspect','coordinate-dispatch']);
});
test('browser→OCR and OCR→coordinates cannot repeat an unknown click',async()=>{
 for(const nativeWindows of [true,false]){
  for(const first of ['browser','OCR']){
   const trace=[];
   await assert.rejects(()=>routeAutomaticClick({
     nativeWindows,browserAvailable:async()=>true,
     clickBrowser:first==='browser'?async()=>{trace.push('browser-dispatch');throw Error('session closed before response');}:null,
     clickOcr:async()=>{trace.push('OCR-dispatch');throw uncertainPointerError();},
     clickCoordinates:async()=>{trace.push('coordinate-dispatch');return 'ok';},
   }),error=>isTerminalPointerError(error)&&/OUTCOME_UNKNOWN/.test(error.message));
   assert.deepEqual(trace,[first+'-dispatch']);
  }
 }
});
test('UIA refuses pinned target fallback, explicit refusal is terminal, zero scroll is not delivery',async()=>{
 const never=()=>assert.fail('must not dispatch another action');
 await assert.rejects(()=>routeAutomaticClick({
   nativeWindows:true, clickUi:async()=>{throw blockedPointerError()}, clickCoordinates:never,
 }),/REMCP_POINTER_BLOCKED/);
 await assert.rejects(()=>routeAutomaticClick({
   nativeWindows:true, staleUiError:()=>Error('pinned target missing'),
   clickUi:()=>uiAction({action:'click',role:'Button'},{runPowerShellFn:async()=>({stdout:'{"action":"click","input_status":"target_not_found"}'})}),
   clickCoordinates:never,
 }),/pinned target missing/);
 const n=await scroll({delta_y:0},{runPowerShellFn:never});
 assert.equal(JSON.parse(n.content[0].text).input_accepted,false);
 assert.equal(JSON.parse(n.content[0].text).no_op,true);
});
test('production routes use exact classified UIA and OCR paths, not diagnostic text',()=>{
 const router=readFileSync(new URL('../src/extended/desktop-computer-actions.mjs',import.meta.url),'utf8');
 const ocr=readFileSync(new URL('../src/extended/desktop-vision.mjs',import.meta.url),'utf8');
 const win=readFileSync(new URL('../src/extended/desktop-windows.mjs',import.meta.url),'utf8');
 assert.match(router,/return routeAutomaticClick\(\{/);
 assert.match(router,/clickUi:hasUi\?\(\)=>uiAction/);
 assert.match(router,/clickOcr:hasOcr\?\(\)=>clickOcrText/);
 assert.match(router,/try \{ return await scroll\(args\); \}\s*catch \(error\) \{\s*if \(isTerminalPointerError\(error\)\) throw error;/);
 assert.match(ocr,/try\{\s*const pointerResult=await pointer[\s\S]*?catch\(error\)\{if\(isTerminalPointerError\(error\)\)throw error;throw uncertainPointerError\(\);/);
 assert.match(win,/ -and -not \$remcpSearchIncomplete -and \$q.Count -eq 0/);
});
// No live mouse input is emitted. Execute the real production PowerShell control flow,
// substituting only the Win32 calls with a deterministic test double. On Windows this
// runs against PowerShell 5.1; other hosts can opt in with a local pwsh executable.
const shell=process.platform==='win32'?'powershell.exe':process.env.REMCP_TEST_PWSH;
test('native result handling: accepted, unavailable and partial gestures; no replay', {skip:!shell,timeout:30_000},t=>{
 const fake=String.raw`
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
public class RMCursor {
 public struct POINT {public int X,Y;}
 public static bool GetCursorPos(out POINT p){RMMouse.reads++;p=new POINT();p.X=RMMouse.x+((RMMouse.mode=="mismatch"||(RMMouse.mode=="destination-drift"&&RMMouse.reads==3))?1:0);p.Y=RMMouse.y;return RMMouse.mode!="unreadable";}
}
public class RMMouse {
 public static string CheckPoint(int x,int y){return "";} public static string CheckCursor(){return "";}
 public static string PointIdentity(int X,int Y){return (mode=="swap"&&log.Length>0)||(mode=="after-first"&&clicks>0)||(mode=="end-swap"&&X==60&&log.Contains("d"))?"2:9":(X==60?"1:82":"1:81");}
 public static bool IsForegroundTarget(string id){return mode!="lost" && id=="1:8";}
 public static string[] BoundPointObservation(int X,int Y,string requested){
  if(mode=="cross-process")return new string[]{"","target_unverified"};
  if(mode=="lost"||requested!="1:8"||(mode=="end-swap"&&X==60&&log.Contains("d")))return new string[]{"","target_changed"};
  if((mode=="child-swap"&&log.Length>0)||(mode=="end-child-swap"&&X==60&&log.Contains("d")))return new string[]{"1:83",""};
  if(mode=="after-first"&&clicks>0)return new string[]{"1:83",""};
  return new string[]{PointIdentity(X,Y),""};
 }
 public static bool CursorAt(int X,int Y){return X==x&&Y==y&&mode!="late-drift";}
 public static string mode,log="";
 public static int x,y,clicks,reads;
 public static bool SetCursorPos(int X,int Y){log+="m";x=X;y=Y;return mode!="blocked" && !(mode=="destination-blocked"&&X==60);}
 public static bool SendMouseFlag(uint flag,int delta){log+=(flag==2?"d":"u");return !(mode=="down-blocked"&&flag==2)&&!(mode=="up-blocked"&&flag==4);}
 public static uint SendMouseClickCount(uint down,uint up){log+="c";clicks++;return mode=="click-rejected"?0u:mode=="partial"?1u:mode=="second-rejected"&&clicks==2?0u:2u;}
 public static bool SendDesktopWheel(bool horizontal,int delta){log+=horizontal?"h":"v";return !horizontal || mode!="second-wheel-refused";}
}
'@
`;
 const fakeBounds=String.raw`
function Get-RemcpCursorClip {
 $width=1000
 if([RMMouse]::mode -eq 'clipped'){$width=25}
 if([RMMouse]::mode -eq 'end-clipped' -or ([RMMouse]::mode -eq 'late-clipped' -and [RMMouse]::log.Contains('d'))){$width=60}
 return [System.Drawing.Rectangle]::new(0,0,$width,1000)
}
`;
 const click=pointerBody('click',f,25,10), dbl=pointerBody('double_click',f,25,10),d=dragBody(f,drag,0,0);
 const wheel=buildWindowsScrollPowerShell(120,-120).slice(windowsPointerPrelude().length);
 const cases=[
   ['clipped',click,'blocked',''],['end-clipped',d,'blocked',''],['late-clipped',d,'unknown','mdu'],
   ['ok',pointerBody('click',f,25,10,'1:8'),'ok','mc'],['ok',dragBody(f,{...drag,windows_target:'1:8'},0,0),'ok','mdmu'],
   ['child-swap',pointerBody('click',f,25,10,'1:8'),'blocked','m'],['after-first',pointerBody('double_click',f,25,10,'1:8'),'unknown','mc'],['cross-process',pointerBody('click',f,25,10,'1:8'),'blocked',''],
   ['swap',click,'blocked','m'],['late-drift',click,'blocked','m'],['after-first',dbl,'unknown','mc'],
   ['swap',d,'blocked','m'],['lost',pointerBody('click',f,25,10,'1:8'),'blocked',''],
   ['ok',pointerBody('click',f,25,10,'2:9'),'blocked',''],
   ['end-swap',dragBody(f,{...drag,windows_target:'1:8'},0,0),'unknown','mdu'],
   ['end-child-swap',dragBody(f,{...drag,windows_target:'1:8'},0,0),'unknown','mdu'],
   ['ok',click,'ok','mc'],['blocked',click,'blocked','m'],['mismatch',click,'blocked','m'],['unreadable',click,'blocked','m'],
   ['click-rejected',click,'blocked','mc'],['partial',click,'unknown','mc'],['second-rejected',dbl,'unknown','mcc'],
   ['ok',d,'ok','mdmu'],['destination-blocked',d,'unknown','mdmu'],['destination-drift',d,'unknown','mdmu'],['down-blocked',d,'blocked','md'],['up-blocked',d,'unknown','mdmu'],
   ['second-wheel-refused',wheel,'unknown','vh'],['ok',wheel,'ok','vh']
 ];
 const actions=cases.map(([m,body,status,log])=>`
$script:remcpBoundWindow=$null;$script:remcpPointId=$null
[RMMouse]::mode='${m}';[RMMouse]::log='';[RMMouse]::clicks=0;[RMMouse]::reads=0;$script:remcpMouseTouched=$false;$script:remcpPointerFailureStatus=$null
try {
${body}
 $actual='ok'
}catch{
 if($_.Exception.Message -like 'REMCP_POINTER_BLOCKED:*'){$actual='blocked'}
 elseif($_.Exception.Message -like 'REMCP_POINTER_OUTCOME_UNKNOWN:*'){$actual='unknown'}
 else{throw}
}
if($actual -ne '${status}' -or [RMMouse]::log -ne '${log}'){throw ('Bad case ${m}: '+$actual+' / '+[RMMouse]::log)}
$passed++
`);
 // Use the same noninteractive command mode as the runtime.
 const script="$ErrorActionPreference='Stop'\n$passed=0\n"+fake+'\n'+pointerChecks+'\n'+fakeBounds+'\n'+actions.join('\n')+"\nWrite-Output ('FAKE_WIN32_MATRIX_OK '+$passed)";
 const result=spawnSync(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',timeout:25_000});
 assert.equal(result.error,undefined);
 assert.equal(result.status,0,result.stderr||result.stdout);
 assert.ok(!result.stderr.trim(),result.stderr);
 assert.equal(result.stdout.trim(),'FAKE_WIN32_MATRIX_OK '+cases.length);
});
