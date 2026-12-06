import test from 'node:test';
import assert from 'node:assert/strict';
import { uiAction, uiSnapshot } from '../src/extended/desktop-windows.mjs';
import { winFormsEditInterop } from '../src/extended/desktop-windows-winforms-edit.mjs';

const scoped = {
  id:'win:42.1769530',pid:6224,app:'powershell',
  window_title:'ReMCP WinForms Native Input QA 2026',
  window_id:'0x4EF00AA',name:'before',role:'Edit',
  strict_target_id:true,
};

async function captureAction(args){
  let program='';
  await uiAction(args,{runPowerShellFn:async source=>{
    program=source;
    return {stdout:JSON.stringify({action:args.action})};
  }});
  return program;
}

test('WinForms EDIT disclosure requires OS style, HWND/root and PID, never UIA Pane alone',async()=>{
  let source='';
  await uiSnapshot({window_title:'ReMCP WinForms Native Input QA 2026'},{
    runPowerShellFn:async program=>{
      source=program;
      return {stdout:JSON.stringify({nodes:[]})};
    },
  });
  assert.match(source,/RMWinFormsEdit]::IsOrdinary/);
  assert.match(source,/RMWinFormsEdit]::Read\(\[IntPtr\]::new\(\[int\]\$e\.Current\.NativeWindowHandle\)\)/);
  assert.match(source,/\$e\.Current\.IsPassword/);
  assert.match(source,/privateField=\(\$c\.IsPassword/);
  assert.match(source,/\$nativeWinForms -and -not \$verifiedPlainEdit/);
  assert.match(source,/role=\$\(if\(\$verifiedPlainEdit -and -not \$privateField\)\{'Edit'\}/);
  assert.match(source,/focusable=\(\$c\.IsKeyboardFocusable -or/);
  assert.match(source,/if\(\$verifiedPlainEdit -and -not \$privateField -and \$null -eq \$value\)/);
  assert.match(winFormsEditInterop, /GetWindowThreadProcessId/);
  assert.match(winFormsEditInterop, /GetAncestor\(edit,2\)!=root/);
  assert.match(winFormsEditInterop, /GetClassName\(edit,cls,cls.Capacity\)/);
  assert.match(winFormsEditInterop, /reportedClass.StartsWith\("WindowsForms10.EDIT."/);
  assert.match(winFormsEditInterop, /\(style&0x20\)==0/);
  assert.match(winFormsEditInterop, /\(style&0x08000000\)==0/);
  assert.match(winFormsEditInterop, /GetWindowLong\(edit,-16\)&0x800\)==0/);
});

test('strict WinForms write is old-value CAS, same-process and foreground only',async()=>{
  const script=await captureAction({...scoped,action:'set_value',
    expected_value:'before',value:'new QA text'});
  assert.match(script,/Native guided action refused: target window is background/);
  assert.match(script,/Exact UI element identity changed before action/);
  assert.match(script,/Native text mutation refused for unverified WinForms edit/);
  assert.match(script,/if\(-not \$nativePlainEdit\)\{throw 'ValuePattern unavailable'\}/);
  const oldCheck=script.indexOf("$oldNativeText -cne 'before'");
  const foreground=script.indexOf("target window became background");
  const mutation=script.indexOf('::Write($editHandle,$h,[uint32]$rootPid');
  assert.match(script,/'before','new QA text'\)/);
  assert.ok(oldCheck>0 && foreground>oldCheck && mutation>foreground);
  assert.match(script,/Win32WMSetText/);
  assert.match(script,/RMWinFormsEdit]::Read/);
  assert.match(script,/value_matches_after=\$valueMatchesAfter/);
  assert.doesNotMatch(script,/SendKeys|SetCursorPos|mouse_event|Clipboard/);
  assert.match(script,/name=\$\(if\(\$used -eq 'Win32WMSetText'\)\{''\}/);
});

