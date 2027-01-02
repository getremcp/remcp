import { windowsInteropLoad } from './windows-interop.mjs';

const blocked='REMCP_POINTER_BLOCKED';
const unknown='REMCP_POINTER_OUTCOME_UNKNOWN';

// A fallback is permitted by a positive pre-dispatch observation, never by
// parsing an exception's diagnostic text. External stderr can be arbitrary.
class InputDeliveryError extends Error {}
class NoInputTargetError extends Error {}
export function isTerminalPointerError(error) { return error instanceof InputDeliveryError; }
export function noInputTargetError() { return new NoInputTargetError('UI element not found'); }
export function isNoInputTarget(error) { return error instanceof NoInputTargetError; }
// Bounded diagnostics describe only an observed failure, never an inferred
// privilege state. SendInput does not expose whether UIPI caused rejection.
const pointerBlockDetails = new Map([
  ['higher_integrity','Target integrity exceeds the runtime token. Windows UIPI restricts input.'],
  ['desktop_unavailable','Active default console desktop could not be verified.'],
  ['target_unverified','Could not verify the target session and integrity.'],
  ['cursor_clipped','Windows restricts the cursor to an area that excludes the target. Ask the local user to release pointer capture.'],
  ['cursor_move_refused','Windows rejected cursor movement. Verify that the ordinary signed-in desktop is active and unlocked.'],
  ['cursor_position_unverified','Windows did not report the requested cursor position. Check cursor clipping, movement and the active desktop.'],
  ['button_event_refused','Windows did not accept the button event. An ordinary agent cannot send input to higher-integrity applications; other causes are possible.'],
  ['click_events_refused','Windows did not accept the click events. An ordinary agent cannot send input to higher-integrity applications; other causes are possible.'],
  ['wheel_event_refused','Windows did not accept the wheel event. An ordinary agent cannot send input to higher-integrity applications; other causes are possible.'],
  ['target_changed','The window at the requested position changed or lost foreground focus. Refresh the target before taking another action.'],
]);
export function isPointerBlockReason(reason) { return pointerBlockDetails.has(reason); }
export function blockedPointerError(reason) {
  const detail=pointerBlockDetails.get(reason);
  return new InputDeliveryError(blocked+': '+(detail?reason+' — '+detail:'Windows refused input or cursor verification; inspect the target.'));
}
export function uncertainPointerError() {
  return new InputDeliveryError(unknown+': Input delivery was not confirmed. Inspect the target; do not repeat automatically.');
}
// JSON.parse alone silently accepts repeated keys. An ambiguous reply must
// never become a positive pre-dispatch observation authorizing a fallback.
// Parse valid JSON first, then compare decoded keys in the top-level object.
export function parseUniquePointerReceipt(raw) {
  const receipt=JSON.parse(raw);
  if(!receipt||typeof receipt!=='object'||Array.isArray(receipt))throw uncertainPointerError();
  const keys=new Set();
  let depth=0;
  for(let i=0;i<raw.length;i++){
    const c=raw[i];
    if(c==='"'){
      const start=i;
      for(i++;i<raw.length&&raw[i]!=='"';i++)if(raw[i]==='\\')i++;
      if(depth===1){
        let next=i+1;
        while(/[\t\n\r ]/.test(raw[next]??''))next++;
        if(raw[next]===':'){
          const key=JSON.parse(raw.slice(start,i+1));
          if(keys.has(key))throw uncertainPointerError();
          keys.add(key);
        }
      }
    }else if(c==='{'||c==='[')depth++;
    else if(c==='}'||c===']')depth--;
  }
  if(keys.size!==Object.keys(receipt).length)throw uncertainPointerError();
  return receipt;
}
export function windowsPointerPrelude() {
  return [windowsInteropLoad('pointer'),windowsInteropLoad('cursor'),'Add-Type -AssemblyName System.Windows.Forms',pointerChecks].join('\n');
}

