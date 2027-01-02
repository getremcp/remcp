import { text } from '../util.mjs';
import { windowsKeyboardSequence, keyboardShortcutFromArgs } from '../desktop-input-transaction.mjs';
import { escapePowerShellSingle, runPowerShell } from './common.mjs';
import { windowsPointerPrelude, submitPointer } from './windows-checked-pointer.mjs';

// The strict UIA action still performs its own fresh HWND, PID and foreground
// checks. Keep the privilege preflight separate from its semantic-only script.
export async function checkWindowsTarget(pid,run=runPowerShell) {
  if(!Number.isSafeInteger(pid)||pid<=0||pid>0xffffffff)throw new Error('Invalid Windows target PID');
  await submitPointer(windowsPointerPrelude()+"\nAssert-RemcpAccess ([RMMouse]::CheckTarget("+pid+"))",run,'target preflight');
}

const chords=new Map([
  ['^v',[17,86]],['^a',[17,65]],['{ENTER}',[13]],['{BACKSPACE}',[8]],['{HOME}',[36]],['{END}',[35]],
  ['{TAB}',[9]],['{ESC}',[27]],['{DELETE}',[46]],[' ',[32]],['{PGUP}',[33]],['{PGDN}',[34]],
  ['{LEFT}',[37]],['{UP}',[38]],['{RIGHT}',[39]],['{DOWN}',[40]],
]);

export async function keyboard(args = {},{runPowerShellFn=runPowerShell}={}) {
  const shortcut=keyboardShortcutFromArgs(args);
  const send=windowsKeyboardSequence(shortcut);
  const chord=chords.get(send);
  const guard=windowsPointerPrelude()+"\nAssert-RemcpAccess ([RMMouse]::CheckForeground())\n";
  if(chord){
    await submitPointer(guard+"if(-not [RMMouse]::SendKeyChord([int[]]@("+chord.join(',')+"))){throw 'Unconfirmed key delivery'}",runPowerShellFn,'keyboard');
    const result=text('Windows accepted the key input. Application effect unverified.');
    Object.assign(result.structuredContent,{action:'keyboard',input_accepted:true,application_effect_verified:false});
    return result;
  }
  await submitPointer(guard+
    "$w=New-Object -ComObject WScript.Shell;$w.SendKeys('"+escapePowerShellSingle(send)+"')",runPowerShellFn,'keyboard');
  return text('Keyboard request submitted. Delivery and application effect unverified.');
}

export async function typeTextKeys(value) {
  if(!value.length)return;
  if(value.length>4096)throw new Error('Windows key input exceeds 4096 UTF-16 units');
  const encoded=Buffer.from(value,'utf16le').toString('base64');
  await submitPointer(windowsPointerPrelude()+"\n"+
    "$value=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('"+encoded+"'))\n"+
    "Assert-RemcpAccess ([RMMouse]::CheckForeground())\n"+
    "if(-not [RMMouse]::SendUnicodeText($value)){throw 'Unconfirmed text delivery'}",runPowerShell,'type text');
  return {backend:'SendInput'};
}