test('unscoped edits never inherit the WinForms native fallback',async()=>{
  const script=await captureAction({action:'set_value',name:'Search',
    role:'Pane',value:'test'});
  assert.match(script,/\$nativePlainEdit=\$false/);
  assert.match(script,/if\(\$found\.Current\.ClassName -match/);
  assert.match(script,/Native text mutation refused for unverified WinForms edit/);
  assert.match(script,/ValuePattern unavailable/);
  const editOnly=script.slice(script.indexOf(" 'set_value'{"),script.indexOf(" 'select'{"));
  assert.doesNotMatch(editOnly,/RMMouse|SendKeys|Clipboard/);
});

test('native Unicode text write is bounded and read-back text never returns in action JSON',async()=>{
  assert.match(winFormsEditInterop, /value.Length>256/);
  assert.match(winFormsEditInterop, /MsgNumber\(edit,0x000E/);
  assert.match(winFormsEditInterop, /MsgGet\(edit,0x000D/);
  assert.match(winFormsEditInterop, /MsgSet\(edit,0x000C/);
  assert.match(winFormsEditInterop, /400,out result/);
  assert.match(winFormsEditInterop, /value.Length>256/);
  const script=await captureAction({...scoped,action:'set_value',
    expected_value:"O'Connor",value:'Защищённый тест 你好'});
  assert.match(script,/O''Connor/);
  assert.match(script,/::Write\(\$editHandle,\$h,\[uint32\]\$rootPid/);
  assert.match(script,/'O''Connor','Защищённый тест 你好'\)/);
  assert.match(winFormsEditInterop,/string.Equals\(Read\(edit\),expected,StringComparison.Ordinal\)/);
  assert.match(script,/valueMatchesAfter=/);
  assert.doesNotMatch(script,/value_after=|readback_value=|text_after=/);
});

// Regression: ordinary UIA actions must not initialize a native helper they
// cannot use. Native candidates still require the same OS identity checks.
test('unscoped UIA writes do not carry the native WinForms compiler',async()=>{
  const script=await captureAction({action:'set_value',name:'Search',role:'Edit',value:'test'});
  assert.doesNotMatch(script,/public static class RMWinFormsEdit/);
  assert.match(script,/Native text mutation refused for unverified WinForms edit/);
});
test('WinForms compiler is invoked only for native candidates after root resolution',async()=>{
  let snapshot='';
  await uiSnapshot({window_title:'QA'},{runPowerShellFn:async source=>{
    snapshot=source;return {stdout:'{"nodes":[]}'};
  }});
  assert.match(snapshot,/function Initialize-RemcpWinFormsEdit/);
  assert.match(snapshot,/if\(\$nativeWinForms\)\{Initialize-RemcpWinFormsEdit/);
  assert.match(snapshot,/if\(\$script:remcpWinFormsEditBlocked\)\{throw\}/);
  const script=await captureAction({...scoped,action:'set_value',expected_value:'before',value:'after'});
  assert.match(script,/\$rid -eq 'win:42\.1769530' -and \$r -eq 'Pane'/);
  assert.match(script,/Initialize-RemcpWinFormsEdit/);
  assert.match(script,/if\(\$script:remcpWinFormsEditBlocked\)\{throw\}/);
  assert.match(script,/REMCP_WINDOWS_SOURCE_BLOCKED: WinForms helper compilation failed/);
});

test('native loader does not compile eagerly or retry a rejected helper', {
  skip:process.platform!=='win32',timeout:30000,
},async()=>{
  const {spawnSync}=await import('node:child_process');
  const {winFormsEditLoader}=await import('../src/extended/desktop-windows-winforms-edit.mjs');
  // Simulate a policy refusal at the compiler boundary; no compiler is invoked,
  // and no security software or system configuration is changed.
  const program=String.raw`
$ErrorActionPreference='Stop'
$script:attempts=0
function Add-Type {
 param([string]$TypeDefinition,[string]$ErrorAction)
 $script:attempts++
 throw 'simulated policy refusal'
}
`+winFormsEditLoader+String.raw`
if($script:attempts -ne 0){throw 'Unexpected eager compilation'}
for($i=0;$i -lt 2;$i++){
 $rejected=$false
 try{Initialize-RemcpWinFormsEdit}
 catch{
  if($_.Exception.Message -notmatch '^REMCP_WINDOWS_SOURCE_BLOCKED:'){throw}
  $rejected=$true
 }
 if(-not $rejected){throw 'Policy refusal was not terminal'}
}
if($script:attempts -ne 1 -or $script:remcpWinFormsEditLoaded -or -not $script:remcpWinFormsEditBlocked){
 throw 'Incorrect loader state after policy refusal'
}
'WINFORMS_POLICY_REFUSAL_OK'
`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',program],
    {encoding:'utf8',timeout:25000,windowsHide:true});
  assert.equal(result.error,undefined);
  assert.equal(result.status,0,result.stderr||result.stdout);
  assert.match(result.stdout,/WINFORMS_POLICY_REFUSAL_OK/);
});

test('native WinForms loader initializes reviewed helper on demand and refuses invalid handles', {
  skip:process.platform!=='win32',timeout:30000,
},async()=>{
  const {spawnSync}=await import('node:child_process');
  const {winFormsEditLoader}=await import('../src/extended/desktop-windows-winforms-edit.mjs');
  // Run the real reviewed helper once in an isolated PowerShell process.
  // No desktop input, security configuration changes or quarantine restoration.
  const program=String.raw`
$ErrorActionPreference='Stop'
`+winFormsEditLoader+String.raw`
if('RMWinFormsEdit' -as [type]){throw 'Unexpected eager native type'}
Initialize-RemcpWinFormsEdit
$type='RMWinFormsEdit' -as [type]
if(-not $type -or -not $script:remcpWinFormsEditLoaded -or $script:remcpWinFormsEditBlocked){throw 'Native helper unavailable'}
Initialize-RemcpWinFormsEdit
if(('RMWinFormsEdit' -as [type]) -ne $type){throw 'Native type changed'}
if([RMWinFormsEdit]::IsOrdinary([IntPtr]::Zero,[IntPtr]::Zero,[uint32]0,'WindowsForms10.EDIT.qa',$false)){throw 'Invalid native window accepted'}
if($null -ne [RMWinFormsEdit]::Read([IntPtr]::Zero)){throw 'Invalid native window read accepted'}
'WINFORMS_NATIVE_LOAD_OK'
`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',program],
    {encoding:'utf8',timeout:25000,windowsHide:true});
  assert.equal(result.error,undefined);
  assert.equal(result.status,0,result.stderr||result.stdout);
  assert.match(result.stdout,/WINFORMS_NATIVE_LOAD_OK/);
});