// Use the existing reviewed Windows APIs within the caller's interactive session.
// SendInput acknowledges insertion, NOT a change to the application's settings.
export const pointerChecks = String.raw`
$ErrorActionPreference='Stop'
$script:remcpMouseTouched=$false
$script:remcpPointerFailureStatus=$null
$script:remcpPointerFailureReason=$null
function Stop-RemcpPointer([string]$reason,[string]$code) {
 if($script:remcpMouseTouched){$script:remcpPointerFailureStatus='REMCP_POINTER_OUTCOME_UNKNOWN';throw ('REMCP_POINTER_OUTCOME_UNKNOWN: '+$reason+'. Inspect the target; do not repeat automatically.')}
 $script:remcpPointerFailureStatus='REMCP_POINTER_BLOCKED'
 $script:remcpPointerFailureReason=$code
 throw ('REMCP_POINTER_BLOCKED: '+$reason+'. No button/wheel input was confirmed.')
}
function Assert-RemcpAccess([string]$reason) {
 if($reason){Stop-RemcpPointer 'Windows target access denied' $reason}
}
function Get-RemcpCursorClip {
 return [System.Windows.Forms.Cursor]::Clip
}
function Assert-RemcpCursorRange([int]$x,[int]$y) {
 $clip=Get-RemcpCursorClip
 if($clip.Width -lt 1 -or $clip.Height -lt 1){Stop-RemcpPointer 'Cursor bounds unavailable' 'cursor_position_unverified'}
 if(-not $clip.Contains($x,$y)){Stop-RemcpPointer 'Point outside the current cursor bounds' 'cursor_clipped'}
}
function Restore-RemcpCursor($before,[int]$x,[int]$y) {
 # Never pull the pointer back after another actor moved it or the desktop switched.
 if(-not [RMMouse]::InteractiveDesktop() -or -not [RMMouse]::CursorAt($x,$y)){return $false}
 if(-not (Get-RemcpCursorClip).Contains([int]$before.X,[int]$before.Y)){return $false}
 if([RMMouse]::CheckPoint($before.X,$before.Y)){return $false}
 if(-not [RMMouse]::SetCursorPos($before.X,$before.Y)){return $false}
 return [RMMouse]::CursorAt($before.X,$before.Y)
}
function Assert-RemcpPosition([int]$x,[int]$y) {
 $p=New-Object RMCursor+POINT
 if(-not [RMCursor]::GetCursorPos([ref]$p) -or $p.X -ne $x -or $p.Y -ne $y){
  Stop-RemcpPointer 'Requested cursor position could not be verified' 'cursor_position_unverified'
 }
}
function Assert-RemcpWindow([int]$x,[int]$y,[string]$expected) {
 if($script:remcpBoundWindow){
  $observation=[RMMouse]::BoundPointObservation($x,$y,$script:remcpBoundWindow)
  if($null -eq $observation -or $observation.Length -ne 2){Stop-RemcpPointer 'Window unavailable' 'target_unverified'}
  Assert-RemcpAccess $observation[1]
  $id=$observation[0]
 }else{$id=[RMMouse]::PointIdentity($x,$y)}
 if(-not $id){Stop-RemcpPointer 'Window unavailable' 'target_unverified'}
 if($expected -and $id -cne $expected){Stop-RemcpPointer 'Pointer target changed' 'target_changed'}
 return $id
}
function Assert-RemcpDispatch {
 Assert-RemcpAccess ([RMMouse]::CheckCursor())
 if($script:remcpPointId){
  $null=Assert-RemcpWindow $script:remcpX $script:remcpY $script:remcpPointId
  if(-not [RMMouse]::CursorAt($script:remcpX,$script:remcpY)){
   Stop-RemcpPointer 'Cursor moved before dispatch' 'cursor_position_unverified'
  }
 }
}
function Move-RemcpPointer([int]$x,[int]$y,[string]$expected='') {
 Assert-RemcpAccess ([RMMouse]::CheckPoint($x,$y))
 Assert-RemcpCursorRange $x $y
 $script:remcpPointId=Assert-RemcpWindow $x $y $expected
 $script:remcpX=$x
 $script:remcpY=$y
 if(-not [RMMouse]::SetCursorPos($x,$y)){Stop-RemcpPointer 'Windows refused the cursor move' 'cursor_move_refused'}
 Assert-RemcpPosition $x $y
}
function Send-RemcpButton([uint32]$flag) {
 if($flag -in 2,8,32){Assert-RemcpDispatch}
 if(-not [RMMouse]::SendMouseFlag($flag,0)){Stop-RemcpPointer 'Windows did not accept the button event' 'button_event_refused'}
 $script:remcpMouseTouched=$true
}
function Send-RemcpClick([uint32]$down,[uint32]$up) {
 Assert-RemcpDispatch
 $sent=[RMMouse]::SendMouseClickCount($down,$up)
 if($sent -gt 0){$script:remcpMouseTouched=$true}
 if($sent -ne 2){Stop-RemcpPointer 'Windows did not confirm both click events' 'click_events_refused'}
}
function Send-RemcpWheel([bool]$horizontal,[int]$delta) {
 Assert-RemcpDispatch
 if(-not [RMMouse]::SendDesktopWheel($horizontal,$delta)){Stop-RemcpPointer 'Windows did not accept the wheel event' 'wheel_event_refused'}
 $script:remcpMouseTouched=$true
}
`;

