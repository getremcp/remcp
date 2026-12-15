import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,lstatSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readAutoApprove,denyAutoApprove} from '../src/cli/e2ee-auto-approve.mjs';
import {
  TERMINAL_E2EE_TOOLS,TERMINAL_POLICY_FILE,disableTerminalPolicy,forgetTerminalBrowser,
  readTerminalPolicy,rememberTerminalBrowser,revokeTerminalBrowser,setTerminalPolicy,terminalPolicyDecision,
} from '../src/cli/e2ee-terminal-policy.mjs';

const fingerprint='a'.repeat(64),other='b'.repeat(64);
function fixture(){
  const directory=mkdtempSync(join(realpathSync(tmpdir()),'remcp-terminal-policy-'));
  return {directory,path:join(directory,TERMINAL_POLICY_FILE),
    close(){rmSync(directory,{recursive:true,force:true});}};
}
function writeRaw(path,value){
  writeFileSync(path,JSON.stringify(value)+'\n',{mode:0o600});
  chmodSync(path,0o600);
}
test('terminal policy is private, defaults disabled and fixes the exact reviewed tool scope',async()=>{
  const f=fixture();
  try{
    const empty=readTerminalPolicy({directory:f.directory});
    assert.equal(empty.configured,false);
    assert.equal(empty.enabled,false);
    assert.deepEqual(empty.tools,TERMINAL_E2EE_TOOLS);
    const policy=await setTerminalPolicy({rememberBrowser:true,allowedBrowsers:[fingerprint]},
      {directory:f.directory});
    assert.equal(policy.configured,true);assert.equal(policy.enabled,true);
    assert.deepEqual(policy.tools,TERMINAL_E2EE_TOOLS);
    assert.deepEqual(policy.allowedBrowsers,[fingerprint]);
    assert.equal(policy.rememberBrowser,true);
    assert.equal(lstatSync(f.path).mode&0o777,0o600);
    assert.deepEqual(JSON.parse(readFileSync(f.path,'utf8')).tools,TERMINAL_E2EE_TOOLS);
  }finally{f.close();}
});
test('terminal policy fails closed on symlink, malformed JSON, unsafe mode, unknown fields and altered tools',async()=>{
  const f=fixture();
  try{
    await setTerminalPolicy({rememberBrowser:true,allowedBrowsers:[fingerprint]},{directory:f.directory});
    const record=JSON.parse(readFileSync(f.path,'utf8'));
    for(const change of [
      {tools:[...TERMINAL_E2EE_TOOLS].slice(1)},{tools:[...TERMINAL_E2EE_TOOLS,'write_file']},
      {version:2},{enabled:'yes'},{allowedBrowsers:[fingerprint,fingerprint]},
      {rememberBrowser:'yes'},{extra:true},
    ]){
      writeRaw(f.path,{...record,...change});
      assert.throws(()=>readTerminalPolicy({directory:f.directory}),/terminal_policy_unavailable/,
        JSON.stringify(change));
    }
    writeRaw(f.path,record);
    chmodSync(f.path,0o644);
    assert.throws(()=>readTerminalPolicy({directory:f.directory}),/terminal_policy_unavailable/,
      'group/world-readable policy');
    chmodSync(f.path,0o600);
    writeFileSync(f.path,'{not json',{mode:0o600});
    assert.throws(()=>readTerminalPolicy({directory:f.directory}),/terminal_policy_unavailable/,
      'malformed JSON');
    const backing=join(f.directory,'backing.json');
    writeRaw(backing,record);
    rmSync(f.path);symlinkSync(backing,f.path);
    assert.throws(()=>readTerminalPolicy({directory:f.directory}),/terminal_policy_unavailable/,
      'symlinked policy');
  }finally{f.close();}
});
test('terminal decisions require policy enabled, allowlisted browser, remember-browser and no denial',async()=>{
  const f=fixture();
  try{
    await setTerminalPolicy({allowedBrowsers:[fingerprint],rememberBrowser:true},{directory:f.directory});
    assert.equal((await terminalPolicyDecision(fingerprint,{directory:f.directory})).allowed,true);
    assert.equal((await terminalPolicyDecision(other,{directory:f.directory})).reason,'browser_not_allowed');
    assert.equal((await terminalPolicyDecision('not-a-fingerprint',{directory:f.directory})).reason,
      'invalid_fingerprint');
    assert.equal((await terminalPolicyDecision(fingerprint.toUpperCase(),{directory:f.directory})).allowed,true);
    await setTerminalPolicy({allowedBrowsers:[fingerprint],rememberBrowser:false},{directory:f.directory});
    assert.equal((await terminalPolicyDecision(fingerprint,{directory:f.directory})).reason,
      'remember_disabled');
    await setTerminalPolicy({allowedBrowsers:[fingerprint],rememberBrowser:true},{directory:f.directory});
    denyAutoApprove(fingerprint,{directory:f.directory});
    assert.equal((await terminalPolicyDecision(fingerprint,{directory:f.directory})).reason,'denied');
    writeFileSync(f.path,'{}',{mode:0o600});
    assert.equal((await terminalPolicyDecision(fingerprint,{directory:f.directory})).allowed,false);
  }finally{f.close();}
});
test('disabled terminal policy refuses decisions and preserves its allowlist',async()=>{
  const f=fixture();
  try{
    await setTerminalPolicy({allowedBrowsers:[fingerprint],rememberBrowser:true},{directory:f.directory});
    const disabled=disableTerminalPolicy({directory:f.directory});
    assert.equal(disabled.enabled,false);
    assert.deepEqual(disabled.allowedBrowsers,[fingerprint]);
    const decision=await terminalPolicyDecision(fingerprint,{directory:f.directory});
    assert.equal(decision.allowed,false);assert.equal(decision.reason,'disabled');
  }finally{f.close();}
});
test('revoking a remembered terminal browser removes it and records a durable denial',async()=>{
  const f=fixture();
  try{
    await setTerminalPolicy({allowedBrowsers:[fingerprint,other],rememberBrowser:true},{directory:f.directory});
    assert.deepEqual(rememberTerminalBrowser(other,{directory:f.directory}),{added:false,count:2});
    const result=revokeTerminalBrowser(fingerprint,{directory:f.directory});
    assert.equal(result.removed,true);assert.equal(result.denied,true);
    assert.equal(readAutoApprove({directory:f.directory}).denied.includes(fingerprint),true);
    assert.deepEqual(readTerminalPolicy({directory:f.directory}).allowedBrowsers,[other]);
    assert.equal((await terminalPolicyDecision(fingerprint,{directory:f.directory})).reason,'denied');
    assert.deepEqual(forgetTerminalBrowser(fingerprint,{directory:f.directory}),{removed:false,count:1});
  }finally{f.close();}
});
