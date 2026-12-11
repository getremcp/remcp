import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {createE2eeIdentity,exportE2eeIdentity} from '../src/agent-e2ee-crypto.mjs';
import {manageE2eePeer,initializeDeviceE2ee,e2eePairingBinding} from '../src/cli/e2ee-identity.mjs';
import {verifyPackagedWindowsSource,openPersistedWindowsFileAccess} from '../src/cli/windows-file-read/provider.mjs';
const config={deviceId:'windows-mutation-qa',deviceToken:'fixture-token',serverUrl:'https://example.invalid'};
test('source-only native asset is bounded and pinned in package',()=>{
 const bytes=verifyPackagedWindowsSource();assert.equal(bytes.length,13110);assert.equal(createHash('sha256').update(bytes).digest('hex'),'8c18e767533853a11a77c63d0151fd27b0930965f9c13e56d0129b081b262cc3');
});
test('persisted adapter rejects absent proof, grant and authority before native startup',async()=>{
 const device=await createE2eeIdentity();const options={identity:device,deviceId:config.deviceId,pairing:e2eePairingBinding(config)};
 await assert.rejects(openPersistedWindowsFileAccess(options));
 await assert.rejects(openPersistedWindowsFileAccess({...options,authority:{load:async()=>({deviceId:config.deviceId,deviceFingerprint:device.fingerprint,pairing:options.pairing}),assertCurrent:async()=>{}}}));
});
test('generic trust, revoke and rotate cannot mutate a Windows-scoped peer',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'remcp-cli-mutation-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const device=await createE2eeIdentity(),owner=await createE2eeIdentity(),other=await createE2eeIdentity();
 const peer={fingerprint:owner.fingerprint,publicKey:owner.publicKey,mode:'windows-files-read',tools:['windows_file_list','windows_file_read'],fileRoot:'C:\\QA\\approved',fileRootIdentity:'a'.repeat(64),fileGrantId:randomUUID()};
 let record={version:1,deviceId:config.deviceId,pairing:e2eePairingBinding(config),identity:await exportE2eeIdentity(device),peers:[peer]},writes=0;
 const vault={read:async()=>structuredClone(record),write:async value=>{writes++;record=structuredClone(value);}};
 const options={directory,vault},flags={fingerprint:owner.fingerprint,'public-key':owner.publicKey,mode:'control'};
 await assert.rejects(manageE2eePeer(config,'trust',flags,options),/coordinated local/);
 await assert.rejects(manageE2eePeer(config,'revoke',flags,options),/coordinated local/);
 await assert.rejects(initializeDeviceE2ee(config,{...options,rotate:true}),/coordinated local/);
 assert.equal(writes,0);assert.deepEqual(record.peers,[peer]);
 await manageE2eePeer(config,'trust',{fingerprint:other.fingerprint,'public-key':other.publicKey,mode:'read',tools:'get_system_info'},options);
 await manageE2eePeer(config,'revoke',{fingerprint:other.fingerprint},options);assert.equal(writes,2);assert.deepEqual(record.peers,[peer]);
});
