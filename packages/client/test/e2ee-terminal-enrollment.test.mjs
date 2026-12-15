import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createE2eeIdentity} from '../src/agent-e2ee-crypto.mjs';
import {createAgentE2eeEndpoint} from '../src/agent-e2ee-endpoint.mjs';
import {createEnrollmentIntent} from '../src/e2ee-enrollment-code.mjs';
import {denyAutoApprove} from '../src/cli/e2ee-auto-approve.mjs';
import {startNativeE2eeEnrollment,DESKTOP_E2EE_TOOLS} from '../src/cli/e2ee-native-enrollment.mjs';
import {approveE2eeFromTerminal} from '../src/cli/e2ee-local-consent.mjs';
import {
  TERMINAL_E2EE_TOOLS,TERMINAL_POLICY_FILE,disableTerminalPolicy,readTerminalPolicy,
  rememberTerminalBrowser,setTerminalPolicy,
} from '../src/cli/e2ee-terminal-policy.mjs';
import {disableTerminalPolicy as disablePolicy} from '../src/cli/e2ee-terminal-policy.mjs';

const device='aaaaaaaa-1111-4111-8111-111111111111';
const settle=()=>new Promise(resolve=>setImmediate(resolve));
async function fixture({allowed=false,remember=true,disabled=false,denied=false,
  confirmAnswer=true,autoApprove=false,noPolicy=false,malformed=false}={}){
  const owner=await createE2eeIdentity(),browser=await createE2eeIdentity(),peers=new Map(),
    grants=[],dialogs=[],general=[];
  const directory=mkdtempSync(join(realpathSync(tmpdir()),'remcp-terminal-enroll-'));
  if(!noPolicy&&!malformed){
    await setTerminalPolicy({allowedBrowsers:allowed?[browser.fingerprint]:[],rememberBrowser:remember},
      {directory});
    if(disabled)disableTerminalPolicy({directory});
  }else if(malformed){
    writeFileSync(join(directory,TERMINAL_POLICY_FILE),'{bad',{mode:0o600});
  }
  if(denied)denyAutoApprove(browser.fingerprint,{directory});
  const endpoint=createAgentE2eeEndpoint({identity:owner,deviceId:device,getPeer:async fp=>peers.get(fp),
    getRuntimeState:()=>({runtimeDown:true})});
  const local=startNativeE2eeEnrollment({endpoint,config:{deviceId:device},directory,platform:'linux',
    confirm:async()=>{general.push('dialog');return confirmAnswer;},
    autoApprove:()=>autoApprove?{enabled:true}:{enabled:false},
    desktopConfirm:async()=>{dialogs.push('desktop');return confirmAnswer;},
    terminalConfirm:async(value,options)=>{
      assert.equal(options.platform,'linux');
      dialogs.push(value);
      return confirmAnswer;
    },
    grant:async(_config,_action,flags,options)=>{
      assert.equal(options.expectedDeviceKey,owner.publicKey);
      grants.push({flags,options});
      peers.set(flags.fingerprint,{fingerprint:flags.fingerprint,publicKey:flags['public-key'],
        mode:flags.mode,tools:flags.tools.split(','),...(options.desktopScope?{desktopScope:options.desktopScope}:{})});
    }});
  return {owner,browser,directory,grants,dialogs,general,endpoint,
    close(){local.close();endpoint.close();rmSync(directory,{recursive:true,force:true});}};
}
async function offer(f,permission='terminal'){
  const {intent}=await createEnrollmentIntent({browser:f.browser,
    descriptor:f.endpoint.identity(),device,permission});
  await f.endpoint.offerEnrollment(intent);
  await settle();await settle();
  return intent;
}
test('remembered terminal browser is auto-approved from the local policy without a dialog',async()=>{
  const f=await fixture({allowed:true,remember:true});
  try{
    await offer(f);
    assert.equal(f.dialogs.length,0);
    assert.equal(f.general.length,0);
    assert.equal(f.grants.length,1);
    assert.equal(f.grants[0].flags.mode,'control');
    assert.deepEqual(f.grants[0].flags.tools.split(','),TERMINAL_E2EE_TOOLS);
    assert.notEqual(f.grants[0].flags.tools.includes('desktop_webrtc_control'),true);
    assert.equal(f.grants[0].options.requireTerminalPolicyAutoApproval,true);
    assert.equal(f.grants[0].options.requireTerminalPolicyScope,undefined);
    assert.equal(f.grants[0].options.desktopScope,undefined);
  }finally{f.close();}
});
test('unknown terminal browser needs one visible device-scoped Allow and remembers it only when configured',async()=>{
  for(const answer of [false,true]){
    const f=await fixture({allowed:false,remember:true,confirmAnswer:answer});
    try{
      await offer(f);
      assert.equal(f.dialogs.length,1);
      assert.equal(f.general.length,0,'terminal never uses the typed-code path');
      assert.equal(f.dialogs[0].fingerprint,f.browser.fingerprint);
      assert.equal(f.dialogs[0].label,'Terminal browser');
      if(answer){
        assert.equal(f.grants.length,1);
        assert.deepEqual(f.grants[0].flags.tools.split(','),TERMINAL_E2EE_TOOLS);
        assert.equal(f.grants[0].options.requireTerminalPolicyScope,true);
        assert.notEqual(f.grants[0].options.requireTerminalPolicyAutoApproval,true);
        assert.deepEqual(readTerminalPolicy({directory:f.directory}).allowedBrowsers,
          [f.browser.fingerprint]);
      }else assert.equal(f.grants.length,0);
    }finally{f.close();}
  }
});
test('revoked terminal browser is refused without a dialog or grant',async()=>{
  const f=await fixture({allowed:true,remember:true,denied:true});
  try{
    await offer(f);
    assert.equal(f.dialogs.length,0);
    assert.equal(f.general.length,0);
    assert.equal(f.grants.length,0);
  }finally{f.close();}
});
test('disabled, unconfigured and malformed terminal policies never fall back to desktop or legacy dialogs',async()=>{
  for(const options of [{allowed:true,remember:true,disabled:true},{noPolicy:true},{malformed:true},
    {allowed:true,remember:true,disabled:true,autoApprove:true}]){
    const f=await fixture(options);
    try{
      await offer(f);
      assert.equal(f.dialogs.length,0,JSON.stringify(options));
      assert.equal(f.general.length,0,JSON.stringify(options));
      assert.equal(f.grants.length,0,JSON.stringify(options));
    }finally{f.close();}
  }
});
test('owner auto-approve removes the terminal dialog but never bypasses revocation',async()=>{
  const f=await fixture({allowed:false,remember:false,autoApprove:true});
  try{
    await offer(f);
    assert.equal(f.dialogs.length,0);
    assert.equal(f.grants.length,1);
    assert.deepEqual(f.grants[0].flags.tools.split(','),TERMINAL_E2EE_TOOLS);
    assert.equal(f.grants[0].options.requireTerminalPolicyScope,true);
    assert.notEqual(f.grants[0].options.requireTerminalPolicyAutoApproval,true);
    assert.equal(f.grants[0].options.desktopScope,undefined);
    assert.deepEqual(DESKTOP_E2EE_TOOLS.includes('start_process'),false);
  }finally{f.close();}
  const denied=await fixture({allowed:true,remember:true,denied:true,autoApprove:true});
  try{
    await offer(denied);
    assert.equal(denied.dialogs.length,0);
    assert.equal(denied.grants.length,0);
  }finally{denied.close();}
});
test('remembering a terminal browser is a local action, and disabled remember keeps a dialog',async()=>{
  const f=await fixture({allowed:false,remember:true});
  try{
    assert.deepEqual(rememberTerminalBrowser(f.browser.fingerprint,{directory:f.directory}),
      {added:true,count:1});
    await offer(f);
    assert.equal(f.dialogs.length,0);
    assert.equal(f.grants.length,1);
    assert.equal(f.grants[0].options.requireTerminalPolicyAutoApproval,true);
  }finally{f.close();}
  const g=await fixture({allowed:true,remember:false,confirmAnswer:true});
  try{
    await offer(g);
    assert.equal(g.dialogs.length,1);
    assert.equal(g.grants.length,1);
    assert.equal(readTerminalPolicy({directory:g.directory}).rememberBrowser,false);
  }finally{g.close();}
});
test('local TTY terminal prompt shows fixed tools, requires APPROVE and refuses revoked browsers',async()=>{
  const asks=[],fingerprint='a'.repeat(64);
  const policy={enabled:true,tools:[...TERMINAL_E2EE_TOOLS],allowedBrowsers:[]};
  const request=async operation=>operation==='pending'
    ?{requests:[{permission:'terminal',fingerprint,expires:Date.now()+60000}]}
    :{ok:true};
  const code='1234-ABCD-5678-EF90';
  const directory=mkdtempSync(join(realpathSync(tmpdir()),'remcp-terminal-consent-'));
  try{
    await setTerminalPolicy({allowedBrowsers:[],rememberBrowser:false},{directory});
    await assert.rejects(approveE2eeFromTerminal({code,interactive:true,directory,
      ask:async question=>{asks.push(question);return 'no';},request,
      readPolicy:async()=>policy}),/not approved/);
    assert.match(asks.at(-1),/start_process/);
    assert.match(asks.at(-1),/force_terminate/);
    const result=await approveE2eeFromTerminal({code,interactive:true,directory,
      ask:async()=> 'APPROVE',request});
    assert.deepEqual(result,{approved:true,mode:'control',tools:[...TERMINAL_E2EE_TOOLS]});
    denyAutoApprove(fingerprint,{directory});
    await assert.rejects(approveE2eeFromTerminal({code,interactive:true,directory,
      ask:async()=> 'APPROVE',request}),/revoked/);
    disablePolicy({directory});
    await assert.rejects(approveE2eeFromTerminal({code,interactive:true,directory,
      ask:async()=> 'APPROVE',request}),/terminal-allow/);
  }finally{rmSync(directory,{recursive:true,force:true});}
});
