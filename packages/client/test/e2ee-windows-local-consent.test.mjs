import test from 'node:test';
import assert from 'node:assert/strict';
import {createE2eeIdentity} from '../src/agent-e2ee-crypto.mjs';
import {manageWindowsFileConsent} from '../src/cli/windows-file-read/local-command.mjs';
test('local consent must be explicit, independently match fingerprint and exact scope',async()=>{
 const owner=await createE2eeIdentity(),config={e2eeIdentity:true},flags={root:'C:\\QA\\approved','public-key':owner.publicKey,fingerprint:owner.fingerprint};let calls=0;
 const storage=async()=>({approve:async grant=>{calls++;assert.equal(grant.root,flags.root);return {...grant,expiresAt:Date.now()+1000};},revokeAll:async()=>{calls++;}});
 const options={interactive:true,platform:'win32',arch:'x64',storage};
 for(const extra of [{interactive:false},{platform:'linux'},{arch:'arm64'},{ask:async()=>''},{ask:async()=>owner.fingerprint}])await assert.rejects(manageWindowsFileConsent(config,'windows-files-trust',flags,{...options,...extra}));
 await assert.rejects(manageWindowsFileConsent(config,'windows-files-trust',{...flags,root:'C:\\QA\\..\\outside'},{...options,ask:async()=>owner.fingerprint}));
 assert.equal(calls,0);const answers=[owner.fingerprint,'APPROVE'];const result=await manageWindowsFileConsent(config,'windows-files-trust',flags,{...options,ask:async()=>answers.shift()});assert.equal(result.approved,true);assert.equal(calls,1);
 await assert.rejects(manageWindowsFileConsent(config,'windows-files-revoke',{}, {...options,ask:async()=>''}));assert.equal(calls,1);
 assert.equal((await manageWindowsFileConsent(config,'windows-files-revoke',{}, {...options,ask:async()=> 'REVOKE'})).revoked,true);assert.equal(calls,2);
});


test('owner-local storage worker is closed after successful or failed consent mutation',async()=>{
 const owner=await createE2eeIdentity(),config={e2eeIdentity:true},flags={root:'C:\\QA\\approved','public-key':owner.publicKey,fingerprint:owner.fingerprint};
 let closes=0;
 const options={interactive:true,platform:'win32',arch:'x64',storage:async()=>({approve:async()=>{throw Error('fixture refusal');},revokeAll:async()=>{},close:()=>closes++})};
 const answers=[owner.fingerprint,'APPROVE'];
 await assert.rejects(manageWindowsFileConsent(config,'windows-files-trust',flags,{...options,ask:async()=>answers.shift()}));
 assert.equal(closes,1);
 await manageWindowsFileConsent(config,'windows-files-revoke',{}, {...options,ask:async()=> 'REVOKE'});
 assert.equal(closes,2);
});
