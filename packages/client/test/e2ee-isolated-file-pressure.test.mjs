import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createE2eeIdentity,sealE2eeMessage,openE2eePacket,createE2eeReplayGuard} from '../src/agent-e2ee-crypto.mjs';
import {createAgentE2eeEndpoint} from '../src/agent-e2ee-endpoint.mjs';
import {createE2eeDeviceClient} from '../src/agent-e2ee-client.mjs';
import {createIsolatedFileRuntimePool} from '../src/agent-e2ee-file-runtime.mjs';
import {captureFileReadRootIdentity,FILE_READ_TOOLS} from '../src/e2ee-file-read-policy.mjs';
test('four maximum isolated transfers release confirmed ciphertext without evicting execution history',{skip:!['linux','darwin'].includes(process.platform),timeout:60000},async()=>{
const sandbox=await realpath(await mkdtemp(join(tmpdir(),'remcp-parallel-qa-')));
const peers=new Map(),fixtures=[],device=await createE2eeIdentity();
const main={mcp:{},runtimeDown:false,entry:[new URL('../runtime/src/index.mjs',import.meta.url),new URL('../../runtime/src/index.mjs',import.meta.url)].map(fileURLToPath).find(existsSync),callTimeoutMs:35000};
const getPeer=async fingerprint=>peers.get(fingerprint)||null;
const pool=createIsolatedFileRuntimePool({getMainRuntime:()=>main,getPeer});
const endpoint=createAgentE2eeEndpoint({identity:device,deviceId:'parallel-max-fixture',getPeer,getRuntimeState:()=>main,fileRuntimeProvider:pool});
let maxBuffered=0,frames=0;
try {
 for(let i=0;i<4;i++){
  const root=join(sandbox,'peer-'+i),path=join(root,'fixture.bin'),data=randomBytes(8*1024*1024),owner=await createE2eeIdentity();
  await mkdir(root);await writeFile(path,data);
  const grant={mode:'files-read-isolated',fileRoot:root,fileRootIdentity:await captureFileReadRootIdentity(root),fileGrantId:randomUUID(),tools:[...FILE_READ_TOOLS],fingerprint:owner.fingerprint,publicKey:owner.publicKey};
  peers.set(owner.fingerprint,grant);
  const client=createE2eeDeviceClient({identity:owner,deviceId:'parallel-max-fixture',pinnedDevice:device.fingerprint,requiredFileReadRoot:root,describe:async()=>endpoint.identity(),dispatch:async(packet,options)=>{
   const response=await endpoint.handle(packet,options),wire=JSON.stringify({packet,response});
   for(const f of fixtures){assert.ok(!wire.includes(f.root));assert.ok(!wire.includes(f.marker));}
   const pressure=endpoint.pressure();
   maxBuffered=Math.max(maxBuffered,pressure.bufferedBytes);
   assert.ok(pressure.bufferedBytes<=pressure.bufferLimitBytes);
   frames++;
   return response;
  }});
  fixtures.push({root,path,grant,client,owner,digest:createHash('sha256').update(data).digest('hex'),marker:data.subarray(0,48).toString('base64')});
 }
 const start=performance.now();
 await Promise.all(fixtures.map(async f=>{
  assert.deepEqual((await f.client.listTools()).tools.map(x=>x.name).sort(),[...FILE_READ_TOOLS].sort());
  const digest=createHash('sha256');
  let offset=0,chunks=0;
  while(offset<8*1024*1024){
   const reply=await f.client.callTool({name:'read_binary',arguments:{path:f.path,offset_bytes:offset,length_bytes:256*1024}});
   assert.notEqual(reply.isError,true);
   const p=JSON.parse(reply.content[0].text),data=Buffer.from(p.data,'base64');
   assert.equal(p.path,f.path);assert.equal(p.offsetBytes,offset);assert.equal(data.length,p.lengthBytes);assert.ok(data.length>0&&data.length<=256*1024);
   digest.update(data);offset+=data.length;chunks++;
  }
  assert.equal(offset,8*1024*1024);assert.equal(digest.digest('hex'),f.digest);
  console.log('PEER_TRANSFER_PASS',chunks,offset);
 }));
 assert.equal(endpoint.pressure().resultsCached,0);
 assert.equal(endpoint.pressure().bufferedBytes,0);
 for(const f of fixtures){const other=fixtures.find(x=>x!==f);await assert.rejects(f.client.callTool({name:'read_binary',arguments:{path:other.path,offset_bytes:0,length_bytes:1}}),/scope_unavailable/);}
 peers.delete(fixtures[0].grant.fingerprint);
 await assert.rejects(fixtures[0].client.callTool({name:'read_binary',arguments:{path:fixtures[0].path,offset_bytes:0,length_bytes:1}}));
 assert.ok(endpoint.pressure().resultsCached<=4);
 assert.ok(endpoint.pressure().executedEntries>=132);
 // The token is not an independent authorization, and release is not execution.
 const f=fixtures[1],other=fixtures[2],owner=f.owner,descriptor=endpoint.identity();
 const common={sender:owner,recipient:device.publicKey,pinnedRecipient:device.fingerprint,device:'parallel-max-fixture',
  epoch:descriptor.epoch,session:'release-security-session',call:'release-security-call',direction:'request'};
 const packet=async (body,overrides={})=>(await sealE2eeMessage({...common,...overrides,plaintext:JSON.stringify(body)}))[0];
 const body={method:'tools/list',params:{requiredFileReadRoot:f.root}};
 const response=await endpoint.handle(await packet(body));
 const decode=new TextDecoder(),replay=createE2eeReplayGuard();
 const open=async p=>JSON.parse(decode.decode(await openE2eePacket({receiver:owner,sender:device.publicKey,pinnedSender:device.fingerprint,
  device:'parallel-max-fixture',epoch:descriptor.epoch,session:common.session,call:common.call,direction:'response',packet:p,replay})));
 const result=await open(response.packet);
 assert.equal(typeof result.releaseToken,'string');
 const release={method:'result/release',params:{token:result.releaseToken}};
 await assert.rejects(endpoint.handle(await packet({method:'result/release',params:{token:'invalid'}})),/rejected/);
 await assert.rejects(endpoint.handle(await packet(release,{sender:other.owner})),/rejected/);
 await assert.rejects(endpoint.handle(await packet(release,{session:'another-session'})),/rejected/);
 const count=endpoint.pressure().executedEntries;
 const receipt=await endpoint.handle(await packet(release));
 assert.deepEqual(await open(receipt.packet),{released:true});
 assert.equal(endpoint.pressure().executedEntries,count);
 await assert.rejects(endpoint.handle(await packet(release)),/rejected/);
 await assert.rejects(endpoint.handle(await packet({method:'result/pull',params:{index:0}})),/rejected/);
 await assert.rejects(endpoint.handle(await packet(body)),/rejected/);
 console.log('PARALLEL_E2EE_PASS bytes=33554432 peers=4 frames='+frames+' elapsedMs='+Math.round(performance.now()-start)+' maxBuffered='+maxBuffered);
}finally{await endpoint.close();await pool.close();await rm(sandbox,{recursive:true,force:true});}

});
