import test,{after} from 'node:test';
import {mkdtempSync,mkdirSync,realpathSync,rmSync} from 'node:fs';
import {mkdir,rename,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {validFileReadRoot,validFileReadGrant,assertFileReadArguments,assertFileReadRuntime,assertAutoFileGrant,FILE_READ_TOOLS,captureFileReadRootIdentity} from '../src/e2ee-file-read-policy.mjs';
import {createE2eeIdentity,sealE2eeMessage} from '../src/agent-e2ee-crypto.mjs';
import {createAgentE2eeEndpoint} from '../src/agent-e2ee-endpoint.mjs';
import {createE2eeDeviceClient} from '../src/agent-e2ee-client.mjs';

const sandbox=realpathSync(mkdtempSync(join(tmpdir(),'remcp-file-scope-qa-')));
after(()=>rmSync(sandbox,{recursive:true,force:true}));
const root=join(sandbox,'approved');mkdirSync(root);
const rootIdentity=['linux','darwin'].includes(process.platform)?await captureFileReadRootIdentity(root):null;
const posix={skip:!['linux','darwin'].includes(process.platform)};
const grant={mode:'files-read',fileRoot:root,fileRootIdentity:rootIdentity,fileGrantId:crypto.randomUUID(),tools:[...FILE_READ_TOOLS]};
const reply=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
const policy={runtime:{platform:'linux',configError:null},policy:{unrestricted:false,allowedRoots:[root],fileReadRootIdentity:rootIdentity}};

test('scope roots and arguments are canonical and cannot select special or sibling paths',posix,()=>{
  for(const bad of ['/','/proc','/sys/a','/dev/null','/tmp/../etc','/tmp/qa/','//tmp/qa','relative','/tmp/qa\nfoo']){
    assert.equal(validFileReadRoot(bad),false,bad);
  }
  assert.equal(validFileReadGrant(grant),true);
  assert.equal(validFileReadGrant({...grant,tools:undefined}),false);
  assert.equal(validFileReadGrant({...grant,fileRootIdentity:undefined}),false);
  assert.equal(validFileReadGrant({...grant,fileGrantId:undefined}),false);
  assert.equal(validFileReadGrant({...grant,tools:['start_process']}),false);
  for(const path of [root,root+'/note.txt'])assert.doesNotThrow(()=>assertFileReadArguments({name:'read_file',arguments:{path}},grant));
  for(const path of ['/etc/passwd',root+'-sibling/x',root+'/../outside',root+'/./note',root+'//note','~/note']){
    assert.throws(()=>assertFileReadArguments({name:'read_file',arguments:{path}},grant),/scope_unavailable/);
  }
  for(const [name,args] of [['write_file',{path:root}],['list_directory',{path:root,depth:2}],['hash_file',{path:root,algorithm:'md5'}],
    ['read_binary',{path:root,offset_bytes:0,length_bytes:262145}],['read_binary',{path:root,length_bytes:5}],
    ['read_file',{path:root,extra:true}]]){
    assert.throws(()=>assertFileReadArguments({name,arguments:args},grant),/scope_unavailable/);
  }
});

test('automatic file grants require the captured root identity and the exact five tools',posix,()=>{
 const valid={expectedFileRootIdentity:rootIdentity,capturedFileRootIdentity:rootIdentity,
  mode:'files-read',root,tools:[...FILE_READ_TOOLS]};
 assert.doesNotThrow(()=>assertAutoFileGrant(valid));
 for(const change of [
  {capturedFileRootIdentity:'0'.repeat(64)},
  {expectedFileRootIdentity:undefined},
  {tools:FILE_READ_TOOLS.slice(0,4)},
  {tools:[...FILE_READ_TOOLS,'start_process']},
  {tools:[...FILE_READ_TOOLS,FILE_READ_TOOLS[0]]},
  {mode:'read'},
  {root:'/proc/fs'},
 ])assert.throws(()=>assertAutoFileGrant({...valid,...change}),/scope_unavailable/,JSON.stringify(change));
});

test('file scope fails closed if local runtime lacks the exact approved root policy',posix,async()=>{
  for(const invalid of [{...policy,policy:{unrestricted:true,allowedRoots:[root]}},
    {...policy,policy:{unrestricted:false,allowedRoots:[]}},
    {...policy,policy:{unrestricted:false,allowedRoots:[root,'/tmp/other']}},
    {...policy,policy:{unrestricted:false,allowedRoots:['/tmp/other']}},
    {...policy,runtime:{...policy.runtime,configError:'invalid config'}},
    {...policy,runtime:{...policy.runtime,platform:'win32'}},{}]){
    await assert.rejects(assertFileReadRuntime({callTool:async()=>reply(invalid)},grant,{}),/scope_unavailable/);
  }
  await assertFileReadRuntime({callTool:async()=>reply(policy)},grant,{});
});

async function fixture(t,approved=grant){
  const device=await createE2eeIdentity(),owner=await createE2eeIdentity(),id='file-scope-qa';
  let peer={...approved,fingerprint:owner.fingerprint,publicKey:owner.publicKey};
  let calls=0,localPolicy={...policy,policy:{...policy.policy,allowedRoots:[approved.fileRoot],fileReadRootIdentity:approved.fileRootIdentity}};
  const makeRuntime=()=>({
    listTools:async()=>({tools:[...FILE_READ_TOOLS,'start_process','get_runtime_info'].map(name=>({name,annotations:{readOnlyHint:true}}))}),
    callTool:async({name})=>{
      if(name==='get_runtime_info')return reply(localPolicy);
      calls++;return reply('x'.repeat(220000));
    }
  });
  let mcp=makeRuntime();
  const endpoint=createAgentE2eeEndpoint({identity:device,deviceId:id,getPeer:async()=>peer,getRuntimeState:()=>({mcp,runtimeDown:false})});
  t.after(()=>endpoint.close());
  let changedEpoch=false;
  const makeClient=requiredFileReadRoot=>createE2eeDeviceClient({identity:owner,deviceId:id,pinnedDevice:device.fingerprint,requiredFileReadRoot,describe:async()=>({...endpoint.identity(),...(changedEpoch?{epoch:'replacement-epoch'}:{})}),dispatch:(packet,options)=>endpoint.handle(packet,options)});
  const client=makeClient();
  const packet=async(body)=>(await sealE2eeMessage({sender:owner,recipient:device.publicKey,pinnedRecipient:device.fingerprint,
    device:id,epoch:endpoint.identity().epoch,session:'file-session',call:'file-call',direction:'request',plaintext:JSON.stringify(body)}))[0];
  return {endpoint,client,makeClient,changeEpoch:()=>{changedEpoch=true;},packet,calls:()=>calls,replace:()=>{mcp=makeRuntime();},setPeer:next=>{peer={...peer,...next};},setPolicy:next=>{localPolicy=next;}};
}
test('file-only endpoint denies unrelated tools, missing grants and changed runtime roots before reading',posix,async t=>{
  const f=await fixture(t);
  assert.deepEqual((await f.client.listTools()).tools.map(x=>x.name),FILE_READ_TOOLS);
  assert.equal(JSON.stringify(f.endpoint.identity()).includes(root),false,
   'the relay-visible identity descriptor never contains the approved root');
  for(const name of ['get_runtime_info','start_process','write_file']){
    await assert.rejects(f.client.callTool({name,arguments:{path:root+'/note'}}),/tool_not_authorized/);
  }
  await assert.rejects(f.client.callTool({name:'read_file',arguments:{path:root+'-sibling/note'}}),/scope_unavailable/);
  f.setPolicy({...policy,policy:{unrestricted:false,allowedRoots:[]}});
  await assert.rejects(f.client.callTool({name:'read_file',arguments:{path:root+'/note'}}),/scope_unavailable/);
  assert.equal(f.calls(),0);
});
test('a replaced runtime or changed root grant cannot release cached file response chunks',posix,async t=>{
  for(const mutate of [f=>f.replace(),f=>f.setPeer({fileRoot:'/tmp/new-root'})]){
    const f=await fixture(t);
    const first=await f.endpoint.handle(await f.packet({method:'tools/call',params:{name:'read_file',arguments:{path:root+'/note'}}}));
    assert.ok(first.packet.chunks>1);
    mutate(f);
    await assert.rejects(f.endpoint.handle(await f.packet({method:'result/pull',params:{index:1}})),/rejected/);
  }
});

test('required file scope authenticates the exact root, denies changed mode and refuses a new epoch',posix,async t=>{
  const f=await fixture(t),client=f.makeClient(root);
  const catalog=await client.listTools();
  assert.deepEqual(catalog.filesScope,{mode:'files-read',root,tools:[...FILE_READ_TOOLS]},
   'the approved scope is returned inside the encrypted tools/list response');
  assert.deepEqual(catalog.tools.map(x=>x.name),FILE_READ_TOOLS);
  await assert.rejects(f.makeClient('/tmp/other').listTools(),/scope_unavailable/);
  f.setPeer({mode:'control'});
  await assert.rejects(client.callTool({name:'read_file',arguments:{path:root+'/note'}}),/scope_unavailable/);
  assert.equal(f.calls(),0);
  f.setPeer({mode:'files-read'});
  await client.callTool({name:'read_file',arguments:{path:root+'/note'}});
  f.changeEpoch();
  await assert.rejects(client.listTools(),/file_session_changed/);
  assert.equal(f.calls(),1);
});

test('a verified file client cannot read across runtime replacement even with unchanged agent epoch',posix,async t=>{
  const f=await fixture(t),client=f.makeClient(root);
  await assert.rejects(client.callTool({name:'read_file',arguments:{path:root+'/note'}}),/file_session_unverified/);
  await client.listTools();
  await client.callTool({name:'read_file',arguments:{path:root+'/note'}});
  f.replace();
  await assert.rejects(client.listTools(),/file_runtime_changed/);
  await assert.rejects(client.callTool({name:'read_file',arguments:{path:root+'/note'}}),/file_runtime_changed/);
  assert.equal(f.calls(),1);
  const fresh=f.makeClient(root);
  await fresh.listTools();
  await fresh.callTool({name:'read_file',arguments:{path:root+'/note'}});
  assert.equal(f.calls(),2);
});

test('owner-approved directory identity denies symlink aliases and same-path replacement',posix,async t=>{
  const directory=join(sandbox,'replaceable'),moved=join(sandbox,'moved'),alias=join(sandbox,'alias');
  await mkdir(directory);await symlink(directory,alias);
  await assert.rejects(captureFileReadRootIdentity(alias),/scope_unavailable/);
  const approved={...grant,fileRoot:directory,fileRootIdentity:await captureFileReadRootIdentity(directory)};
  const f=await fixture(t,approved),client=f.makeClient(directory);
  await client.listTools();
  const first=await f.endpoint.handle(await f.packet({method:'tools/call',params:{name:'read_file',arguments:{path:directory+'/note'}}}));
  assert.ok(first.packet.chunks>1);
  await rename(directory,moved);await mkdir(directory);
  assert.notEqual(await captureFileReadRootIdentity(directory),approved.fileRootIdentity);
  await assert.rejects(f.endpoint.handle(await f.packet({method:'result/pull',params:{index:1}})),/rejected/);
  await assert.rejects(client.listTools(),/rejected/);
  assert.equal(f.calls(),1);
});

test('renewed local grant invalidates the previously authenticated file session',posix,async t=>{
  const f=await fixture(t),old=f.makeClient(root);
  await old.listTools();
  f.setPeer({fileGrantId:crypto.randomUUID()});
  await assert.rejects(old.callTool({name:'read_file',arguments:{path:root+'/note'}}),/file_runtime_changed/);
  assert.equal(f.calls(),0);
  const fresh=f.makeClient(root);await fresh.listTools();
  await fresh.callTool({name:'read_file',arguments:{path:root+'/note'}});
  assert.equal(f.calls(),1);
});
