import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createE2eeIdentity} from '../src/agent-e2ee-crypto.mjs';
import {manageE2eePeer,e2eePairingBinding} from '../src/cli/e2ee-identity.mjs';
import {FILE_READ_TOOLS} from '../src/e2ee-file-read-policy.mjs';
import {disableFilesPolicy,rememberFilesBrowser,requireFilesPolicy,setFilesPolicy} from '../src/cli/e2ee-files-policy.mjs';
import {
  DESKTOP_VIEW_TOOLS,disableDesktopPolicy,rememberDesktopBrowser,setDesktopPolicy,
} from '../src/cli/e2ee-desktop-policy.mjs';
import {denyAutoApprove} from '../src/cli/e2ee-auto-approve.mjs';

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const config={deviceId:'aaaaaaaa-1111-4111-8111-111111111111',
  deviceToken:'isolated-synthetic-pairing',serverUrl:'https://remcp.site'};
function fakeVault(initial,slowFingerprint){
  let record=structuredClone(initial);
  let reads=0,writes=0;
  return {
    async read(){reads++;return structuredClone(record);},
    async write(next){
      // Without a cross-operation lock this stale write races with revoke.
      if(slowFingerprint&&next.peers.some(p=>p.fingerprint===slowFingerprint))
        await wait(40);
      writes++;record=structuredClone(next);
    },
    get:()=>structuredClone(record),
    stats:()=>({reads,writes}),
  };
}
const flags=identity=>({'public-key':identity.publicKey,
  fingerprint:identity.fingerprint,mode:'read',tools:'get_system_info'});

test('a simultaneous new trust cannot resurrect a revoked local peer',async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'remcp-e2ee-peer-race-'));
  try{
    const previous=await createE2eeIdentity(),added=await createE2eeIdentity();
    const vault=fakeVault({version:1,deviceId:config.deviceId,
      pairing:e2eePairingBinding(config),identity:{publicKey:'test-device-only'},
      peers:[{...flags(previous),publicKey:previous.publicKey,mode:'read',
        tools:['get_system_info'],label:'previous'}]},added.fingerprint);
    await Promise.all([
      manageE2eePeer(config,'trust',flags(added),{directory,vault}),
      manageE2eePeer(config,'revoke',{fingerprint:previous.fingerprint},{directory,vault}),
    ]);
    assert.deepEqual(vault.get().peers.map(peer=>peer.fingerprint),[added.fingerprint],
      'a stale grant write must not resurrect the revoked peer');
    assert.equal(vault.stats().writes,2);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('two simultaneous first client grants are both persisted',async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'remcp-e2ee-two-grants-'));
  try{
    const first=await createE2eeIdentity(),second=await createE2eeIdentity();
    const vault=fakeVault({version:1,deviceId:config.deviceId,
      pairing:e2eePairingBinding(config),identity:{publicKey:'test-device-only'},
      peers:[]},first.fingerprint);
    await Promise.all([
      manageE2eePeer(config,'trust',flags(first),{directory,vault}),
      manageE2eePeer(config,'trust',flags(second),{directory,vault}),
    ]);
    assert.deepEqual(new Set(vault.get().peers.map(p=>p.fingerprint)),
      new Set([first.fingerprint,second.fingerprint]),
      'neither peer approval may be lost');
    assert.equal(vault.stats().writes,2);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('aborted pending enrollment cannot persist a peer after a delayed vault read',async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'remcp-e2ee-peer-cancel-'));
  let entered,release,writeCount=0;
  const readStarted=new Promise(resolve=>{entered=resolve;});
  const readReleased=new Promise(resolve=>{release=resolve;});
  const controller=new AbortController(),peer=await createE2eeIdentity();
  const vault={async read(){entered();await readReleased;return {version:1,deviceId:config.deviceId,
    pairing:e2eePairingBinding(config),identity:{publicKey:'test-device-only'},peers:[]};},
    async write(){writeCount++;}};
  try{
    const approval=manageE2eePeer(config,'trust',flags(peer),{
      directory,vault,signal:controller.signal});
    await readStarted;
    controller.abort(new Error('enrollment_cancelled'));
    release();
    await assert.rejects(approval,/enrollment_cancelled/);
    assert.equal(writeCount,0,'Cancelled approval cannot write a peer into the OS vault');
  }finally{release?.();await rm(directory,{recursive:true,force:true});}
});

