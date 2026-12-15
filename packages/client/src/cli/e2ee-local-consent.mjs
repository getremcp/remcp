// Local OS-owner-scoped TTY consent, not a hardware presence guarantee.
// The hosted relay cannot call the private socket directly; processes able to
// execute as this OS user are already within the owner's OS-vault trust boundary.
import process from 'node:process';
import {createInterface} from 'node:readline/promises';
import {requestLocalE2eeApproval} from './e2ee-local-approval.mjs';
import {validEnrollmentCode} from '../e2ee-enrollment-code.mjs';
import {configDir} from './env.mjs';
import {requireFilesPolicy} from './e2ee-files-policy.mjs';
import {requireDesktopPolicy,desktopScopeLabel,desktopToolsForScope} from './e2ee-desktop-policy.mjs';
import {requireTerminalPolicy,terminalPolicyDecision,TERMINAL_E2EE_TOOLS} from './e2ee-terminal-policy.mjs';
import {FILE_READ_TOOLS} from '../e2ee-file-read-policy.mjs';

export async function approveE2eeFromTerminal({code,interactive=Boolean(process.stdin.isTTY&&process.stdout.isTTY),
  ask,request=requestLocalE2eeApproval,directory=configDir,readPolicy=requireFilesPolicy,
  readDesktopPolicy=requireDesktopPolicy}={}){
  if(!interactive)throw new Error('Local interactive terminal required for encrypted browser enrollment');
  let reader=null;
  if(!ask){
    reader=createInterface({input:process.stdin,output:process.stdout,terminal:true});
    ask=question=>reader.question(question);
  }
  try{
    const pending=await request('pending');
    if(!Array.isArray(pending.requests)||!pending.requests.length)
      throw new Error('No pending browser requests. Start enrollment in the workspace first.');
    // A files request must never inherit a prompt intended for a different
    // pending browser. Resolve mixed requests separately.
    const filesRequested=pending.requests.some(request=>request?.permission==='files');
    const desktopRequested=pending.requests.some(request=>request?.permission==='desktop');
    const terminalRequested=pending.requests.some(request=>request?.permission==='terminal');
    if((filesRequested||desktopRequested||terminalRequested)&&pending.requests.length!==1)
      throw new Error('Multiple pending requests. Resolve them one at a time from the device.');
    let filesPolicy=null,desktopPolicy=null,terminalPolicy=null;
    if(filesRequested){
      // Root, mode and tools come only from the local owner policy.
      try{filesPolicy=await readPolicy({directory});}
      catch{throw new Error('Encrypted files policy is disabled or unavailable. Run remcp e2ee files-allow locally first.');}
      if(!filesPolicy?.enabled)throw new Error('Encrypted files policy is disabled. Run remcp e2ee files-allow locally first.');
    }
    if(desktopRequested){
      // Screen/input/clipboard scope comes only from the local owner policy.
      try{desktopPolicy=await readDesktopPolicy({directory});}
      catch{throw new Error('Encrypted desktop policy is disabled or unavailable. Run remcp e2ee desktop-allow locally first.');}
      if(!desktopPolicy?.enabled)throw new Error('Encrypted desktop policy is disabled. Run remcp e2ee desktop-allow locally first.');
    }
    if(terminalRequested){
      try{terminalPolicy=await requireTerminalPolicy({directory});}
      catch{throw new Error('Encrypted terminal policy is disabled or unavailable. Run remcp e2ee terminal-allow locally first.');}
      if(!terminalPolicy?.enabled)throw new Error('Encrypted terminal policy is disabled. Run remcp e2ee terminal-allow locally first.');
      const decision=await terminalPolicyDecision(pending.requests[0]?.fingerprint,{directory});
      if(decision?.denied===true||decision?.enabled===false)
        throw new Error('This browser fingerprint is revoked for encrypted terminal access.');
    }
    const value=typeof code==='string'?code.trim().toUpperCase():
      String(await ask('Enter the four-part hexadecimal code shown in your browser: ')).trim().toUpperCase();
    if(!validEnrollmentCode(value))throw new Error('Verification code is invalid');
    const question=filesPolicy
      ? 'Allow read-only files ONLY in '+filesPolicy.root+' (mode '+filesPolicy.mode+', tools '+
        FILE_READ_TOOLS.join(', ')+')? Type APPROVE: '
      : desktopPolicy
        ? 'Allow encrypted desktop control with this device-selected scope: '+
          desktopScopeLabel(desktopPolicy.scope)+' (tools '+desktopToolsForScope(desktopPolicy.scope).join(', ')+
          ')? Type APPROVE: '
      : terminalPolicy
        ? 'Allow encrypted terminal commands on this computer (tools '+
          TERMINAL_E2EE_TOOLS.join(', ')+')? Type APPROVE: '
        : 'Approve ONLY read-only get_system_info? Type APPROVE: ';
    const confirm=String(await ask(question)).trim();
    if(confirm!=='APPROVE')throw new Error('Enrollment was not approved');
    const result=await request('approve',{code:value});
    if(result?.ok!==true)throw new Error('Enrollment could not be approved. Retry with a fresh request.');
    if(desktopPolicy)return {approved:true,mode:'control',
      tools:[...desktopToolsForScope(desktopPolicy.scope)],scope:{...desktopPolicy.scope}};
    if(terminalPolicy)return {approved:true,mode:'control',tools:[...TERMINAL_E2EE_TOOLS]};
    return filesPolicy?{approved:true,mode:filesPolicy.mode,tools:[...FILE_READ_TOOLS]}:
      {approved:true,mode:'read',tools:['get_system_info']};
  }finally{reader?.close();}
}
