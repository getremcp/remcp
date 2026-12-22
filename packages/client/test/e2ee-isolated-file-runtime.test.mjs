import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,realpath,rm,rename,readdir,readFile,link,unlink,truncate} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import http from 'node:http';
import {WebSocketServer} from 'ws';
import {fileURLToPath} from 'node:url';
import {createE2eeIdentity,exportE2eeIdentity} from '../src/agent-e2ee-crypto.mjs';
import {createAgentE2eeEndpoint} from '../src/agent-e2ee-endpoint.mjs';
import {createE2eeDeviceClient} from '../src/agent-e2ee-client.mjs';
import {createIsolatedFileRuntimePool} from '../src/agent-e2ee-file-runtime.mjs';
import {captureFileReadRootIdentity,FILE_READ_TOOLS,validFileReadGrant} from '../src/e2ee-file-read-policy.mjs';
import {manageE2eePeer,e2eePairingBinding} from '../src/cli/e2ee-identity.mjs';

const posix={skip:!['linux','darwin'].includes(process.platform),timeout:45000};
const entry=[new URL('../runtime/src/index.mjs',import.meta.url),new URL('../../runtime/src/index.mjs',import.meta.url)].map(fileURLToPath).find(existsSync);
const tools=[...FILE_READ_TOOLS];
async function setup(t){
 const sandbox=await realpath(await mkdtemp(join(tmpdir(),'remcp-isolated-file-qa-')));
 t.after(()=>rm(sandbox,{recursive:true,force:true}));
 const root=join(sandbox,'allowed'),outside=join(sandbox,'outside');
 await mkdir(root);await mkdir(outside);
 await writeFile(join(root,'note.txt'),'isolated confidential fixture');
 await writeFile(join(outside,'secret.txt'),'never expose');
 await symlink(join(outside,'secret.txt'),join(root,'escape.txt'));
 const device=await createE2eeIdentity(),owner=await createE2eeIdentity();
 const grant={mode:'files-read-isolated',fileRoot:root,fileRootIdentity:await captureFileReadRootIdentity(root),
   fileGrantId:crypto.randomUUID(),tools,fingerprint:owner.fingerprint,publicKey:owner.publicKey};
 return {sandbox,root,outside,device,owner,grant};
}

test('new isolated grant is explicit owner-vault authority; legacy and malformed grants never upgrade',posix,async t=>{
 const {sandbox,root,owner,grant}=await setup(t);
 assert.equal(validFileReadGrant(grant),true);
 assert.equal(validFileReadGrant({...grant,mode:'control'}),false);
 const config={deviceId:'synthetic-device',deviceToken:'synthetic-token',serverUrl:'https://remcp.site'};
 let record={deviceId:config.deviceId,pairing:e2eePairingBinding(config),peers:[]};
 const vault={read:async()=>structuredClone(record),write:async next=>{record=structuredClone(next)}};
 const flags={'public-key':owner.publicKey,fingerprint:owner.fingerprint,root,tools:tools.join(',')};
 await manageE2eePeer(config,'trust',{...flags,mode:'files-read'},{directory:sandbox,vault});
 assert.equal(record.peers[0].mode,'files-read');
 await manageE2eePeer(config,'trust',{...flags,mode:'files-read-isolated'},{directory:sandbox,vault});
 assert.equal(record.peers[0].mode,'files-read-isolated');
 assert.equal(record.peers[0].fileRootIdentity,grant.fileRootIdentity);
 await assert.rejects(manageE2eePeer(config,'trust',{...flags,mode:'files-read-isolated',tools:'write_file'},{directory:sandbox,vault}),/allowlist/);
 assert.equal(record.peers[0].mode,'files-read-isolated');
});

test('isolated worker has only five read tools and internal attestation, even with unrestricted main runtime',posix,async t=>{
 const {root,grant}=await setup(t);
 let main={mcp:{},runtimeDown:false,entry};
 const pool=createIsolatedFileRuntimePool({getMainRuntime:()=>main});
 t.after(()=>pool.close());
 assert.equal(pool.get(grant).mcp,null);
 await assert.rejects(pool.ensure({...grant,mode:'files-read'}));
 const state=await pool.ensure(grant);
 assert.ok(state.mcp);
 const names=(await state.mcp.listTools()).tools.map(x=>x.name).sort();
 assert.deepEqual(names,[...tools,'get_runtime_info'].sort());
 const info=JSON.parse((await state.mcp.callTool({name:'get_runtime_info',arguments:{}})).content[0].text);
 assert.equal(info.policy.unrestricted,false);
 assert.deepEqual(info.policy.allowedRoots,[root]);
 assert.equal(info.policy.fileReadRootIdentity,grant.fileRootIdentity);
 const bad=await state.mcp.callTool({name:'write_file',arguments:{path:join(root,'note.txt'),content:'bad'}}).catch(()=>null);
 assert.ok(!bad||bad.isError===true);
 assert.equal((await state.mcp.callTool({name:'read_file',arguments:{path:join(root,'escape.txt')}})).isError,true);
 main={...main,mcp:{}};
 assert.equal(pool.get(grant).mcp,null);
 await pool.reset();
 assert.equal(pool.get(grant).mcp,null);
});

