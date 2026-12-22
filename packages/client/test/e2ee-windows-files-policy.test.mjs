import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,lstatSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readAutoApprove,denyAutoApprove} from '../src/cli/e2ee-auto-approve.mjs';
import {
  WINDOWS_FILES_POLICY_FILE,disableWindowsFilesPolicy,forgetWindowsFilesBrowser,
  readWindowsFilesPolicy,rememberWindowsFilesBrowser,revokeWindowsFilesBrowser,
  setWindowsFilesPolicy,windowsFilesPolicyDecision,
} from '../src/cli/windows-file-read/files-policy.mjs';
import {WINDOWS_FILE_MODE,WINDOWS_FILE_TOOLS} from '../src/cli/windows-file-read/contract.mjs';

const root='C:\\QA\\approved',fingerprint='a'.repeat(64),other='b'.repeat(64);
function fixture(){
  const directory=mkdtempSync(join(realpathSync(tmpdir()),'remcp-win-files-policy-'));
  let captured='c'.repeat(64);
  const captureRoot=async value=>{if(value!==root)throw new Error('root');return captured;};
  const options={directory,captureRoot};
  return {directory,options,path:join(directory,WINDOWS_FILES_POLICY_FILE),
    setCaptured(value){captured=value;},
    close(){rmSync(directory,{recursive:true,force:true});}};
}
function writeRaw(path,value){
  writeFileSync(path,JSON.stringify(value)+'\n',{mode:0o600});
  chmodSync(path,0o600);
}
test('Windows files policy is private, captures the root identity and fixes the reviewed tools',async()=>{
  const f=fixture();
  try{
    assert.equal(readWindowsFilesPolicy(f.options).configured,false);
    const policy=await setWindowsFilesPolicy({root,rememberBrowser:true,allowedBrowsers:[fingerprint]},
      f.options);
    assert.equal(policy.configured,true);assert.equal(policy.enabled,true);
    assert.equal(policy.root,root);assert.equal(policy.rootIdentity,'c'.repeat(64));
    assert.equal(policy.mode,WINDOWS_FILE_MODE);
    assert.deepEqual(policy.tools,WINDOWS_FILE_TOOLS);
    assert.deepEqual(policy.allowedBrowsers,[fingerprint]);
    assert.equal(lstatSync(f.path).mode&0o777,0o600);
    assert.equal(readFileSync(f.path,'utf8').includes('"mode":"windows-files-read"'),true);
    await assert.rejects(setWindowsFilesPolicy({root,rootIdentity:'c'.repeat(64)},{...f.options,
      captureRoot:async()=>'d'.repeat(64)}),/root identity changed/);
    for(const unsafe of ['\\\\?\\C:\\QA\\approved','C:\\QA\\CON','C:\\QA\\approved.','C:\\QA\\qa','C:\\QA\\approved:ads'])
      await assert.rejects(setWindowsFilesPolicy({root:unsafe},f.options),/Invalid Windows files policy scope/,unsafe);
  }finally{f.close();}
});
test('Windows files policy fails closed on traversal root, symlink, malformed JSON, unsafe mode and altered fields',async()=>{
  const f=fixture();
  try{
    await setWindowsFilesPolicy({root,rememberBrowser:true,allowedBrowsers:[fingerprint]},f.options);
    const record=JSON.parse(readFileSync(f.path,'utf8'));
    for(const change of [
      {root:'C:\\QA\\..\\Windows'},{root:'\\\\server\\share'},{mode:'files-read-isolated'},
      {root:'\\\\?\\C:\\QA\\approved'},{root:'\\\\.\\C:\\QA\\approved'},{root:'C:\\QA\\approved\\'},
      {root:'C:\\QA\\CON'},{root:'C:\\QA\\approved.'},{root:'C:\\QA\\approved '},{root:'C:\\QA\\approved:stream'},
      {root:'C:\\QA\\qa'},{root:'C:\\QA'},{root:'c:\\QA\\approved'},{root:'C:/QA/approved'},
      {tools:['windows_file_list']},{tools:['windows_file_list','windows_file_write']},{version:2},{rootIdentity:'not-a-digest'},
      {allowedBrowsers:[fingerprint,fingerprint]},{rememberBrowser:'yes'},{extra:true},
    ]){
      writeRaw(f.path,{...record,...change});
      assert.throws(()=>readWindowsFilesPolicy(f.options),/windows_files_policy_unavailable/,
        JSON.stringify(change));
    }
    writeRaw(f.path,record);
    chmodSync(f.path,0o644);
    assert.throws(()=>readWindowsFilesPolicy(f.options),/windows_files_policy_unavailable/,
      'group/world-readable policy');
    chmodSync(f.path,0o600);
    writeFileSync(f.path,'{not json',{mode:0o600});
    assert.throws(()=>readWindowsFilesPolicy(f.options),/windows_files_policy_unavailable/,
      'malformed JSON');
    const backing=join(f.directory,'backing.json');
    writeRaw(backing,record);
    rmSync(f.path);symlinkSync(backing,f.path);
    assert.throws(()=>readWindowsFilesPolicy(f.options),/windows_files_policy_unavailable/,
      'symlinked policy');
  }finally{f.close();}
});
test('Windows files decisions require live root identity, allowlist, remember-browser and no denial',async()=>{
  const f=fixture();
  try{
    await setWindowsFilesPolicy({root,allowedBrowsers:[fingerprint],rememberBrowser:true},f.options);
    assert.equal((await windowsFilesPolicyDecision(fingerprint,f.options)).allowed,true);
    assert.equal((await windowsFilesPolicyDecision(other,f.options)).reason,'browser_not_allowed');
    assert.equal((await windowsFilesPolicyDecision('not-a-fingerprint',f.options)).reason,
      'invalid_fingerprint');
    f.setCaptured('d'.repeat(64));
    assert.equal((await windowsFilesPolicyDecision(fingerprint,f.options)).allowed,false,
      'a replaced root cannot auto-approve');
    f.setCaptured('c'.repeat(64));
    await setWindowsFilesPolicy({root,allowedBrowsers:[fingerprint],rememberBrowser:false},f.options);
    assert.equal((await windowsFilesPolicyDecision(fingerprint,f.options)).reason,
      'remember_disabled');
    await setWindowsFilesPolicy({root,allowedBrowsers:[fingerprint],rememberBrowser:true},f.options);
    denyAutoApprove(fingerprint,{directory:f.directory});
    assert.equal((await windowsFilesPolicyDecision(fingerprint,f.options)).reason,'denied');
    writeFileSync(f.path,'{}',{mode:0o600});
    assert.equal((await windowsFilesPolicyDecision(fingerprint,f.options)).allowed,false);
  }finally{f.close();}
});
test('Windows files policy disable, forget and revoke preserve denial state',async()=>{
  const f=fixture();
  try{
    await setWindowsFilesPolicy({root,allowedBrowsers:[fingerprint,other],rememberBrowser:true},f.options);
    assert.deepEqual(rememberWindowsFilesBrowser(other,f.options),{added:false,count:2});
    const disabled=disableWindowsFilesPolicy(f.options);
    assert.equal(disabled.enabled,false);
    assert.deepEqual(disabled.allowedBrowsers,[fingerprint,other]);
    assert.equal((await windowsFilesPolicyDecision(fingerprint,f.options)).reason,'disabled');
    await setWindowsFilesPolicy({root,allowedBrowsers:[fingerprint,other],rememberBrowser:true},f.options);
    assert.deepEqual(forgetWindowsFilesBrowser(fingerprint,f.options),{removed:true,count:1});
    rememberWindowsFilesBrowser(fingerprint,f.options);
    const revoked=revokeWindowsFilesBrowser(fingerprint,f.options);
    assert.equal(revoked.removed,true);assert.equal(revoked.denied,true);
    assert.equal(readWindowsFilesPolicy(f.options).allowedBrowsers.includes(fingerprint),false);
    assert.ok(readAutoApprove({directory:f.directory}).denied.includes(fingerprint));
    rememberWindowsFilesBrowser(fingerprint,f.options);
    assert.equal((await windowsFilesPolicyDecision(fingerprint,f.options)).reason,'denied');
  }finally{f.close();}
});