export function coordinate(value,name) {
  if(value==null||!Number.isFinite(Number(value))||Math.trunc(value)<-2147483648||Math.trunc(value)>2147483647)
    throw new Error(name+' must be a finite Windows coordinate');
  return Math.trunc(value);
}
function bindWindow(target) {
  if(target===undefined)return '';
  if(typeof target!=='string'||!/^[1-9][0-9]{0,9}:[1-9][0-9]{0,18}$/.test(target)||
     Number(target.split(':')[0])>4294967295||BigInt(target.split(':')[1])>9223372036854775807n)
    throw new Error('windows_target must be a decimal PID:HWND');
  return "$script:remcpBoundWindow='"+target+"'\n";
}
export function pointerBody(action, flags, x, y, target) {
  if(target!==undefined&&(!['click','double_click','right_click'].includes(action)||x==null||y==null))
    throw new Error('windows_target requires a coordinate click');
  let move='';
  if(x!=null||y!=null||action==='move') move=`Move-RemcpPointer ${coordinate(x,'x')} ${coordinate(y,'y')}`;
  if(action==='move')return move;
  if(action==='down'||action==='up')return [move,`Send-RemcpButton ${flags[action]}`].join('\n');
  const click=`Send-RemcpClick ${flags.down} ${flags.up}`;
  return bindWindow(target)+(action==='double_click'?[move,click,'Start-Sleep -Milliseconds 70',move.replace('Move-RemcpPointer','Assert-RemcpPosition'),click].join('\n'):[move,click].join('\n'));
}
export function dragBody(f,args,hold,delay) {
  const x=coordinate(args.from_x,'from_x'),y=coordinate(args.from_y,'from_y');
  const endX=coordinate(args.to_x,'to_x'),endY=coordinate(args.to_y,'to_y');
  const bind=bindWindow(args.windows_target);
  const checkEnd=bind?`$script:remcpBoundEnd=Assert-RemcpWindow ${endX} ${endY} ''\n`:'';
  const endExpectation=bind?' $script:remcpBoundEnd':'';
  return `${bind}${checkEnd}Assert-RemcpCursorRange ${endX} ${endY}
Move-RemcpPointer ${x} ${y}
Send-RemcpButton ${f.down}
try {
 Start-Sleep -Milliseconds ${hold}
 Move-RemcpPointer ${endX} ${endY}${endExpectation}
 Start-Sleep -Milliseconds ${delay}
 Assert-RemcpPosition ${endX} ${endY}
 Assert-RemcpDispatch
} finally {
 Send-RemcpButton ${f.up}
}`;
}

export async function submitPointer(script,run,label) {
  let stdout;
  try {
    ({stdout}=await run("try {\n"+script+"\n'REMCP_POINTER_ACCEPTED'\n} catch {\n"+
      "if($script:remcpPointerFailureStatus -eq 'REMCP_POINTER_BLOCKED'){if($script:remcpPointerFailureReason){'REMCP_POINTER_BLOCKED:'+$script:remcpPointerFailureReason}else{'REMCP_POINTER_BLOCKED'}}else{'REMCP_POINTER_OUTCOME_UNKNOWN'}\n}",{label}));
  } catch {
    // A nonzero process exit or timeout is not a trusted acknowledgement.
    throw uncertainPointerError();
  }
  const receipt=String(stdout??'').trim();
  if(receipt===blocked)throw blockedPointerError();
  const reason=receipt.startsWith(blocked+':')?receipt.slice(blocked.length+1):null;
  if(isPointerBlockReason(reason))throw blockedPointerError(reason);
  if(receipt!=='REMCP_POINTER_ACCEPTED')throw uncertainPointerError();
}