test('HPKE uses isolated provider only after authentication; legacy, outside path, writes, revocation and runtime replacement fail closed',posix,async t=>{
 const {root,outside,device,owner,grant}=await setup(t);
 let ordinaryCalls=0,peer=grant;
 const main={mcp:{listTools:async()=>{ordinaryCalls++;throw Error('main runtime must not be used')},callTool:async()=>{ordinaryCalls++;throw Error('main runtime must not be used')}},runtimeDown:false,entry};
 const pool=createIsolatedFileRuntimePool({getMainRuntime:()=>main});
 t.after(()=>pool.close());
 const endpoint=createAgentE2eeEndpoint({identity:device,deviceId:'isolated-file-qa',getPeer:async()=>peer,getRuntimeState:()=>main,fileRuntimeProvider:pool});
 t.after(()=>endpoint.close());
 const client=createE2eeDeviceClient({identity:owner,deviceId:'isolated-file-qa',pinnedDevice:device.fingerprint,requiredFileReadRoot:root,
  describe:async()=>endpoint.identity(),dispatch:async(packet,options)=>{
   assert.ok(!JSON.stringify(packet).includes(root));
   const reply=await endpoint.handle(packet,options);
   assert.ok(!JSON.stringify(reply).includes('isolated confidential fixture'));
   return reply;
  }});
 assert.equal(pool.get(grant).mcp,null);
 assert.deepEqual((await client.listTools()).tools.map(x=>x.name).sort(),[...tools].sort());
 const note=await client.callTool({name:'read_file',arguments:{path:join(root,'note.txt')}});
 assert.match(note.content[0].text,/isolated confidential fixture/);
 await assert.rejects(client.callTool({name:'read_file',arguments:{path:join(outside,'secret.txt')}}),/scope_unavailable/);
 await assert.rejects(client.callTool({name:'write_file',arguments:{path:join(root,'note.txt'),content:'bad'}}),/tool_not_authorized/);
 assert.equal(ordinaryCalls,0);
 const old=pool.get(grant).mcp;
 await pool.reset();
 await assert.rejects(client.callTool({name:'read_file',arguments:{path:join(root,'note.txt')}}));
 assert.equal(pool.get(grant).mcp,null);
 const fresh=createE2eeDeviceClient({identity:owner,deviceId:'isolated-file-qa',pinnedDevice:device.fingerprint,requiredFileReadRoot:root,describe:async()=>endpoint.identity(),dispatch:(packet,options)=>endpoint.handle(packet,options)});
 await fresh.listTools();assert.notEqual(pool.get(grant).mcp,old);
 peer=null;
 await assert.rejects(fresh.callTool({name:'read_file',arguments:{path:join(root,'note.txt')}}),/rejected/);
 assert.equal(ordinaryCalls,0);
});

test('isolated runtime refuses root replacement and does not open a stale grant',posix,async t=>{
 const {root,grant,sandbox}=await setup(t);
 const main={mcp:{},runtimeDown:false,entry};
 const pool=createIsolatedFileRuntimePool({getMainRuntime:()=>main});
 t.after(()=>pool.close());
 await rename(root,join(sandbox,'old'));await mkdir(root);
 await assert.rejects(pool.ensure(grant));
 assert.equal(pool.get(grant).mcp,null);
});

test('authenticated startup respects the original agent deadline and never starts on a direct tool request',posix,async t=>{
 const {root,device,owner,grant}=await setup(t);
 let starts=0,ordinaryCalls=0,clock=0;
 const provider={get:()=>({mcp:null,runtimeDown:true}),ensure:async()=>{starts++;throw Error('must not start')}};
 const endpoint=createAgentE2eeEndpoint({identity:device,deviceId:'deadline-file-qa',getPeer:async()=>grant,
  getRuntimeState:()=>({mcp:{listTools:async()=>{ordinaryCalls++;return {tools:[]}}},runtimeDown:false,callTimeoutMs:5}),
  fileRuntimeProvider:provider,monotonicNow:()=>{clock+=10;return clock}});
 t.after(()=>endpoint.close());
 const client=createE2eeDeviceClient({identity:owner,deviceId:'deadline-file-qa',pinnedDevice:device.fingerprint,
  describe:async()=>endpoint.identity(),dispatch:(packet,options)=>endpoint.handle(packet,options)});
 await assert.rejects(client.callTool({name:'read_file',arguments:{path:join(root,'note.txt')}}));
 await assert.rejects(client.listTools());
 assert.equal(starts,0);
 assert.equal(ordinaryCalls,0);
});

