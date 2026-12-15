// First enrollment is confirmed on the owner's desktop, never by a relay reply.
// Files is a special case: an unknown browser still needs ONE visible Allow,
// while a browser remembered by the local files policy can reconnect silently.
// The local policy, never the browser or relay, supplies root/mode/tools.
import {spawn} from 'node:child_process';
import {constants} from 'node:fs';
import {access} from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import {manageE2eePeer} from './e2ee-identity.mjs';
import {validEnrollmentCode,ENROLL_TTL_MS} from '../e2ee-enrollment-code.mjs';
import {autoApproveDecision} from './e2ee-auto-approve.mjs';
import {requireFilesPolicy,filesPolicyDecision,rememberFilesBrowser} from './e2ee-files-policy.mjs';
import {
  desktopScopeLabel,desktopToolsForScope,readDesktopPolicy,rememberDesktopBrowser,
  desktopPolicyDecision,setDesktopPolicy,DESKTOP_FULL_SCOPE,
} from './e2ee-desktop-policy.mjs';
import {FILE_READ_TOOLS,isFileReadMode,validFileReadRoot} from '../e2ee-file-read-policy.mjs';
import {WINDOWS_FILE_MODE,WINDOWS_FILE_TOOLS,rootValid as windowsRootValid} from './windows-file-read/contract.mjs';
import {requireWindowsFilesPolicy,windowsFilesPolicyDecision,rememberWindowsFilesBrowser} from './windows-file-read/files-policy.mjs';
import {
  TERMINAL_E2EE_TOOLS,requireTerminalPolicy,terminalPolicyDecision,rememberTerminalBrowser,
} from './e2ee-terminal-policy.mjs';

export const DESKTOP_E2EE_TOOLS=desktopToolsForScope(DESKTOP_FULL_SCOPE);

export const AI_DESKTOP_E2EE_TOOLS=Object.freeze([...DESKTOP_E2EE_TOOLS,
  'computer_snapshot','computer_action','list_windows','window_action','launch_app',
  'ui_snapshot','ui_find','ui_action','type_text','keyboard','pointer','drag_drop','scroll',
  'wait_for_ui','clipboard','display_inventory','screenshot_region','take_screenshot']);

