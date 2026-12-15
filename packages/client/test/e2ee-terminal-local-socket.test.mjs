import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createE2eeIdentity,exportE2eeIdentity} from '../src/agent-e2ee-crypto.mjs';
import {createAgentE2eeEndpoint} from '../src/agent-e2ee-endpoint.mjs';
import {createEnrollmentIntent} from '../src/e2ee-enrollment-code.mjs';
import {manageE2eePeer,e2eePairingBinding} from '../src/cli/e2ee-identity.mjs';
import {denyAutoApprove} from '../src/cli/e2ee-auto-approve.mjs';
import {startLocalE2eeApprovalServer,requestLocalE2eeApproval} from '../src/cli/e2ee-local-approval.mjs';
import {
  TERMINAL_E2EE_TOOLS,disableTerminalPolicy,setTerminalPolicy,
} from '../src/cli/e2ee-terminal-policy.mjs';

const device='aaaaaaaa-1111-4111-8111-111111111111';
const posix={skip:!['linux','darwin'].includes(process.platform)};
const socketTemp=process.platform==='darwin'?'/private/tmp':realpathSync(tmpdir());
test('private local approval socket grants terminal only from the local policy scope',posix,async()=>{
  const directory=mkdtempSync(join(socketTemp,'remcp-term-sock-'));
  await setTerminalPolicy({rememberBrowser:false},{directory});
  const owner=await createE2eeIdentity(),browser=await createE2eeIdentity(),grants=[];
  const endpoint=createAgentE2eeEndpoint({identity:owner,deviceId:device,getPeer:async()=>null,
    getRuntimeState:()=>({runtimeDown:true})});
  const local=await startLocalE2eeApprovalServer({endpoint,config:{deviceId:device},directory,
    grant:async(_config,_action,flags,options)=>{
      grants.push({flags,options});return {action:'trust'};
    }});
  try{
    const {intent,code}=await createEnrollmentIntent({browser,
      descriptor:endpoint.identity(),device,permission:'terminal'});
    assert.equal(Object.hasOwn(intent,'tools'),false,'the browser intent cannot carry tools');
    await endpoint.offerEnrollment(intent);
    assert.deepEqual(await requestLocalE2eeApproval('approve',{directory,code}),{ok:true});
    assert.equal(grants.length,1);
    assert.equal(grants[0].flags.mode,'control');
    assert.equal(grants[0].flags.tools,TERMINAL_E2EE_TOOLS.join(','));
    assert.equal(grants[0].options.requireTerminalPolicyScope,true);
    assert.equal(grants[0].options.desktopScope,undefined);
    assert.deepEqual(await endpoint.cancelEnrollment(intent),{cancelled:false});
  }finally{
    await local.close();endpoint.close();rmSync(directory,{recursive:true,force:true});
  }
});
test('private local approval socket refuses revoked and disabled terminal policies',posix,async()=>{
  for(const mode of ['revoked','disabled']){
    const directory=mkdtempSync(join(socketTemp,'remcp-term-deny-'));
    await setTerminalPolicy({rememberBrowser:true},{directory});
    const owner=await createE2eeIdentity(),browser=await createE2eeIdentity();
    if(mode==='revoked')denyAutoApprove(browser.fingerprint,{directory});
    else disableTerminalPolicy({directory});
    let grants=0;
    const endpoint=createAgentE2eeEndpoint({identity:owner,deviceId:device,getPeer:async()=>null,
      getRuntimeState:()=>({runtimeDown:true})});
    const local=await startLocalE2eeApprovalServer({endpoint,config:{deviceId:device},directory,
      grant:async()=>{grants++;return {action:'trust'};}});
    try{
      const {intent,code}=await createEnrollmentIntent({browser,
        descriptor:endpoint.identity(),device,permission:'terminal'});
      await endpoint.offerEnrollment(intent);
      await assert.rejects(requestLocalE2eeApproval('approve',{directory,code}),
        /Local E2EE approval socket unavailable/,mode);
      assert.equal(grants,0,mode);
    }finally{
      await local.close();endpoint.close();rmSync(directory,{recursive:true,force:true});
    }
  }
});
test('vault terminal grant write rechecks policy scope and revocation under the mutation',async()=>{
  const directory=mkdtempSync(join(realpathSync(tmpdir()),'remcp-term-vault-'));
  try{
    const deviceIdentity=await createE2eeIdentity(),owner=await createE2eeIdentity();
    const config={deviceId:'terminal-vault-qa',deviceToken:'fixture-token',serverUrl:'https://example.invalid'};
    let record={version:1,deviceId:config.deviceId,pairing:e2eePairingBinding(config),
      identity:await exportE2eeIdentity(deviceIdentity),peers:[]};
    const vault={read:async()=>structuredClone(record),write:async value=>{record=structuredClone(value);}};
    const flags={fingerprint:owner.fingerprint,'public-key':owner.publicKey,mode:'control',
      tools:TERMINAL_E2EE_TOOLS.join(',')};
    await assert.rejects(manageE2eePeer(config,'trust',flags,
      {directory,vault,requireTerminalPolicyScope:true}),/terminal_policy_unavailable/);
    assert.equal(record.peers.length,0);
    await setTerminalPolicy({rememberBrowser:true},{directory});
    await assert.rejects(manageE2eePeer(config,'trust',{...flags,tools:'get_runtime_info'},
      {directory,vault,requireTerminalPolicyScope:true}),/terminal_policy_scope_changed/);
    await manageE2eePeer(config,'trust',flags,{directory,vault,requireTerminalPolicyScope:true});
    assert.equal(record.peers.length,1);
    assert.equal(record.peers[0].mode,'control');
    assert.deepEqual(record.peers[0].tools,TERMINAL_E2EE_TOOLS);
    denyAutoApprove(owner.fingerprint,{directory});
    await assert.rejects(manageE2eePeer(config,'trust',flags,
      {directory,vault,requireTerminalPolicyScope:true}),/terminal_policy_auto_approval_revoked/);
    assert.deepEqual(record.peers[0].tools,TERMINAL_E2EE_TOOLS);
  }finally{rmSync(directory,{recursive:true,force:true});}
});