test('same grant shares one worker, separate grants are bounded and reset invalidates all workers',posix,async t=>{
 const {grant}=await setup(t);
 const main={mcp:{},runtimeDown:false,entry,callTimeoutMs:35000};
 const pool=createIsolatedFileRuntimePool({getMainRuntime:()=>main});
 t.after(()=>pool.close());
 const [a,b]=await Promise.all([pool.ensure(grant),pool.ensure(grant)]);
 assert.equal(a.mcp,b.mcp);
 assert.equal(a.callTimeoutMs,35000);
 const other=await Promise.all(Array.from({length:3},async()=>{
   const owner=await createE2eeIdentity();
   const peer={...grant,fingerprint:owner.fingerprint,publicKey:owner.publicKey,fileGrantId:crypto.randomUUID()};
   return {peer,state:await pool.ensure(peer)};
 }));
 assert.equal(new Set([a.mcp,...other.map(v=>v.state.mcp)]).size,4);
 const fifth=await createE2eeIdentity();
 await assert.rejects(pool.ensure({...grant,fingerprint:fifth.fingerprint,publicKey:fifth.publicKey,fileGrantId:crypto.randomUUID()}),/scope_unavailable/);
 await pool.reset();
 assert.equal(pool.get(grant).mcp,null);
 for(const {peer} of other)assert.equal(pool.get(peer).mcp,null);
});

test('actual agent relay keeps unrestricted primary runtime separate from verified HPKE worker',posix,async t=>{
 const {sandbox,root,outside,device,owner,grant}=await setup(t);
 assert.ok(entry,'matching source runtime is required');
 const modules=join(sandbox,'modules'),pkg=join(modules,'@example','isolated-runtime');
 await mkdir(dirname(pkg),{recursive:true});
 await symlink(dirname(dirname(entry)),pkg);
 const npm=join(sandbox,'npm');
 await writeFile(npm,"#!/bin/sh\nprintf '%s\\n' '"+modules.replaceAll("'","'\\''")+"'\n",{mode:0o700});
 const configDir=join(sandbox,'config'),temp=join(sandbox,'temp');
 await mkdir(configDir);await mkdir(temp);
 const fixture=join(sandbox,'fixture.json');
 await writeFile(fixture,JSON.stringify({identity:await exportE2eeIdentity(device),grant}),{mode:0o600});
 const server=http.createServer((_,response)=>response.writeHead(404).end());
 const wss=new WebSocketServer({server});server.listen(0,'127.0.0.1');await once(server,'listening');
 let socket,seq=0;
 const frames=[],pending=new Map();
 wss.on('connection',s=>{socket=s;s.on('message',raw=>{
  const message=JSON.parse(raw.toString());frames.push(message);
  if(message.type==='response'&&pending.has(message.id)){
   const handler=pending.get(message.id);pending.delete(message.id);
   message.error?handler.reject(Error('agent_rejected')):handler.resolve(message.result);
  }
 });});
 async function rpc(method,params={}){
  const id='qa-'+(++seq);
  let timer;
  try{return await new Promise((resolve,reject)=>{
    pending.set(id,{resolve,reject});timer=setTimeout(()=>reject(Error('agent QA timeout')),15000);
    socket.send(JSON.stringify({type:'request',id,method,params}));
  });}finally{clearTimeout(timer);pending.delete(id);}
 }
 const config={deviceId:'synthetic-isolated-file-device',deviceToken:'synthetic-pairing-only',
  serverUrl:'http://127.0.0.1:'+server.address().port,allowInsecureTransport:true,
  requireE2ee:false,telemetryEnabled:false,autoUpdate:false,installReported:true,
  runtime:{kind:'npm',packageName:'@example/isolated-runtime',packageSpec:'@example/isolated-runtime@1.0.0',entry:'src/index.mjs'}};
 const launch=`
  import {runAgent} from ${JSON.stringify(new URL('../src/agent.mjs',import.meta.url).href)};
  import {importE2eeIdentity} from ${JSON.stringify(new URL('../src/agent-e2ee-crypto.mjs',import.meta.url).href)};
  import {readFile} from 'node:fs/promises';
  const file=process.env.QA_FIXTURE;
  const data=JSON.parse(await readFile(file,'utf8'));
  await runAgent(${JSON.stringify(config)},{prepareE2eeProfile:async()=>({
    identity:await importE2eeIdentity(data.identity),
    getPeer:async fingerprint=>{const current=JSON.parse(await readFile(file,'utf8'));return current.grant?.fingerprint===fingerprint?current.grant:null;}
  })});
 `;
 const child=spawn(process.execPath,['--input-type=module','--eval',launch],{
  env:{PATH:process.env.PATH||'/usr/bin:/bin',HOME:sandbox,TMPDIR:temp,
   REMCP_CONFIG_DIR:configDir,REMCP_NPM:npm,QA_FIXTURE:fixture,
   REMCP_RUNTIME_CONFIG_DIR:configDir,REMCP_RUNTIME_ALLOWED_ROOTS:root,
   REMCP_RUNTIME_UNRESTRICTED:'1',REMCP_RUNTIME_DISABLE_TELEMETRY:'1',
   REMCP_ALLOW_INSECURE_TRANSPORT:'true',REMCP_REQUIRE_E2EE:'0'},
  stdio:['ignore','pipe','pipe']});
 let logs='';child.stdout.on('data',v=>{logs+=v;});child.stderr.on('data',v=>{logs+=v;});
 try{
  const until=Date.now()+15000;
  while(!frames.some(m=>m.type==='metrics'&&m.runtimeState==='ready')){
   if(Date.now()>until||child.exitCode!==null)throw Error('agent failed to start: '+logs.slice(-1500));
   await new Promise(resolve=>setTimeout(resolve,30));
  }
  const main=JSON.parse((await rpc('tools/call',{name:'get_runtime_info',arguments:{}})).content[0].text);
  assert.equal(main.policy.unrestricted,true);
  assert.equal(main.policy.fileReadRootIdentity,null);
  const client=createE2eeDeviceClient({identity:owner,deviceId:config.deviceId,pinnedDevice:device.fingerprint,
   requiredFileReadRoot:root,describe:()=>rpc('e2ee/identity'),dispatch:packet=>rpc('e2ee/packet',{packet})});
  assert.deepEqual((await client.listTools()).tools.map(t=>t.name).sort(),[...tools].sort());
  assert.match((await client.callTool({name:'read_file',arguments:{path:join(root,'note.txt')}})).content[0].text,/isolated confidential fixture/);
  await assert.rejects(client.callTool({name:'read_file',arguments:{path:join(outside,'secret.txt')}}),/scope_unavailable/);
  await assert.rejects(client.callTool({name:'write_file',arguments:{path:join(root,'note.txt'),content:'bad'}}),/tool_not_authorized/);
  assert.equal(await readFile(join(root,'note.txt'),'utf8'),'isolated confidential fixture');
  assert.equal(JSON.stringify(frames.filter(m=>m.type==='response'&&m.result?.packet)).includes('isolated confidential fixture'),false);
  assert.equal(logs.includes('isolated confidential fixture'),false);
  assert.ok((await readdir(temp)).some(name=>name.startsWith('remcp-isolated-file-worker-')));
  await writeFile(fixture,JSON.stringify({grant:null}),{mode:0o600});
  await assert.rejects(client.callTool({name:'read_file',arguments:{path:join(root,'note.txt')}}),/agent_rejected/);
 }finally{
  if(child.exitCode===null&&child.signalCode===null){
   const exited=once(child,'exit',{signal:AbortSignal.timeout(7000)});
   child.kill('SIGTERM');await exited.catch(()=>child.kill('SIGKILL'));
  }
  for(const s of wss.clients)s.terminate();
  await new Promise(resolve=>wss.close(resolve));await new Promise(resolve=>server.close(resolve));
 }
 assert.ok(!(await readdir(temp)).some(name=>name.startsWith('remcp-isolated-file-worker-')),'worker config must be removed after agent stop');
});

