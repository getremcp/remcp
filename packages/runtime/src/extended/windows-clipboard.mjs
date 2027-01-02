import { text } from '../util.mjs';
import { jsonResult, requireEnum, runPowerShell } from './common.mjs';

export function buildWindowsClipboardPowerShell(action, value = '') {
  // Set-Clipboard rejects an empty value in Windows PowerShell 5.1.
  // Clear the clipboard using the OS clipboard API instead of treating it as a write.
  if (action === 'clear' || value.length === 0) {
    return 'Add-Type -AssemblyName System.Windows.Forms;[System.Windows.Forms.Clipboard]::Clear()';
  }
  const encoded = Buffer.from(value, 'utf16le').toString('base64');
  return `$b=[Convert]::FromBase64String('${encoded}');Set-Clipboard -Value ([Text.Encoding]::Unicode.GetString($b))`;
}

export function buildWindowsClipboardReadPowerShell() {
  // Windows PowerShell writes redirected stdout in the OEM code page, which
  // corrupts non-ASCII clipboard text. Return UTF-8 bytes as base64 instead.
  return "$v=Get-Clipboard -Raw;if($null -eq $v){$v=''};[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($v))";
}

export function decodeWindowsClipboardRead(stdout = '') {
  const encoded = String(stdout).trim();
  if (!encoded) return '';
  return Buffer.from(encoded, 'base64').toString('utf8');
}

export async function clipboard(args = {}) {
  const action=requireEnum(args.action,'action',['read','write','clear']);
  if(action==='read'){
    const {stdout}=await runPowerShell(buildWindowsClipboardReadPowerShell(),{label:'clipboard read'});
    return text(decodeWindowsClipboardRead(stdout));
  }
  const value=action==='clear'?'':String(args.text??args.value??'');
  await runPowerShell(buildWindowsClipboardPowerShell(action, value),{label: action === 'clear' ? 'clipboard clear' : 'clipboard write'});
  return jsonResult({action,length:value.length});
}