// Shared fixed-binary native prompt. The message is data; no shell or PATH
// lookup is used and the default action is always Decline/No.
async function nativePrompt(message,{platform=process.platform,environment=process.env,signal,
  spawnChild=spawn,allowLabel='Allow',title='ReMCP encrypted connection',
  canExecute=async binary=>{try{await access(binary,constants.X_OK);return true;}catch{return false;}},
}={}){
  let executable,args,input='';
  if(platform==='darwin'){
    executable='/usr/bin/osascript';args=['-',title,message,allowLabel];
    input='on run argv\ntry\ndisplay dialog (item 2 of argv) with title (item 1 of argv) buttons {"Decline", item 3 of argv} default button "Decline" cancel button "Decline" giving up after 120\nif gave up of result then return "denied"\nreturn "approved"\non error\nreturn "denied"\nend try\nend run\n';
  }else if(platform==='linux'){
    // GNOME and KDE do not share a guaranteed installed dialog helper.
    // Check only fixed system binaries: never execute a shell or PATH lookup.
    if(await canExecute('/usr/bin/zenity')){
      executable='/usr/bin/zenity';args=['--question','--no-markup','--title='+title,
        '--text='+message,'--ok-label='+allowLabel,'--cancel-label=Decline','--default-cancel','--timeout=120','--width=430'];
    }else if(await canExecute('/usr/bin/kdialog')){
      executable='/usr/bin/kdialog';args=['--title',title,'--yesno',message,
        '--yes-label',allowLabel,'--no-label','Decline'];
    }else return false; // Headless desktop: explicit owner-local CLI remains available.
  }else if(platform==='win32'){
    executable=path.win32.join(environment.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    // The script is fixed; the message is data read through private stdin.
    args=['-NoLogo','-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop'; Add-Type -AssemblyName PresentationFramework; "+
      "$m=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())); "+
      "$r=[Windows.MessageBox]::Show($m,'ReMCP encrypted connection','YesNo','Question','No'); "+
      "if($r -eq 'Yes'){[Console]::Out.Write('approved')}else{exit 1}"];
    input=Buffer.from(message).toString('base64');
  }else return Promise.resolve(false);
  return new Promise(resolve=>{
    if(signal?.aborted){resolve(false);return;}
    let child,output='',finished=false;
    const finish=value=>{
      if(finished)return;finished=true;clearTimeout(timer);
      signal?.removeEventListener('abort',cancel);resolve(value);
    };
    const cancel=()=>{try{child?.kill();}catch{}finish(false);};
    const timer=setTimeout(cancel,Math.min(120_000,ENROLL_TTL_MS));
    try{
      child=spawnChild(executable,args,{env:environment,stdio:['pipe','pipe','pipe'],windowsHide:true});
      child.stdin.on('error',()=>{});child.stdin.end(input);
      child.stderr.resume();
      child.stdout.on('data',part=>{output+=part;if(output.length>64)cancel();});
      child.once('error',()=>finish(false));
      child.once('close',exit=>finish(exit===0&&(platform==='linux'||output.trim()==='approved')));
      signal?.addEventListener('abort',cancel,{once:true});
    }catch{finish(false);}
  });
}

export async function nativeEnrollmentDialog(code,{platform=process.platform,environment=process.env,
  signal,spawnChild=spawn,desktop=false,assistant=false,comparison=false,
  canExecute=async binary=>{try{await access(binary,constants.X_OK);return true;}catch{return false;}},
}={}){
  if(!validEnrollmentCode(code))return Promise.reject(new Error('Invalid enrollment code'));
  const permission=assistant?'Allow an AI client to read the screen and operate applications using mouse, keyboard and clipboard':desktop?'View screen, use mouse and keyboard, and transfer clipboard text':
    'Read basic system information only';
  const target=assistant?'AI desktop client':'browser',allowLabel=comparison?'Codes match':assistant?'Allow AI client':'Allow browser';
  const message=comparison?'Connect your AI client securely to ReMCP?\n\nCompare this code with the ReMCP window on the paired device:\n'+code+'\n\nThis request allows the AI client to read the screen and operate applications using mouse, keyboard and clipboard. No direct terminal or file API is granted.\n\nApprove on the paired device only if the codes match, then confirm here.\nDecline if you did not request this.':'Allow this '+target+' to connect securely to ReMCP?\n\nCompare this code with the '+target+':\n'+
    code+'\n\n'+permission+'.\nNo direct terminal or file API is granted.\nDecline if you did not request this.';
  return nativePrompt(message,{platform,environment,signal,spawnChild,allowLabel,canExecute});
}

// Files never uses a typed code. The first browser is approved by one visible
// dialog that shows the device-policy root/mode/tools and the browser key.
export async function nativeFilesEnrollmentDialog({fingerprint,root,mode,tools=FILE_READ_TOOLS,label},
{platform=process.platform,environment=process.env,signal,spawnChild=spawn,
  isRootValid=validFileReadRoot,
  canExecute=async binary=>{try{await access(binary,constants.X_OK);return true;}catch{return false;}},
}={}){
  // Confined read-only file scopes for supported platforms. No fallback to
  // another OS dialog or TLS.
  const windows=platform==='win32';
  const expectedTools=windows?WINDOWS_FILE_TOOLS:FILE_READ_TOOLS;
  const rootOk=windows?windowsRootValid(root):isRootValid(root);
  const modeOk=windows?mode===WINDOWS_FILE_MODE:isFileReadMode(mode);
  if(!['linux','darwin','win32'].includes(platform)||!/^[a-f0-9]{64}$/.test(fingerprint)||!rootOk||
      !modeOk||!Array.isArray(tools)||tools.length!==expectedTools.length||
      new Set(tools).size!==tools.length||!expectedTools.every(name=>tools.includes(name)))return false;
  const message='Allow this browser to read files on this computer?\n\nBrowser key (SHA-256):\n'+
    fingerprint+'\n\n'+(label?'Browser: '+label+'\n\n':'')+'Device-selected root:\n'+root+
    '\n\nMode: '+mode+'\nRead-only tools:\n'+expectedTools.join(', ')+
    '\n\nThe paired device chose this root, mode and tool scope. The browser and ReMCP relay cannot change it. This grants no writes, terminal, or TLS fallback.\nAllow only if you started this request.';
  return nativePrompt(message,{platform,environment,signal,spawnChild,allowLabel:'Allow files',canExecute});
}

// Encrypted terminal is a separate explicit device-local policy. The browser
// still sees one visible Allow for a new browser key; remembered keys reuse it.
export async function nativeTerminalEnrollmentDialog({fingerprint,label},
{platform=process.platform,environment=process.env,signal,spawnChild=spawn,
 canExecute=async binary=>{try{await access(binary,constants.X_OK);return true;}catch{return false;}},
}={}){
 if(!/^[a-f0-9]{64}$/.test(fingerprint))return false;
 const message='Allow this browser to use the encrypted terminal on this computer?\n\nBrowser key (SHA-256):\n'+
  fingerprint+'\n\n'+(label?'Browser: '+label+'\n\n':'')+'Device-selected tools:\n'+TERMINAL_E2EE_TOOLS.join(', ')+
  '\n\nThis permits starting commands and reading or stopping their output as the local user of this computer. It grants no OS sandbox, interactive PTY, file API or write API beyond what those commands can do themselves. Stop and the paired-device policy remain enforced.\nAllow only if you started this request.';
 return nativePrompt(message,{platform,environment,signal,spawnChild,allowLabel:'Allow terminal',canExecute});
}

// Desktop control never uses a typed code when the owner enabled a device-local
// policy. The first unknown browser still needs ONE visible Allow that shows the
// device-selected scope; a remembered browser reconnects without another dialog.
export async function nativeDesktopEnrollmentDialog({fingerprint,scope,label},
{platform=process.platform,environment=process.env,signal,spawnChild=spawn,
  canExecute=async binary=>{try{await access(binary,constants.X_OK);return true;}catch{return false;}},
}={}){
  if(!/^[a-f0-9]{64}$/.test(fingerprint))return false;
  let description;
  try{description=desktopScopeLabel(scope);}catch{return false;}
  const message='Allow this browser to connect to this computer?\n\nBrowser key (SHA-256):\n'+
    fingerprint+'\n\n'+(label?'Browser: '+label+'\n\n':'')+'Device-selected scope:\n'+description+
    '\n\nThis computer chose the scope. The browser and ReMCP relay cannot widen it. '+
    'A live screen session still starts only from an explicit Connect, and Stop stays available.\n'+
    'Allow only if you started this request.';
  return nativePrompt(message,{platform,environment,signal,spawnChild,allowLabel:'Allow desktop',canExecute});
}


export function startNativeE2eeEnrollment({endpoint,config,directory,
  confirm=nativeEnrollmentDialog,filesConfirm=nativeFilesEnrollmentDialog,
  desktopConfirm=nativeDesktopEnrollmentDialog,terminalConfirm=nativeTerminalEnrollmentDialog,
  grant=manageE2eePeer,autoApprove=autoApproveDecision,platform=process.platform,
  filesPolicy=requireFilesPolicy,filesDecision=filesPolicyDecision,
  rememberFiles=rememberFilesBrowser,
  windowsPolicy=requireWindowsFilesPolicy,windowsDecision=windowsFilesPolicyDecision,
  rememberWindowsFiles=rememberWindowsFilesBrowser,windowsStorage,
  terminalPolicy=requireTerminalPolicy,terminalDecision=terminalPolicyDecision,
  rememberTerminal=rememberTerminalBrowser,
  desktopPolicy=readDesktopPolicy,desktopDecision=desktopPolicyDecision,
  rememberDesktop=rememberDesktopBrowser,writeDesktopPolicy=setDesktopPolicy}={}){
  let active=null,activeCode=null,closed=false;
  endpoint.setEnrollmentCancelHandler(code=>{
    if(activeCode===code)active?.abort();
  });
  endpoint.setEnrollmentHandler(async({intent,code})=>{
    // One visible request at a time. Never queue invisible approvals.
    if(closed||active){endpoint.rejectEnrollment(code);return;}
    const controller=new AbortController();active=controller;activeCode=code;
    const timer=setTimeout(()=>controller.abort(),Math.max(1,intent.createdAt+ENROLL_TTL_MS-Date.now()));
    try{
      if(intent.permission==='terminal'){
        // The device-local terminal policy is the sole authority for the tool
        // scope. It never shares a grant with desktop, files or AI clients.
        let policy;
        try{policy=await terminalPolicy({directory});}catch{return;}
        if(!policy?.configured||!policy.enabled)return;
        let decision;
        try{decision=await terminalDecision(intent.fingerprint,{directory});}catch{return;}
        if(!decision||decision.enabled===false||decision.denied===true||
            decision.reason==='policy_unavailable'||decision.reason==='disabled'||
            decision.reason==='invalid_fingerprint'||decision.reason==='denied')return;
        const persist=(selected,{automatic=false,remembered=false}={})=>endpoint.approveEnrollment(code,async(request,approval)=>{
          if(automatic){
            let latest,verdict;
            try{latest=await terminalPolicy({directory});verdict=await terminalDecision(intent.fingerprint,{directory});}
            catch{return;}
            if(!latest?.enabled||latest.tools.join(',')!==TERMINAL_E2EE_TOOLS.join(',')||
                verdict?.denied===true||(remembered&&verdict?.allowed!==true))return;
            selected=latest;
          }
          return grant(config,'trust',{
            fingerprint:request.fingerprint,'public-key':request.publicKey,
            mode:'control',tools:TERMINAL_E2EE_TOOLS.join(','),
            label:'Browser terminal (local policy)',
          },{directory,expectedDeviceKey:request.devicePublicKey,
            ...(remembered?{requireTerminalPolicyAutoApproval:true}:{requireTerminalPolicyScope:true}),
            ...approval});
        });
        if(decision.allowed===true&&policy.rememberBrowser){
          await persist(policy,{automatic:true,remembered:true});
          return;
        }
        const auto=autoApprove(intent.fingerprint);
        if(auto===true||auto?.enabled===true){
          await persist(policy,{automatic:true});
          return;
        }
        if(!await terminalConfirm({fingerprint:intent.fingerprint,label:'Terminal browser'},
          {signal:controller.signal,platform})||controller.signal.aborted||closed)return;
        let current;
        try{current=await terminalPolicy({directory});}catch{return;}
        if(!current?.enabled||current.tools.join(',')!==TERMINAL_E2EE_TOOLS.join(','))return;
        await persist(current);
        if(current.rememberBrowser){try{await rememberTerminal(intent.fingerprint,{directory});}catch{}}
        return;
      }
      if(intent.permission==='files'&&platform==='win32'){
        // Windows uses the dedicated NTFS provider and its own device-local
        // Windows files policy. The browser still gets one visible local Allow
        // for an unknown key; remembered keys require no further dialog.
        let policy;
        try{policy=await windowsPolicy({directory});}catch{return;}
        if(!policy?.configured||!policy.enabled)return;
        let decision;
        try{decision=await windowsDecision(intent.fingerprint,{directory});}catch{return;}
        if(!decision||decision.enabled===false||decision.denied===true||
            decision.reason==='policy_unavailable'||decision.reason==='disabled'||
            decision.reason==='invalid_fingerprint'||decision.reason==='denied')return;
        const persist=async(selected,automatic=false)=>{
          if(automatic){
            let latest,verdict;
            try{latest=await windowsPolicy({directory});verdict=await windowsDecision(intent.fingerprint,{directory});}
            catch{return;}
            if(!latest?.enabled||verdict?.allowed!==true||latest.root!==selected.root||latest.rootIdentity!==selected.rootIdentity)return;
          }
          await endpoint.approveEnrollment(code,async(request,approval)=>{
            const storage=windowsStorage?await windowsStorage(config,{create:true})
              :await (await import('./windows-file-read/local-storage.mjs')).localWindowsFileStorage(config,{create:true});
            try{
              await storage.approve({root:selected.root,clientPublicKey:request.publicKey,
                clientFingerprint:request.fingerprint,signal:approval.signal});
            }finally{try{storage.close?.();}catch{}}
          });
        };
        if(decision.allowed===true&&policy.rememberBrowser){
          await persist(policy,true);
          return;
        }
        if(!await filesConfirm({fingerprint:intent.fingerprint,root:policy.root,mode:policy.mode,
          tools:policy.tools,label:'Files workspace browser'},{signal:controller.signal,platform})||controller.signal.aborted||closed)return;
        let current;
        try{current=await windowsPolicy({directory});}catch{return;}
        if(!current?.enabled||current.root!==policy.root||current.mode!==WINDOWS_FILE_MODE||
            current.rootIdentity!==policy.rootIdentity)return;
        await persist(current);
        if(current.rememberBrowser){try{await rememberWindowsFiles(intent.fingerprint,{directory});}catch{}}
        return;
      }
      if(intent.permission==='files'){
        // The device-local files policy is the only source of a files scope.
        if(!['linux','darwin'].includes(platform))return;
        let policy;
        try{policy=await filesPolicy({directory});}catch{return;}
        if(!policy?.configured||!policy.enabled)return;
        let decision;
        try{decision=await filesDecision(intent.fingerprint,{directory});}catch{return;}
        // A policy that vanished or changed its root between the two reads is
        // not an approvable scope. Only an allowlisted/denied browser reaches
        // the visible dialog; unknown keys are explicitly approved below.
        if(!decision||decision.enabled===false||decision.denied===true||
            decision.reason==='policy_unavailable'||decision.reason==='disabled'||
            decision.reason==='invalid_fingerprint'||decision.reason==='denied')return;
        const persist=(selected,automatic=false)=>endpoint.approveEnrollment(code,(request,approval)=>grant(config,'trust',{
          fingerprint:request.fingerprint,'public-key':request.publicKey,
          mode:selected.mode,root:selected.root,tools:FILE_READ_TOOLS.join(','),
          label:'Browser files (local approval)',
        },{directory,expectedDeviceKey:request.devicePublicKey,
          expectedFileRootIdentity:selected.rootIdentity,
          ...(automatic?{requireFilesAutoApproval:true}:{}),...approval}));
        // A remembered, non-denied browser reconnects without another dialog.
        // The policy must explicitly opt in; allowlist membership alone is not
        // enough. Unknown keys never reach this branch.
        if(decision?.allowed===true&&policy.rememberBrowser){
          await persist(policy,true);
          return;
        }
        if(!await filesConfirm({fingerprint:intent.fingerprint,root:policy.root,mode:policy.mode,
          tools:policy.tools,label:'Files workspace browser'},{signal:controller.signal,platform})||controller.signal.aborted||closed)return;
        // Re-read after the visible dialog. A concurrent files-off or scope
        // change must not inherit the earlier prompt's authority.
        let current;
        try{current=await filesPolicy({directory});}catch{return;}
        if(!current?.enabled||current.root!==policy.root||current.mode!==policy.mode||
            current.rootIdentity!==policy.rootIdentity||
            !FILE_READ_TOOLS.every(name=>current.tools.includes(name)))return;
        await persist(current);
        // Remember only after the owner-visible grant has been persisted.
        if(current.rememberBrowser){try{await rememberFiles(intent.fingerprint,{directory});}catch{}}
        return;
      }
      const desktopRequested=intent.permission==='desktop';
      let desktopPolicyConfigured=false;
      if(desktopRequested){
        // A device-local desktop policy can replace the per-browser comparison
        // dialog for the owner's own browsers. It never applies to AI clients.
        let policy;
        try{policy=await desktopPolicy({directory});}
        catch{
          // A malformed or unreadable policy must not fall back to the wider
          // per-browser desktop dialog; the owner repairs it locally.
          return;
        }
        desktopPolicyConfigured=policy?.configured===true;
        if(policy?.configured&&policy.enabled){
          let decision;
          try{decision=await desktopDecision(intent.fingerprint,{directory});}catch{return;}
          if(!decision||decision.enabled===false||decision.denied===true||
              decision.reason==='policy_unavailable'||decision.reason==='disabled'||
              decision.reason==='invalid_fingerprint'||decision.reason==='denied')return;
          const persist=(selected,{remembered=false,automatic=false}={})=>endpoint.approveEnrollment(code,(request,approval)=>grant(config,'trust',{
            fingerprint:request.fingerprint,'public-key':request.publicKey,
            mode:'control',tools:desktopToolsForScope(selected.scope).join(','),
            label:'Browser desktop (local policy)',
          },{directory,expectedDeviceKey:request.devicePublicKey,
            desktopScope:{input:selected.scope.input===true,clipboard:selected.scope.clipboard===true},
            ...(remembered?{requireDesktopPolicyAutoApproval:true}:{requireDesktopPolicyScope:true}),
            ...(automatic?{requireDesktopPolicyScope:true}:{}),...approval}));
          // A remembered, non-denied browser reconnects without another dialog.
          // The policy must explicitly opt in; allowlist membership alone is not
          // enough. Unknown keys never reach this branch.
          if(decision.allowed===true&&policy.rememberBrowser){
            await persist(policy,{remembered:true});
            return;
          }
          // The explicit owner auto-approve setting still removes the dialog,
          // but it can never widen this policy's device-selected scope.
          const auto=autoApprove(intent.fingerprint);
          if(auto===true||auto?.enabled===true){
            await persist(policy,{automatic:true});
            return;
          }
          if(!await desktopConfirm({fingerprint:intent.fingerprint,scope:policy.scope,
            label:'Desktop control browser'},{signal:controller.signal,platform})||
            controller.signal.aborted||closed)return;
          // Re-read after the visible dialog. A concurrent desktop-off or scope
          // change must not inherit the earlier prompt's authority.
          let current;
          try{current=await desktopPolicy({directory});}catch{return;}
          if(!current?.enabled||current.scope.input!==policy.scope.input||
              current.scope.clipboard!==policy.scope.clipboard||
              desktopToolsForScope(current.scope).join(',')!==desktopToolsForScope(policy.scope).join(','))return;
          await persist(current);
          // Remember only after the owner-visible grant has been persisted.
          if(current.rememberBrowser){try{await rememberDesktop(intent.fingerprint,{directory});}catch{}}
          return;
        }
      }
      const assistant=intent.permission==='assistant',desktop=assistant||desktopRequested;
      const persist=()=>endpoint.approveEnrollment(code,(request,approval)=>grant(config,'trust',{
        fingerprint:request.fingerprint,'public-key':request.publicKey,
        mode:desktop?'control':'read',tools:(assistant?AI_DESKTOP_E2EE_TOOLS:desktop?DESKTOP_E2EE_TOOLS:['get_system_info']).join(','),
        label:assistant?'AI desktop client (local approval)':desktop?'Browser desktop (local approval)':'Browser (local approval)',
      },{directory,expectedDeviceKey:request.devicePublicKey,...approval}));
      // The explicit local setting authorizes the owner's own browser
      // enrollments without a code/dialog. AI assistant grants always keep
      // the separate confirmation dialog, and revoked fingerprints stay denied.
      const automatic=!assistant&&autoApprove(intent.fingerprint);
      if(automatic===true||automatic?.enabled===true){
        await persist();
        return;
      }
      if(!await confirm(code,{signal:controller.signal,desktop,assistant})||controller.signal.aborted||closed)return;
      await persist();
      // One-time local trust: after the owner explicitly allows a desktop
      // browser through the legacy comparison dialog, remember exactly that
      // browser key in the device policy so reconnects and fresh enrollments
      // from the same key need no second code. A new/unknown key still gets
      // one visible prompt, and revocation/denial always wins. Never create a
      // policy that the owner disabled, and never re-enable one.
      if(desktopRequested&&!desktopPolicyConfigured){
        let latest=null;
        try{latest=await desktopPolicy({directory});}catch{latest=null;}
        if(!latest?.configured){
          try{
            await writeDesktopPolicy({scope:DESKTOP_FULL_SCOPE,
              allowedBrowsers:[intent.fingerprint],rememberBrowser:true,enabled:true},{directory});
          }catch{/* The committed grant still stands; the next request asks again. */}
        }
      }
    }catch{/* No authorization on failed dialog, expiry or locked OS vault. */}
    finally{
      clearTimeout(timer);endpoint.rejectEnrollment(code);
      if(active===controller){active=null;activeCode=null;}
    }
  });
  endpoint.setEnrollmentListening(true);
  return {close(){closed=true;active?.abort();endpoint.setEnrollmentListening(false);
    endpoint.setEnrollmentHandler(null);endpoint.setEnrollmentCancelHandler(null);}};
}