test('four independent roots progress concurrently without weakening cross-root or revocation fences',posix,async t=>{
 const {sandbox,device}=await setup(t);
 const peers=new Map(),fixtures=[];
 const main={mcp:{},runtimeDown:false,entry};
 const getPeer=async fingerprint=>peers.get(fingerprint)||null;
 const pool=createIsolatedFileRuntimePool({getMainRuntime:()=>main,getPeer});
 t.after(()=>pool.close());
 const endpoint=createAgentE2eeEndpoint({identity:device,deviceId:'multi-peer-files',getPeer,getRuntimeState:()=>main,fileRuntimeProvider:pool});
 t.after(()=>endpoint.close());
 for(let i=0;i<4;i++){
  const root=join(sandbox,'peer-'+i),marker='isolated-private-peer-fixture-'+i;
  await mkdir(root);await writeFile(join(root,'same.txt'),marker);
  const owner=await createE2eeIdentity(),grant={mode:'files-read-isolated',fileRoot:root,fileRootIdentity:await captureFileReadRootIdentity(root),
   fileGrantId:crypto.randomUUID(),tools,fingerprint:owner.fingerprint,publicKey:owner.publicKey};
  peers.set(owner.fingerprint,grant);
  const client=createE2eeDeviceClient({identity:owner,deviceId:'multi-peer-files',pinnedDevice:device.fingerprint,requiredFileReadRoot:root,
   describe:async()=>endpoint.identity(),dispatch:async(packet,options)=>{
    const response=await endpoint.handle(packet,options);
    const wire=JSON.stringify({packet,response});
    for(const f of fixtures){assert.ok(!wire.includes(f.root));assert.ok(!wire.includes(f.marker));}
    return response;
   }});
  fixtures.push({grant,root,marker,client});
 }
 await Promise.all(fixtures.map(async f=>assert.deepEqual((await f.client.listTools()).tools.map(x=>x.name).sort(),[...tools].sort())));
 assert.equal(new Set(fixtures.map(f=>pool.get(f.grant).mcp)).size,4);
 await Promise.all(fixtures.map(async(f,i)=>{
  const reply=await f.client.callTool({name:'read_file',arguments:{path:join(f.root,'same.txt')}});
  assert.ok(reply.content[0].text.includes(f.marker));
  for(const other of fixtures.filter((_,j)=>j!==i)){
   assert.ok(!reply.content[0].text.includes(other.marker));
   await assert.rejects(f.client.callTool({name:'read_file',arguments:{path:join(other.root,'same.txt')}}),/scope_unavailable/);
  }
 }));
 assert.ok(endpoint.pressure().bufferedBytes<=endpoint.pressure().bufferLimitBytes);
 peers.delete(fixtures[0].grant.fingerprint);
 await assert.rejects(fixtures[0].client.callTool({name:'read_file',arguments:{path:join(fixtures[0].root,'same.txt')}}));
 for(const f of fixtures.slice(1))assert.ok(pool.get(f.grant).mcp);
});

