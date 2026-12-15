// Owner-local isolated Linux file readers. No worker can be launched by an
// ordinary TLS request; only an authenticated, separately approved file grant.
import process from 'node:process';
import {mkdtemp,writeFile,rm,realpath,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {VERSION} from './version.mjs';
import {ISOLATED_FILE_READ_MODE,FILE_READ_TOOLS,validFileReadGrant,assertFileReadRoot,assertFileReadRuntime} from './e2ee-file-read-policy.mjs';

const unavailable=()=>Error('encrypted_file_scope_unavailable');
const absent=()=>({mcp:null,runtimeDown:true});
const keyOf=peer=>JSON.stringify([peer.fingerprint,peer.publicKey,peer.fileGrantId,peer.fileRoot,peer.fileRootIdentity,[...peer.tools].sort()]);
const eligible=peer=>peer?.mode===ISOLATED_FILE_READ_MODE&&validFileReadGrant(peer)&&/^[a-f0-9]{64}$/.test(peer.fingerprint||'')&&typeof peer.publicKey==='string'&&['linux','darwin'].includes(process.platform);
const expectedNames=[...FILE_READ_TOOLS,'get_runtime_info'].sort().join(',');

async function launch({entry,peer,signal,onClose}){
 let config,client,transport,closing;
 const close=()=>closing??=(async()=>{
   try{await client?.close();}finally{
     try{await transport?.close();}finally{if(config)await rm(config,{recursive:true,force:true});}
   }
 })();
 try{
   signal.throwIfAborted();
   await assertFileReadRoot(peer);
   const worker=join(dirname(entry),'e2ee-file-worker.mjs');
   if(await realpath(worker)!==worker||!(await lstat(worker)).isFile())throw unavailable();
   config=await mkdtemp(join(tmpdir(),'remcp-isolated-file-worker-'));
   // JSON preserves commas in paths; the runtime independently attests the
   // exact configured path and live descriptor, rejecting any normalization.
   await writeFile(join(config,'runtime.json'),JSON.stringify({
     allowedRoots:[peer.fileRoot],unrestricted:false,telemetryEnabled:false,dangerousCommands:'block'
   }),{mode:0o600,flag:'wx'});
   signal.throwIfAborted();
   const env={PATH:'/usr/bin:/bin',LANG:'C.UTF-8',REMCP_RUNTIME_CONFIG_DIR:config,
     REMCP_RUNTIME_UNRESTRICTED:'0',REMCP_RUNTIME_DISABLE_TELEMETRY:'1',REMCP_BROWSER_REMOTE_ENABLED:'0'};
   client=new Client({name:'remcp-isolated-files',version:VERSION},{versionNegotiation:{mode:'legacy'}});
   transport=new StdioClientTransport({command:process.execPath,args:[worker],env,stderr:'ignore',maxBufferSize:24*1024*1024});
   client.onclose=onClose;
   const deadline=AbortSignal.any([signal,AbortSignal.timeout(20000)]);
   const options={timeout:18000,signal:deadline};
   await client.connect(transport,options);
   if(client.getServerCapabilities()?.experimental?.['remcp/isolated-file-read']?.version!==1)throw unavailable();
   if(client.getServerVersion()?.version!==VERSION)throw unavailable();
   const catalog=await client.listTools(undefined,options);
   if(!Array.isArray(catalog?.tools)||catalog.tools.some(t=>t.annotations?.readOnlyHint!==true)||
     catalog.tools.map(t=>t.name).sort().join(',')!==expectedNames)throw unavailable();
   await assertFileReadRuntime(client,peer,options);
   deadline.throwIfAborted();
   return {mcp:client,close};
 }catch{
   await close().catch(()=>{});
   throw unavailable();
 }
}

// Abort a waiting RPC without aborting another authenticated caller's shared
// worker startup. The independent startup deadline still bounds the resource.
async function waitFor(promise,signal){
 if(!signal)return promise;
 signal.throwIfAborted();
 let abort;
 const cancelled=new Promise((_,reject)=>{
   abort=()=>reject(signal.reason);
   signal.addEventListener('abort',abort,{once:true});
 });
 try{return await Promise.race([promise,cancelled]);}
 finally{signal.removeEventListener('abort',abort);}
}

export function createIsolatedFileRuntimePool({getMainRuntime,getPeer}){
 if(typeof getMainRuntime!=='function')throw unavailable();
 const slots=new Map();
 let closed=false,resetting=null,sweeping=false;
 const main=()=>{
   const value=getMainRuntime();
   return !closed&&!resetting&&value?.mcp&&!value.runtimeDown&&typeof value.entry==='string'&&value.entry?value:null;
 };
 const same=(slot,state)=>state&&slot.generation===state.mcp&&slot.entry===state.entry;
 function retire(slot){
   if(slot.closing)return slot.closing;
   slot.ready=false;
   slot.closing=Promise.resolve().then(async()=>{
     await slot.start?.catch(()=>{});
     await slot.resource?.close();
   }).finally(()=>{if(slots.get(slot.key)===slot)slots.delete(slot.key);});
   slot.controller.abort();
   return slot.closing;
 }
 const sweep=setInterval(async()=>{
   if(sweeping||closed)return;
   sweeping=true;
   try{
     const state=main(),now=performance.now();
     await Promise.allSettled([...slots.values()].map(async slot=>{
       if(!same(slot,state)||now-slot.lastUsed>180000){await retire(slot);return;}
       if(typeof getPeer==='function'){
         let live;
         try{live=await getPeer(slot.fingerprint);}catch{}
         if(!eligible(live)||keyOf(live)!==slot.key)await retire(slot);
       }
     }));
   }finally{sweeping=false;}
 },15000);
 sweep.unref?.();
 function get(peer){
   if(!eligible(peer))return absent();
   const slot=slots.get(keyOf(peer)),state=main();
   if(!slot?.ready||slot.closing||!same(slot,state))return absent();
   slot.lastUsed=performance.now();
   return {mcp:slot.resource.mcp,runtimeDown:false,callTimeoutMs:state.callTimeoutMs};
 }
 async function ensure(peer,{signal,assertActive}={}){
   signal?.throwIfAborted();
   if(!eligible(peer)||!main())throw unavailable();
   await assertFileReadRoot(peer);
   await assertActive?.();
   signal?.throwIfAborted();
   const state=main();
   if(!state)throw unavailable();
   const key=keyOf(peer);
   let slot=slots.get(key);
   if(slot?.closing||slot&&!same(slot,state)){await waitFor(retire(slot),signal);slot=null;}
   // Retire old revisions for the same peer; never reuse an old root handle.
   for(const other of slots.values())if(other.key!==key&&other.fingerprint===peer.fingerprint)
     {await assertActive?.();await waitFor(retire(other),signal);}
   await assertActive?.();
   signal?.throwIfAborted();
   if(!same({generation:state.mcp,entry:state.entry},main()))throw unavailable();
   slot=slots.get(key);
   if(slot&&(slot.closing||!same(slot,state)))throw unavailable();
   if(!slot){
     if(slots.size>=4)throw unavailable();
     slot={key,fingerprint:peer.fingerprint,generation:state.mcp,entry:state.entry,controller:new AbortController(),
       ready:false,lastUsed:performance.now()};
     slots.set(key,slot);
     slot.start=(async()=>{
       slot.resource=await launch({entry:slot.entry,peer,signal:slot.controller.signal,
         onClose:()=>{void retire(slot).catch(()=>{});}});
       if(slot.controller.signal.aborted||!same(slot,main()))throw unavailable();
       slot.ready=true;
     })();
     void slot.start.catch(()=>retire(slot)).catch(()=>{});
   }
   await waitFor(slot.start,signal);
   await assertActive?.();
   signal?.throwIfAborted();
   const ready=get(peer);
   if(!ready.mcp)throw unavailable();
   return ready;
 }
 function reset(){
   if(!resetting)resetting=Promise.allSettled([...slots.values()].map(retire)).finally(()=>{resetting=null;});
   return resetting;
 }
 return Object.freeze({get,ensure,reset,async close(){closed=true;clearInterval(sweep);await reset();}});
}
