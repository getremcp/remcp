import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createE2eeIdentity} from '../src/agent-e2ee-crypto.mjs';
import {createAgentE2eeEndpoint} from '../src/agent-e2ee-endpoint.mjs';
import {createEnrollmentIntent} from '../src/e2ee-enrollment-code.mjs';
import {denyAutoApprove} from '../src/cli/e2ee-auto-approve.mjs';
import {startNativeE2eeEnrollment} from '../src/cli/e2ee-native-enrollment.mjs';
import {
  WINDOWS_FILES_POLICY_FILE,disableWindowsFilesPolicy,requireWindowsFilesPolicy,
  setWindowsFilesPolicy,windowsFilesPolicyDecision,
} from '../src/cli/windows-file-read/files-policy.mjs';
import {WINDOWS_FILE_MODE,WINDOWS_FILE_TOOLS} from '../src/cli/windows-file-read/contract.mjs';

const device='aaaaaaaa-1111-4111-8111-111111111111';
const root='C:\\QA\\approved',rootIdentity='c'.repeat(64);
const settle=()=>new Promise(resolve=>setImmediate(resolve));
async function fixture({allowed=false,remember=true,disabled=false,denied=false,confirmAnswer=true,
  autoApprove=false}={}){
  const owner=await createE2eeIdentity(),browser=await createE2eeIdentity(),
    approvals=[],dialogs=[];
  let captured=rootIdentity;
  const captureRoot=async value=>{if(value!==root)throw new Error('root');return captured;};
  const directory=mkdtempSync(join(realpathSync(tmpdir()),'remcp-win-files-enroll-'));
  const options={directory,captureRoot};
  await setWindowsFilesPolicy({root,allowedBrowsers:allowed?[browser.fingerprint]:[],
    rememberBrowser:remember},options);
  if(disabled)disableWindowsFilesPolicy(options);
  if(denied)denyAutoApprove(browser.fingerprint,{directory});
  const endpoint=createAgentE2eeEndpoint({identity:owner,deviceId:device,getPeer:async()=>null,
    getRuntimeState:()=>({runtimeDown:true})});
  const local=startNativeE2eeEnrollment({endpoint,config:{deviceId:device},directory,platform:'win32',
    confirm:async()=>{throw new Error('no typed code');},
    autoApprove:()=>autoApprove?{enabled:true}:{enabled:false},
    desktopConfirm:async()=>{throw new Error('no desktop dialog');},
    windowsPolicy:opts=>requireWindowsFilesPolicy({...opts,captureRoot}),
    windowsDecision:(fp,opts)=>windowsFilesPolicyDecision(fp,{...opts,captureRoot}),
    windowsStorage:async()=>({
      approve:async input=>{approvals.push(input);},
      close:()=>{},
    }),
    filesConfirm:async(scope,options)=>{assert.equal(options.platform,'win32');dialogs.push(scope);
      return confirmAnswer;},
    rememberWindowsFiles:async()=>{},
    grant:async()=>{throw new Error('Windows files must not use the vault peer grant');}});
  return {owner,browser,directory,options,approvals,dialogs,endpoint,
    setCaptured(value){captured=value;},
    close(){local.close();endpoint.close();rmSync(directory,{recursive:true,force:true});}};
}
async function offer(f,permission='files'){
  const {intent}=await createEnrollmentIntent({browser:f.browser,descriptor:f.endpoint.identity(),
    device,permission});
  await f.endpoint.offerEnrollment(intent);
  await settle();await settle();
  return intent;
}
test('remembered Windows files browser is approved through the DPAPI grant store without a dialog',async()=>{
  const f=await fixture({allowed:true,remember:true});
  try{
    await offer(f);
    assert.equal(f.dialogs.length,0);
    assert.equal(f.approvals.length,1);
    assert.equal(f.approvals[0].root,root);
    assert.equal(f.approvals[0].clientFingerprint,f.browser.fingerprint);
    assert.equal(f.approvals[0].clientPublicKey,f.browser.publicKey);
    assert.equal(f.approvals[0].signal instanceof AbortSignal,true);
  }finally{f.close();}
});
test('unknown Windows files browser requires one visible scope dialog; decline grants nothing',async()=>{
  for(const answer of [false,true]){
    const f=await fixture({allowed:false,remember:true,confirmAnswer:answer});
    try{
      await offer(f);
      assert.equal(f.dialogs.length,1);
      assert.equal(f.dialogs[0].fingerprint,f.browser.fingerprint);
      assert.equal(f.dialogs[0].root,root);
      assert.equal(f.dialogs[0].mode,WINDOWS_FILE_MODE);
      assert.deepEqual(f.dialogs[0].tools,WINDOWS_FILE_TOOLS);
      assert.equal(f.approvals.length,answer?1:0);
    }finally{f.close();}
  }
});
test('revoked Windows files browser is refused without a dialog or grant',async()=>{
  const f=await fixture({allowed:true,remember:true,denied:true});
  try{
    await offer(f);
    assert.equal(f.dialogs.length,0);
    assert.equal(f.approvals.length,0);
  }finally{f.close();}
});
test('disabled Windows files policy rejects every request without a dialog or grant',async()=>{
  const f=await fixture({allowed:true,remember:true,disabled:true});
  try{
    await offer(f);
    assert.equal(f.dialogs.length,0);
    assert.equal(f.approvals.length,0);
  }finally{f.close();}
});
test('a replaced Windows root identity rejects both automatic and visible approval paths',async()=>{
  for(const allowed of [true,false]){
    const f=await fixture({allowed,remember:true,confirmAnswer:true});
    try{
      f.setCaptured('d'.repeat(64));
      await offer(f);
      assert.equal(f.dialogs.length,0);
      assert.equal(f.approvals.length,0);
    }finally{f.close();}
  }
});