test('isolated provider oversize responses are rejected inside encryption without changing global memory budget',posix,async t=>{
 const {root,device,owner,grant}=await setup(t);
 const marker='private-oversize-fixture';
 const catalog=tools.map(name=>({name,annotations:{readOnlyHint:true}}));
 const mcp={
  listTools:async()=>({tools:catalog}),
  callTool:async({name})=>name==='get_runtime_info'?{content:[{type:'text',text:JSON.stringify({runtime:{platform:'linux',configError:null},policy:{unrestricted:false,allowedRoots:[root],fileReadRootIdentity:grant.fileRootIdentity}})}]}:
   {content:[{type:'text',text:marker+'x'.repeat(3*1024*1024)}]}
 };
 const main={mcp:{},runtimeDown:false,entry},provider={get:()=>({mcp,runtimeDown:false}),ensure:async()=>({mcp,runtimeDown:false})};
 const endpoint=createAgentE2eeEndpoint({identity:device,deviceId:'oversize-file',getPeer:async()=>grant,getRuntimeState:()=>main,fileRuntimeProvider:provider});
 t.after(()=>endpoint.close());
 const client=createE2eeDeviceClient({identity:owner,deviceId:'oversize-file',pinnedDevice:device.fingerprint,requiredFileReadRoot:root,
  describe:async()=>endpoint.identity(),dispatch:async(packet,options)=>{
   const response=await endpoint.handle(packet,options);assert.ok(!JSON.stringify(response).includes(marker));return response;
  }});
 await client.listTools();
 await assert.rejects(client.callTool({name:'read_file',arguments:{path:join(root,'note.txt')}}),/e2ee_result_too_large/);
 assert.equal(endpoint.pressure().bufferLimitBytes,32*1024*1024);
 assert.ok(endpoint.pressure().bufferedBytes<1024*1024);
});