test('approval records irreversible commit boundary immediately before owner vault write',async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'remcp-e2ee-peer-write-'));
  const peer=await createE2eeIdentity();
  let entered,release,committing=false,commits=0;
  const started=new Promise(resolve=>{entered=resolve;});
  const held=new Promise(resolve=>{release=resolve;});
  const vault={read:async()=>({version:1,deviceId:config.deviceId,
    pairing:e2eePairingBinding(config),identity:{publicKey:'test-device-only'},peers:[]}),
    async write(){assert.equal(committing,true,'Write must not start before owner commit fence');
      entered();await held;commits++;}};
  try{
    const write=manageE2eePeer(config,'trust',flags(peer),{directory,vault,
      beginCommit:()=>{committing=true;}});
    await started;release();await write;
    assert.equal(commits,1);
  }finally{release?.();await rm(directory,{recursive:true,force:true});}
});

test('unknown management action cannot create an E2EE peer',async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'remcp-e2ee-unknown-op-'));
  try{
    const client=await createE2eeIdentity();
    const vault=fakeVault({version:1,deviceId:config.deviceId,
      pairing:e2eePairingBinding(config),identity:{publicKey:'test-device-only'},peers:[]});
    await assert.rejects(manageE2eePeer(config,'other',flags(client),{directory,vault}),
      /Unknown E2EE peer action/);
    assert.equal(vault.stats().writes,0);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('stale vault mutation lock fails closed rather than reviving prior grants',async()=>{
  const {mkdir}=await import('node:fs/promises');
  const {withE2eeVaultMutation}=await import('../src/cli/e2ee-vault-lock.mjs');
  const directory=await mkdtemp(path.join(tmpdir(),'remcp-e2ee-peer-lock-'));
  try{
    await mkdir(path.join(directory,'.e2ee-vault-write.lock'),{mode:0o700});
    let entered=false;
    await assert.rejects(withE2eeVaultMutation(directory,async()=>{entered=true;},
      {timeoutMs:90,pollMs:10}),/vault write lock busy/);
    assert.equal(entered,false,'Never write while a lock is owned by another process');
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('device identity rotation is serialized against a delayed old-key grant',async()=>{
  const {initializeDeviceE2ee}=await import('../src/cli/e2ee-identity.mjs');
  const {exportE2eeIdentity}=await import('../src/agent-e2ee-crypto.mjs');
  const directory=await mkdtemp(path.join(tmpdir(),'remcp-e2ee-peer-rotate-'));
  try{
    const old=await createE2eeIdentity(),newPeer=await createE2eeIdentity();
    const vault=fakeVault({version:1,deviceId:config.deviceId,
      pairing:e2eePairingBinding(config),identity:await exportE2eeIdentity(old),peers:[]});
    let beginRotation;
    const rotationEntered=new Promise(resolve=>{beginRotation=resolve;});
    const originalRead=vault.read;
    vault.read=async()=>{beginRotation();return originalRead();};
    const rotation=initializeDeviceE2ee(config,{directory,rotate:true,vault});
    // Establish that rotation already owns the OS lock before the late grant.
    await rotationEntered;
    const staleGrant=manageE2eePeer(config,'trust',flags(newPeer),{
      directory,vault,expectedDeviceKey:old.publicKey});
    await rotation;
    await assert.rejects(staleGrant,/identity changed/);
    assert.equal(vault.get().peers.length,0,
      'The old approval cannot follow device identity rotation');
    assert.notEqual(vault.get().identity.publicKey,old.publicKey);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('owner can list approved peers while a stale write lock blocks modifications',async()=>{
  const {mkdir}=await import('node:fs/promises');
  const directory=await mkdtemp(path.join(tmpdir(),'remcp-e2ee-locked-read-'));
  try{
    const identity=await createE2eeIdentity();
    const vault=fakeVault({version:1,deviceId:config.deviceId,
      pairing:e2eePairingBinding(config),identity:{publicKey:'test-device-only'},
      peers:[{fingerprint:identity.fingerprint,publicKey:identity.publicKey,
        mode:'read',tools:['get_system_info'],label:'owner-approved'}]});
    await mkdir(path.join(directory,'.e2ee-vault-write.lock'),{mode:0o700});
    const peers=await manageE2eePeer(config,'peers',{}, {directory,vault});
    assert.deepEqual(peers,[{fingerprint:identity.fingerprint,
      mode:'read',tools:['get_system_info'],label:'owner-approved'}]);
    assert.equal(vault.stats().writes,0);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('legacy read grants show owner reapproval required without vault writes',async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'remcp-e2ee-legacy-audit-'));
  try{
    const [legacy,scoped,control]=await Promise.all(
      Array.from({length:3},()=>createE2eeIdentity()));
    const record={version:1,deviceId:config.deviceId,
      pairing:e2eePairingBinding(config),identity:{publicKey:'test-device-only'},
      peers:[
        {fingerprint:legacy.fingerprint,publicKey:legacy.publicKey,mode:'read',label:'legacy'},
        {fingerprint:scoped.fingerprint,publicKey:scoped.publicKey,
          mode:'read',tools:['get_system_info'],label:'scoped'},
        {fingerprint:control.fingerprint,publicKey:control.publicKey,
          mode:'control',label:'control'},
      ]};
    const vault=fakeVault(record);
    const listed=await manageE2eePeer(config,'peers',{}, {directory,vault});
    assert.deepEqual(listed[0],{fingerprint:legacy.fingerprint,mode:'read',
      label:'legacy',readToolsBlocked:true,
      remediation:'Reapprove this peer locally with an explicit --tools allowlist.'});
    assert.deepEqual(listed[1],{fingerprint:scoped.fingerprint,mode:'read',
      tools:['get_system_info'],label:'scoped'});
    assert.deepEqual(listed[2],{fingerprint:control.fingerprint,mode:'control',
      label:'control'});
    assert.equal(vault.stats().writes,0,'audit must never mutate owner trust');
    assert.deepEqual(vault.get(),record,'legacy grant remains unchanged');
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('file-read approval stores an explicit root without widening or replacing other peers',
  {skip:process.platform!=='linux'},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'remcp-file-peer-qa-'));
  try{
    const existing=await createE2eeIdentity(),file=await createE2eeIdentity();
    const previous={fingerprint:existing.fingerprint,publicKey:existing.publicKey,mode:'read',tools:['get_system_info'],label:'previous'};
    const vault=fakeVault({version:1,deviceId:config.deviceId,pairing:e2eePairingBinding(config),
      identity:{publicKey:'test-device-only'},peers:[previous]});
    const options={directory,vault},base={...flags(file),mode:'files-read',tools:'list_directory,read_binary'};
    const {mkdir,realpath,symlink}=await import('node:fs/promises');
    const root=path.join(await realpath(directory),'approved');await mkdir(root);
    const alias=path.join(await realpath(directory),'alias');await symlink(root,alias);
    for(const root of [undefined,'/','relative','/proc/self']){
      await assert.rejects(manageE2eePeer(config,'trust',{...base,root},options),/explicit non-root Linux/);
    }
    await assert.rejects(manageE2eePeer(config,'trust',{...base,root,tools:'start_process'},options),/file-read tool allowlist/);
    await assert.rejects(manageE2eePeer(config,'trust',{...base,root:alias},options),/scope_unavailable/);
    assert.equal(vault.stats().writes,0);
    await manageE2eePeer(config,'trust',{...base,root},options);
    const peers=vault.get().peers;
    assert.deepEqual(peers[0],previous);
    assert.equal(peers[1].fileRoot,root);
    assert.match(peers[1].fileRootIdentity,/^[a-f0-9]{64}$/);
    assert.match(peers[1].fileGrantId,/^[a-f0-9-]{36}$/);
    await manageE2eePeer(config,'trust',{...base,root},options);
    assert.notEqual(vault.get().peers[1].fileGrantId,peers[1].fileGrantId);
    assert.equal(peers[1].mode,'files-read');
    assert.deepEqual(peers[1].tools,['list_directory','read_binary']);
    await manageE2eePeer(config,'revoke',{fingerprint:file.fingerprint},options);
    assert.deepEqual(vault.get().peers,[previous]);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('automatic files grants recheck the local policy and exact five tools at vault write',
  {skip:process.platform!=='linux'},async()=>{
  const {mkdir,realpath}=await import('node:fs/promises');
  const directory=await realpath(await mkdtemp(path.join(tmpdir(),'remcp-files-policy-grant-')));
  try{
    const file=await createE2eeIdentity();
    const root=path.join(directory,'approved');await mkdir(root);
    await setFilesPolicy({root,mode:'files-read-isolated',rememberBrowser:true},{directory});
    const policy=await requireFilesPolicy({directory});
    const vault=fakeVault({version:1,deviceId:config.deviceId,pairing:e2eePairingBinding(config),
      identity:{publicKey:'test-device-only'},peers:[]});
    const flagsFor={...flags(file),mode:policy.mode,root:policy.root,tools:FILE_READ_TOOLS.join(',')};
    const options={directory,vault,expectedFileRootIdentity:policy.rootIdentity};
    await assert.rejects(manageE2eePeer(config,'trust',flagsFor,
      {...options,expectedFileRootIdentity:'0'.repeat(64)}),/scope_unavailable/);
    await assert.rejects(manageE2eePeer(config,'trust',{...flagsFor,tools:'list_directory'},options),
      /scope_unavailable/);
    disableFilesPolicy({directory});
    await assert.rejects(manageE2eePeer(config,'trust',flagsFor,options),/files_policy_unavailable/);
    assert.equal(vault.stats().writes,0,'failed scope checks never touch owner trust');
    await setFilesPolicy({root,mode:policy.mode,rememberBrowser:true},{directory});
    await assert.rejects(manageE2eePeer(config,'trust',flagsFor,
      {...options,requireFilesAutoApproval:true}),/auto_approval_revoked/);
    assert.equal(vault.stats().writes,0);
    rememberFilesBrowser(file.fingerprint,{directory});
    await manageE2eePeer(config,'trust',flagsFor,{...options,requireFilesAutoApproval:true});
    const peer=vault.get().peers[0];
    assert.equal(peer.mode,policy.mode);
    assert.equal(peer.fileRoot,root);
    assert.equal(peer.fileRootIdentity,policy.rootIdentity);
    assert.deepEqual(peer.tools,FILE_READ_TOOLS);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('automatic desktop grants recheck the device policy, exact scope and denial at vault write',async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'remcp-desktop-policy-grant-'));
  try{
    const browser=await createE2eeIdentity();
    const viewScope={input:false,clipboard:false};
    await setDesktopPolicy({scope:viewScope,rememberBrowser:true},{directory});
    const vault=fakeVault({version:1,deviceId:config.deviceId,pairing:e2eePairingBinding(config),
      identity:{publicKey:'test-device-only'},peers:[]});
    const flagsFor={...flags(browser),mode:'control',tools:DESKTOP_VIEW_TOOLS.join(',')};
    const options={directory,vault,desktopScope:viewScope,requireDesktopPolicyScope:true};
    await assert.rejects(manageE2eePeer(config,'trust',flagsFor,
      {...options,desktopScope:{input:true,clipboard:true}}),/desktop_policy_scope_changed/);
    await assert.rejects(manageE2eePeer(config,'trust',
      {...flagsFor,tools:'get_system_info,desktop_webrtc_control'},options),
    /desktop_policy_scope_changed/);
    await assert.rejects(manageE2eePeer(config,'trust',flagsFor,
      {directory,vault,requireDesktopPolicyScope:true}),/expected scope/);
    disableDesktopPolicy({directory});
    await assert.rejects(manageE2eePeer(config,'trust',flagsFor,options),
      /desktop_policy_unavailable/);
    assert.equal(vault.stats().writes,0,'failed desktop scope checks never touch owner trust');
    await setDesktopPolicy({scope:viewScope,rememberBrowser:true},{directory});
    await assert.rejects(manageE2eePeer(config,'trust',flagsFor,
      {...options,requireDesktopPolicyAutoApproval:true}),/auto_approval_revoked/);
    assert.equal(vault.stats().writes,0);
    const denied=await createE2eeIdentity();
    denyAutoApprove(denied.fingerprint,{directory});
    await assert.rejects(manageE2eePeer(config,'trust',
      {...flags(denied),mode:'control',tools:DESKTOP_VIEW_TOOLS.join(',')},options),
    /auto_approval_revoked/,'a denied fingerprint always blocks the grant');
    rememberDesktopBrowser(browser.fingerprint,{directory});
    await manageE2eePeer(config,'trust',flagsFor,{...options,requireDesktopPolicyAutoApproval:true});
    const peer=vault.get().peers[0];
    assert.equal(peer.mode,'control');
    assert.deepEqual(peer.tools,DESKTOP_VIEW_TOOLS);
    assert.deepEqual(peer.desktopScope,viewScope);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('every explicit reapproval has a fresh peer grant generation without changing legacy grants',async()=>{
 const directory=await mkdtemp(path.join(tmpdir(),'remcp-e2ee-grant-generation-'));
 try{
  const owner=await createE2eeIdentity(),legacy=await createE2eeIdentity();
  const old={fingerprint:legacy.fingerprint,publicKey:legacy.publicKey,mode:'read',tools:['get_system_info'],label:'legacy'};
  const vault=fakeVault({version:1,deviceId:config.deviceId,pairing:e2eePairingBinding(config),
   identity:{publicKey:'test-device-only'},peers:[old]});
  await manageE2eePeer(config,'trust',flags(owner),{directory,vault});
  const first=vault.get().peers.find(p=>p.fingerprint===owner.fingerprint);
  assert.match(first.peerGrantId,/^[a-f0-9-]{36}$/);
  await manageE2eePeer(config,'revoke',{fingerprint:owner.fingerprint},{directory,vault});
  await manageE2eePeer(config,'trust',flags(owner),{directory,vault});
  const second=vault.get().peers.find(p=>p.fingerprint===owner.fingerprint);
  assert.notEqual(second.peerGrantId,first.peerGrantId);
  assert.deepEqual(vault.get().peers.find(p=>p.fingerprint===legacy.fingerprint),old);
 }finally{await rm(directory,{recursive:true,force:true});}
});