test('isolated directory JSON is descriptor-bound, bounded and never treats hostile names as rows',posix,async t=>{
 const {root,outside,device,owner,grant}=await setup(t);
 await mkdir(join(root,'subfolder'));
 await writeFile(join(root,'literal [DIR] name.txt'),'fixture');
 await writeFile(join(root,'fake\n[FILE] deceptive.txt'),'fixture');
 await writeFile(join(root,'bad\u202e.txt'),'fixture');
 for(const c of ['\u061c','\u200e','\u200f','\u0085'])await writeFile(join(root,'bad'+c+'.txt'),'fixture');
 await writeFile(join(root,'café.txt'),'fixture');
 const main={mcp:{},runtimeDown:false,entry};
 const pool=createIsolatedFileRuntimePool({getMainRuntime:()=>main});
 t.after(()=>pool.close());
 const endpoint=createAgentE2eeEndpoint({identity:device,deviceId:'structured-file-qa',getPeer:async()=>grant,getRuntimeState:()=>main,fileRuntimeProvider:pool});
 t.after(()=>endpoint.close());
 const client=createE2eeDeviceClient({identity:owner,deviceId:'structured-file-qa',pinnedDevice:device.fingerprint,requiredFileReadRoot:root,
  describe:async()=>endpoint.identity(),dispatch:async(packet,options)=>{
   assert.ok(!JSON.stringify(packet).includes(root));
   const reply=await endpoint.handle(packet,options);
   assert.ok(!JSON.stringify(reply).includes('literal [DIR] name.txt'));
   return reply;
  }});
 const listed=await client.listTools();
 assert.deepEqual(listed.tools.find(x=>x.name==='list_directory').inputSchema.properties.format.enum,['json','json-page']);
 const args={path:root,depth:1,format:'json'};
 const reply=await client.callTool({name:'list_directory',arguments:args});
 const result=JSON.parse(reply.content[0].text);
 assert.equal(result.version,1);assert.equal(result.path,root);assert.equal(result.truncated,false);
 assert.equal(result.omitted,6);
 assert.deepEqual(result.entries.find(e=>e.name==='literal [DIR] name.txt'),{name:'literal [DIR] name.txt',kind:'file'});
 assert.deepEqual(result.entries.find(e=>e.name==='subfolder'),{name:'subfolder',kind:'dir'});
 assert.deepEqual(result.entries.find(e=>e.name==='escape.txt'),{name:'escape.txt',kind:'link'});
 assert.ok(!result.entries.some(e=>/deceptive|bad/.test(e.name)));
 assert.ok(result.entries.some(e=>e.name==='café.txt'));
 for(const c of ['\u061c','\u200e','\u200f','\u0085','\u202e'])await assert.rejects(client.callTool({name:'read_binary',arguments:{path:join(root,'bad'+c+'.txt'),offset_bytes:0,length_bytes:1}}),/scope_unavailable/);
 const page=JSON.parse((await client.callTool({name:'list_directory',arguments:{...args,format:'json-page'}})).content[0].text);
 assert.equal(page.omitted,6);assert.ok(!page.entries.some(e=>/deceptive|bad/.test(e.name)));

 assert.equal(JSON.parse((await client.callTool({name:'list_directory',arguments:{...args,path:join(root,'subfolder')}})).content[0].text).entries.length,0);
 await assert.rejects(client.callTool({name:'list_directory',arguments:{...args,path:outside}}),/scope_unavailable/);
 await assert.rejects(client.callTool({name:'list_directory',arguments:{...args,depth:2}}),/scope_unavailable/);
 const legacy=await client.callTool({name:'list_directory',arguments:{path:root,depth:1}});
 assert.match(legacy.content[0].text,/\n\[DIR\] subfolder/);
});

test('isolated file metadata, digest and binary fragments attest the exact absolute request path',posix,async t=>{
 const {root,grant}=await setup(t);
 const main={mcp:{},runtimeDown:false,entry};
 const pool=createIsolatedFileRuntimePool({getMainRuntime:()=>main});
 t.after(()=>pool.close());
 const {mcp}=await pool.ensure(grant);
 const path=join(root,'note.txt');
 const ambiguous=join(root,'bad\u200f.txt');await writeFile(ambiguous,'fixture');
 for(const [name,args] of [['read_file',{}],['read_binary',{offset_bytes:0,length_bytes:1}],['get_file_info',{}],['hash_file',{algorithm:'sha256'}]]){
  const refused=await mcp.callTool({name,arguments:{path:ambiguous,...args}});
  assert.equal(refused.isError,true,name+' must independently refuse an ambiguous path');
 }
 const info=JSON.parse((await mcp.callTool({name:'get_file_info',arguments:{path}})).content[0].text);
 const binary=JSON.parse((await mcp.callTool({name:'read_binary',arguments:{path,offset_bytes:0,length_bytes:8}})).content[0].text);
 const hash=(await mcp.callTool({name:'hash_file',arguments:{path,algorithm:'sha256'}})).content[0].text;
 assert.equal(info.path,path);
 assert.equal(binary.path,path);
 assert.match(hash,/^sha256 [a-f0-9]{64}  /);
 assert.equal(hash.slice(73),path+' ('+info.size+' bytes)');
 // Metadata lookup must not open a second content stream to count lines.
 assert.equal(info.lineCount,undefined);
});

test('typed directory responses cap entries and reject aliased directories',posix,async t=>{
 const {root,grant}=await setup(t);
 const large=join(root,'large');await mkdir(large);
 await Promise.all(Array.from({length:270},(_,i)=>writeFile(join(large,'entry-'+i),'x')));
 const nested=join(root,'nested');await mkdir(nested);
 await symlink(nested,join(root,'alias'));
 const main={mcp:{},runtimeDown:false,entry};
 const pool=createIsolatedFileRuntimePool({getMainRuntime:()=>main});
 t.after(()=>pool.close());
 const {mcp}=await pool.ensure(grant);
 const result=await mcp.callTool({name:'list_directory',arguments:{path:large,depth:1,format:'json'}});
 const listing=JSON.parse(result.content[0].text);
 assert.equal(listing.entries.length,256);assert.equal(listing.truncated,true);
 assert.equal((await mcp.callTool({name:'list_directory',arguments:{path:join(root,'alias'),depth:1,format:'json'}})).isError,true);
});

test('encrypted directory pagination binds every page to the exact unchanged directory snapshot',posix,async t=>{
 const {root,grant,device,owner}=await setup(t);
 const large=join(root,'pages'),other=join(root,'other');
 await mkdir(large);await mkdir(other);
 await Promise.all(Array.from({length:270},(_,i)=>writeFile(join(large,'entry-'+String(i).padStart(3,'0')),'x')));
 await writeFile(join(large,'ambiguous\nname'),'x');
 const main={mcp:{},runtimeDown:false,entry};
 const pool=createIsolatedFileRuntimePool({getMainRuntime:()=>main});t.after(()=>pool.close());
 const endpoint=createAgentE2eeEndpoint({identity:device,deviceId:'paged-directory-qa',getPeer:async()=>grant,getRuntimeState:()=>main,fileRuntimeProvider:pool});t.after(()=>endpoint.close());
 const client=createE2eeDeviceClient({identity:owner,deviceId:'paged-directory-qa',pinnedDevice:device.fingerprint,requiredFileReadRoot:root,describe:async()=>endpoint.identity(),dispatch:async(packet,options)=>{
   assert.ok(!JSON.stringify(packet).includes('entry-269'));const reply=await endpoint.handle(packet,options);
   assert.ok(!JSON.stringify(reply).includes('entry-269'));return reply;
 }});
 const catalogue=await client.listTools();
 assert.ok(catalogue.tools.find(x=>x.name==='list_directory').inputSchema.properties.format.enum.includes('json-page'));
 const page=async(path,cursor)=>{const reply=await client.callTool({name:'list_directory',arguments:{path,depth:1,format:'json-page',...(cursor?{cursor}:{})}});assert.notEqual(reply.isError,true);return JSON.parse(reply.content[0].text);};
 const first=await page(large);assert.equal(first.version,2);assert.equal(first.total,270);assert.equal(first.omitted,1);assert.equal(first.offset,0);assert.equal(first.entries.length,15);assert.equal(first.previousCursor,null);assert.equal(first.truncated,false);
 let current=first;const names=[];
 while(true){names.push(...current.entries.map(e=>e.name));if(!current.nextCursor)break;current=await page(large,current.nextCursor);}
 assert.equal(names.length,270);assert.equal(new Set(names).size,270);assert.equal(names.at(-1),'entry-269');
 const second=await page(large,first.nextCursor);assert.equal(second.offset,15);
 assert.deepEqual((await page(large,second.previousCursor)).entries,first.entries);
 await assert.rejects(page(other,first.nextCursor));
 await writeFile(join(large,'entry-new'),'x');
 await assert.rejects(page(large,first.nextCursor));
 const refreshed=await page(large);assert.equal(refreshed.total,271);
 await assert.rejects(client.callTool({name:'list_directory',arguments:{path:large,depth:1,format:'json',cursor:first.nextCursor}}));
 await assert.rejects(client.callTool({name:'list_directory',arguments:{path:large,depth:1,format:'json-page',cursor:'invalid'}}));
});

test('encrypted paged listing reports its hard scan bound without inventing entries',posix,async t=>{
 const {root,grant}=await setup(t);
 const large=join(root,'capped-pages');await mkdir(large);
 for(let start=0;start<4100;start+=100)await Promise.all(Array.from({length:Math.min(100,4100-start)},(_,i)=>writeFile(join(large,'entry-'+String(start+i).padStart(4,'0')),'')));
 const main={mcp:{},runtimeDown:false,entry};
 const pool=createIsolatedFileRuntimePool({getMainRuntime:()=>main});t.after(()=>pool.close());
 const {mcp}=await pool.ensure(grant);
 const page=async(cursor)=>JSON.parse((await mcp.callTool({name:'list_directory',arguments:{path:large,depth:1,format:'json-page',...(cursor?{cursor}:{})}})).content[0].text);
 const first=await page();
 assert.equal(first.total,4096);assert.equal(first.omitted,0);assert.equal(first.truncated,true);
 assert.equal(first.entries.length,15);
 const last=await page(first.snapshot+':4095');
 assert.equal(last.offset,4095);assert.equal(last.entries.length,1);assert.equal(last.nextCursor,null);assert.equal(last.truncated,true);
 const legacy=await mcp.callTool({name:'list_directory',arguments:{path:large,depth:1}});
 assert.notEqual(legacy.isError,true);
 assert.equal(legacy.content[0].text.split('\n').filter(line=>line.startsWith('[FILE]')).length,256);
 assert.match(legacy.content[0].text,/directory listing truncated/);
});


test('isolated file grants refuse multiply linked files through every content and metadata tool',posix,async t=>{
 const {root,outside,device,owner,grant}=await setup(t);
 const target=join(root,'hardlink.txt');
 await link(join(outside,'secret.txt'),target);
 await link(join(outside,'secret.txt'),join(root,'hardlink.pdf'));
 const main={mcp:{},runtimeDown:false,entry};
 const pool=createIsolatedFileRuntimePool({getMainRuntime:()=>main});t.after(()=>pool.close());
 const endpoint=createAgentE2eeEndpoint({identity:device,deviceId:'hardlink-file-qa',getPeer:async()=>grant,getRuntimeState:()=>main,fileRuntimeProvider:pool});t.after(()=>endpoint.close());
 const client=createE2eeDeviceClient({identity:owner,deviceId:'hardlink-file-qa',pinnedDevice:device.fingerprint,requiredFileReadRoot:root,describe:async()=>endpoint.identity(),dispatch:async(packet,options)=>{
   const reply=await endpoint.handle(packet,options);assert.ok(!JSON.stringify(reply).includes('never expose'));return reply;
 }});
 await client.listTools();
 for(const [name,args] of [['read_file',{}],['read_binary',{offset_bytes:0,length_bytes:16}],['get_file_info',{}],['hash_file',{algorithm:'sha256'}]]){
  const result=await client.callTool({name,arguments:{path:target,...args}});
  assert.equal(result.isError,true,name+' must refuse hardlink');
  assert.ok(!JSON.stringify(result).includes('never expose'));
 }
 const pdf=await client.callTool({name:'read_file',arguments:{path:join(root,'hardlink.pdf')}});
 assert.equal(pdf.isError,true);
 for(const format of ['json','json-page']){
  const listing=JSON.parse((await client.callTool({name:'list_directory',arguments:{path:root,depth:1,format}})).content[0].text);
  assert.equal(listing.entries.find(e=>e.name==='hardlink.txt').kind,'special');
  assert.equal(listing.entries.find(e=>e.name==='hardlink.pdf').kind,'special');
 }
 const legacy=await client.callTool({name:'list_directory',arguments:{path:root,depth:1}});
 assert.match(legacy.content[0].text,/\[DENIED\] hardlink.txt/);
 assert.doesNotMatch(legacy.content[0].text,/\[FILE\] hardlink.txt/);
 await writeFile(join(root,'misleading\n[FILE] deceptive'),'fixture');
 const hostile=await client.callTool({name:'list_directory',arguments:{path:root,depth:1}});
 assert.doesNotMatch(hostile.content[0].text,/\[FILE\] deceptive/);
 assert.match(hostile.content[0].text,/ambiguous names were omitted/);
 await unlink(target);
 await writeFile(target,'new local file');
 const ordinary=await client.callTool({name:'read_file',arguments:{path:target}});
 assert.match(ordinary.content[0].text,/new local file/);
});


test('isolated content operations enforce the verified 8 MiB transfer bound before reading or hashing',posix,async t=>{
 const {root,grant}=await setup(t);
 const target=join(root,'oversize.txt');await writeFile(target,'');
 await truncate(target,8*1024*1024+1);
 const main={mcp:{},runtimeDown:false,entry};
 const pool=createIsolatedFileRuntimePool({getMainRuntime:()=>main});t.after(()=>pool.close());
 const {mcp}=await pool.ensure(grant);
 const info=JSON.parse((await mcp.callTool({name:'get_file_info',arguments:{path:target}})).content[0].text);
 assert.equal(info.size,8*1024*1024+1);
 for(const [name,args] of [['read_file',{}],['read_binary',{offset_bytes:0,length_bytes:16}],['hash_file',{algorithm:'sha256'}]]){
  assert.equal((await mcp.callTool({name,arguments:{path:target,...args}})).isError,true,name);
 }
 await truncate(target,8*1024*1024);
 const exact=await mcp.callTool({name:'hash_file',arguments:{path:target,algorithm:'sha256'}});
 assert.notEqual(exact.isError,true);assert.match(exact.content[0].text,/^sha256 [a-f0-9]{64}  /);
 const chunk=await mcp.callTool({name:'read_binary',arguments:{path:target,offset_bytes:0,length_bytes:256*1024}});
 assert.equal(JSON.parse(chunk.content[0].text).lengthBytes,256*1024);
 assert.equal((await mcp.callTool({name:'read_binary',arguments:{path:target,offset_bytes:0,length_bytes:256*1024+1}})).isError,true);
 assert.equal((await mcp.callTool({name:'hash_file',arguments:{path:target,algorithm:'md5'}})).isError,true);
 const small=join(root,'small.txt');await writeFile(small,'abc');
 assert.equal((await mcp.callTool({name:'read_binary',arguments:{path:small,offset_bytes:4,length_bytes:1}})).isError,true);
 assert.equal((await mcp.callTool({name:'read_binary',arguments:{path:small,offset_bytes:8*1024*1024+1,length_bytes:1}})).isError,true);
});
