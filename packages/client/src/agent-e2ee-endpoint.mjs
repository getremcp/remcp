// Device-side endpoint for opaque, authenticated tool traffic. No relay decryption key.
import { randomUUID,createHash } from 'node:crypto';
import { E2EE_PROTOCOL, E2EE_MESSAGE_LIMIT, E2EE_CHUNK_BYTES, E2EE_PACKET_LIMIT, openE2eePacket, sealE2eeMessage,
  createE2eeReplayGuard } from './agent-e2ee-crypto.mjs';
import {checkEnrollmentIntent,validEnrollmentCode,ENROLL_TTL_MS} from './e2ee-enrollment-code.mjs';
import {ISOLATED_FILE_READ_MODE,isFileReadMode,validFileReadGrant,fileReadToolAllowed,assertFileReadRuntime,assertFileReadArguments,assertFileReadRoot,WINDOWS_FILE_READ_MODE,WINDOWS_FILE_READ_TOOLS,validWindowsFileReadGrant,assertWindowsFileReadArguments} from './e2ee-file-read-policy.mjs';
import {TERMINAL_E2EE_TOOLS,isTerminalTool,exactTerminalTools} from './e2ee-terminal-scope.mjs';

const encode=new TextEncoder(), decode=new TextDecoder('utf-8',{fatal:true});
const deny=()=>{throw new Error('e2ee_request_rejected');};
const writeExperiment=()=>process.env.REMCP_E2EE_FILES_WRITE_EXPERIMENT==='1';
const WRITE_TOOLS=new Set(['files_write_begin','files_write_chunk','files_write_commit','files_write_abort']);
const TTL=120000, BUFFER_LIMIT=32*1024*1024, CALL_LIMIT=2048, ACTIVE_LIMIT=16, PACKET_LIMIT=32;
// Worst-case encoded response; reserve before any native side effect.
const reserveFor=bytes=>Math.ceil(bytes/E2EE_CHUNK_BYTES)*(E2EE_PACKET_LIMIT+1)+2;
const RESULT_RESERVE=reserveFor(E2EE_MESSAGE_LIMIT);
// The isolated worker has a bounded read-only catalog (including 256 KiB
// binary chunks). A tighter encrypted result cap permits independent grants
// to make progress while preserving the same total and Stop headroom.
const ISOLATED_FILE_RESULT_LIMIT=3*1024*1024;
const ISOLATED_FILE_RESERVE=reserveFor(ISOLATED_FILE_RESULT_LIMIT);
// These native handlers return only a bounded session identity / booleans.
// Preserve capacity for lifecycle traffic while large tool results are held.
const LIFECYCLE_TOOLS=new Set(['desktop_webrtc_stop','desktop_webrtc_heartbeat','desktop_webrtc_status']);
const LIFECYCLE_HEADROOM=1024*1024, LIFECYCLE_RESERVE=E2EE_PACKET_LIMIT+2;
// Reserve a separate slice for Stop. Status and heartbeat traffic cannot
// consume all of the lifecycle admission budget.
const STOP_HEADROOM=512*1024, STOP_CALL_RESERVE=32, LIFECYCLE_CALL_RESERVE=64;
const isLifecycle=request=>request?.method==='tools/call'&&LIFECYCLE_TOOLS.has(request.params?.name);
const policyOf=peer=>JSON.stringify([peer.fingerprint,peer.publicKey,peer.mode,
  peer.tools===undefined?null:[...new Set(peer.tools)].sort(),peer.fileRoot??null,peer.fileRootIdentity??null,peer.fileGrantId??null,
  peer.desktopScope?[peer.desktopScope.input===true,peer.desktopScope.clipboard===true]:null,
  peer.peerGrantId??null]);
const validPeerGrantId=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
// An absent scope is a legacy full desktop grant. An explicit scope narrows
// input and clipboard inside the same encrypted control RPC; it never widens.
const validDesktopScope=value=>value===undefined||Boolean(value&&typeof value==='object'&&
  !Array.isArray(value)&&Object.keys(value).sort().join(',')==='clipboard,input'&&
  typeof value.input==='boolean'&&typeof value.clipboard==='boolean');
const desktopInputAllowed=peer=>peer.desktopScope?.input!==false;
const desktopClipboardAllowed=peer=>desktopInputAllowed(peer)&&peer.desktopScope?.clipboard!==false;
// A desktop grant (view or control) authorizes the same screen offer. The
// browser may then request ICE inside HPKE; the relay never issues or sees it.
const desktopViewer=peer=>peer.mode==='control'&&
  (!Array.isArray(peer.tools)||peer.tools.includes('desktop_webrtc_offer'));
// Advertise the sealed-ICE argument only to a peer that may actually use it.
// This is an authenticated capability signal, not a relay-controlled flag.
const sealedIceCapability=tool=>{
  if(tool?.name!=='desktop_webrtc_status'||!tool.inputSchema||
      typeof tool.inputSchema!=='object'||Array.isArray(tool.inputSchema))return tool;
  return {...tool,inputSchema:{...tool.inputSchema,properties:{
    ...(tool.inputSchema.properties||{}),
    include_ice:{type:'boolean',description:'Request short-lived relay ICE credentials inside this authenticated encrypted response.'},
  }}};
};
// Encrypted terminal tools are permitted only by a distinct owner-local grant
// whose allowlist is exactly the fixed terminal toolset. Desktop and files
// grants can never reach these tools, even when a catalog advertises them.
const terminalGrant=peer=>peer.mode==='control'&&exactTerminalTools(peer.tools)&&
  peer.desktopScope===undefined;
// readOnlyHint comes from the mutable runtime catalog, not an authority.
// A read grant allows only specifically reviewed basic-status capabilities.
// Never infer new read powers from a forged annotation or overbroad OS grant.
const READ_SAFE_E2EE_TOOLS=new Set(['get_system_info','desktop_webrtc_status']);
export function createAgentE2eeEndpoint({identity,deviceId,getPeer,getRuntimeState,fileRuntimeProvider,invokeRuntimeTool,windowsFileAccess,now=Date.now,monotonicNow=()=>performance.now()}) {
  if(!identity?.keys||typeof getPeer!=='function'||typeof getRuntimeState!=='function')deny();
  const epoch=randomUUID(), replay=createE2eeReplayGuard();
  const uploads=new Map(), results=new Map(), executed=new Map(), active=new Map();
  const lifetime=new AbortController();
  let writeController=null;
  const writeFor=async()=>{if(!writeExperiment())deny();
    return writeController??=await (await import('./agent-e2ee-file-write.mjs')).createAgentE2eeFileWrite({now});};
  const scoped=peer=>isFileReadMode(peer.mode)||peer.mode===WINDOWS_FILE_READ_MODE;
  // The Windows provider must be installed by trusted local agent code. Neither
  // a relay request nor a stored peer record can enable this capability alone.
  const windowsState=peer=>{
    if(!validWindowsFileReadGrant(peer)||typeof windowsFileAccess?.getRuntimeState!=='function'||typeof windowsFileAccess?.assertCurrent!=='function')deny();
    const state=windowsFileAccess.getRuntimeState(peer);
    if(!state?.mcp||state.mcp===getRuntimeState()?.mcp||state.runtimeDown||typeof state.mcp.listTools!=='function'||typeof state.mcp.callTool!=='function')deny();
    return state;
  };
  // Dedicated providers never fall back to the ordinary RPC runtime.
  const runtimeFor=peer=>peer.mode===WINDOWS_FILE_READ_MODE?windowsState(peer)
    :peer.mode===ISOLATED_FILE_READ_MODE?fileRuntimeProvider?.get(peer)??{mcp:null,runtimeDown:true}
    :getRuntimeState();
  const assertRuntime=(peer,mcp)=>{const state=runtimeFor(peer);if(!mcp||state.runtimeDown||state.mcp!==mcp)deny();};
  const fileRuntimeIds=new WeakMap();
  const fileRuntimeId=(mcp,peer)=>{
    if(!mcp||(typeof mcp!=='object'&&typeof mcp!=='function'))deny();
    if(!fileRuntimeIds.has(mcp))fileRuntimeIds.set(mcp,randomUUID());
    return createHash('sha256').update(JSON.stringify([fileRuntimeIds.get(mcp),policyOf(peer)])).digest('hex');
  };
  // Pending offers are not authority. Only an explicit owner-local socket
  // confirmation may persist the limited read grant to the OS vault.
  const pendingEnrollments=new Map(),seenEnrollments=new Map(),approvals=new Map(),
    commitReceipts=new Map();
  let enrollmentListening=false,enrollmentHandler=null,enrollmentCancelHandler=null;
  let buffered=0,closed=false,inFlight=0,rejectedTotal=0;
  const key=p=>JSON.stringify([p.from,p.session,p.call]);
  function sweep() {
    const time=now();
    for(const map of [uploads,results])for(const [id,item] of map)if(item.expires<=time){
      buffered-=item.bytes;map.delete(id);
    }
    for(const [id,expiry] of executed)if(expiry<=time&&!active.has(id))executed.delete(id);
    for(const [id,item] of pendingEnrollments)if(item.expires<=time)pendingEnrollments.delete(id);
    for(const [id,expiry] of seenEnrollments)if(expiry<=time)seenEnrollments.delete(id);
    for(const [id,item] of commitReceipts)if(item.expires<=time)commitReceipts.delete(id);
  }
  const sweepTimer=setInterval(sweep,15_000);sweepTimer.unref?.();
  async function peerFor(p) {
    if(closed)deny();
    const peer=await getPeer(p?.from);
    if(closed||!peer||peer.fingerprint!==p.from||(!['read','control',WINDOWS_FILE_READ_MODE].includes(peer.mode)&&!isFileReadMode(peer.mode)&&!(peer.mode==='files-write'&&writeExperiment()))||
        typeof peer.publicKey!=='string'||
        (peer.peerGrantId!==undefined&&!validPeerGrantId(peer.peerGrantId))||
        !validDesktopScope(peer.desktopScope)||
        (peer.tools!==undefined&&(!Array.isArray(peer.tools)||peer.tools.length>64||
          peer.tools.some(name=>typeof name!=='string'||!/^[_a-z0-9]{1,80}$/.test(name))))||
        (isFileReadMode(peer.mode)&&!validFileReadGrant(peer)))deny();
    if(isFileReadMode(peer.mode)){
      try{await assertFileReadRoot(peer);}catch{deny();}
      if(closed)deny();
    }
    if(peer.mode===WINDOWS_FILE_READ_MODE){
      const state=windowsState(peer);
      if(await windowsFileAccess.assertCurrent(peer,state.mcp)!==true)deny();
      assertRuntime(peer,state.mcp);
      if(closed)deny();
    }
    if(peer.mode==='files-write'&&(!(await (await writeFor()).authorize(peer)).allowed||closed))deny();
    return {...peer,...(peer.tools===undefined?{}:{tools:[...peer.tools]})};
  }
  // A tool's readOnlyHint is advisory metadata, not a permission grant. A
  // read-only peer needs a separately approved, local per-tool allowlist too.
  const allowed=(tool,peer)=>Boolean(tool&&!WRITE_TOOLS.has(tool.name)&&!['prepare_maintenance_cleanup','quarantine_maintenance_files','list_maintenance_quarantine','prepare_maintenance_recovery','apply_maintenance_recovery'].includes(tool.name)&&(
    (peer.mode===WINDOWS_FILE_READ_MODE||!WINDOWS_FILE_READ_TOOLS.includes(tool.name))&&(isFileReadMode(peer.mode)?fileReadToolAllowed(tool,peer):peer.mode===WINDOWS_FILE_READ_MODE?validWindowsFileReadGrant(peer)&&WINDOWS_FILE_READ_TOOLS.includes(tool.name)&&tool.annotations?.readOnlyHint===true:peer.mode==='control'
      ?(isTerminalTool(tool.name)?terminalGrant(peer)&&peer.tools.includes(tool.name):
        terminalGrant(peer)?false:
        (!peer.tools||peer.tools.includes(tool.name))&&
        (tool.name!=='desktop_webrtc_control'||desktopInputAllowed(peer)))
      :(Array.isArray(peer.tools)&&peer.tools.includes(tool.name)&&
        READ_SAFE_E2EE_TOOLS.has(tool.name)&&!isTerminalTool(tool.name)&&
        tool.annotations?.readOnlyHint===true))));
  async function dispatch(request,peer,signal,assertPeer,started,fileRuntime) {
    if(peer.mode==='files-write')return (await writeFor()).handle(peer,request);
    const {mcp,runtimeDown,callTimeoutMs=110000}=runtimeFor(peer);
    if(!mcp||runtimeDown)throw new Error('runtime_unavailable');
    if(signal?.aborted)throw new Error('cancelled');
    // Authentication, catalog and invocation share one monotonic budget.
    // A slow vault/catalog must not reset the timeout before a side effect.
    const remaining=()=>{
      const timeout=Math.floor(callTimeoutMs-(monotonicNow()-started));
      if(!Number.isFinite(timeout)||timeout<=0)throw new Error('runtime_call_deadline_exceeded');
      return timeout;
    };
    const deadlineSignal=AbortSignal.any([signal,AbortSignal.timeout(remaining())]);
    const options=()=>({timeout:remaining(),signal:deadlineSignal});
    if(request.params?.requiredFileReadRoot!==undefined&&
      (!isFileReadMode(peer.mode)||request.params.requiredFileReadRoot!==peer.fileRoot))
      throw new Error('encrypted_file_scope_unavailable');
    if(request.params?.requiredFileRuntime!==undefined&&request.params?.requiredFileReadRoot===undefined)deny();
    if(isFileReadMode(peer.mode)){
      if(fileRuntime!==mcp)deny();
      if(request.params?.requiredFileReadRoot!==undefined){
        const required=request.params.requiredFileRuntime;
        if((required===undefined&&request.method!=='tools/list')||
          (required!==undefined&&required!==fileRuntimeId(mcp,peer)))throw new Error('e2ee_file_runtime_changed');
      }
      await assertFileReadRuntime(mcp,peer,options());
      await assertPeer();
      if(runtimeFor(peer).mcp!==mcp||runtimeFor(peer).runtimeDown)deny();
    }
    if(peer.mode===WINDOWS_FILE_READ_MODE){
      if(fileRuntime!==mcp)deny();
      if(request.method==='tools/list'){
        if(!request.params||Object.keys(request.params).length!==0)deny();
      }else if(request.method==='tools/call'){
        if(!request.params||Object.keys(request.params).sort().join(',')!=='arguments,name,requiredWindowsFileGrant,requiredWindowsFileRuntime'||
          request.params.requiredWindowsFileGrant!==peer.fileGrantId||request.params.requiredWindowsFileRuntime!==fileRuntimeId(mcp,peer))deny();
        assertWindowsFileReadArguments(request.params,peer);
      }else deny();
    }
    const catalog=await mcp.listTools(undefined,options());
    await assertPeer();
    deadlineSignal.throwIfAborted();
    remaining();
    const tools=(catalog?.tools||[]).filter(tool=>allowed(tool,peer));
    if(peer.mode===WINDOWS_FILE_READ_MODE){
      assertRuntime(peer,mcp);
      if(tools.length!==WINDOWS_FILE_READ_TOOLS.length||!WINDOWS_FILE_READ_TOOLS.every(name=>tools.some(t=>t.name===name)))deny();
      // Core constructs the encrypted scope receipt, never the relay/catalog.
      if(request.method==='tools/list')return {tools,windowsFileScope:{mode:WINDOWS_FILE_READ_MODE,version:1,root:peer.fileRoot,grantId:peer.fileGrantId,runtimeId:fileRuntimeId(mcp,peer)}};
    }
    if(isFileReadMode(peer.mode)&&request.method==='tools/list'){
      // The approved Linux scope travels only inside authenticated HPKE. It is
      // never added to the relay-visible identity descriptor.
      return {...catalog,tools,filesScope:{mode:peer.mode,root:peer.fileRoot,tools:[...peer.tools]}};
    }
    if(request.method==='tools/list')return {...catalog,
      tools:desktopViewer(peer)?tools.map(sealedIceCapability):tools};
    if(request.method!=='tools/call'||typeof request.params?.name!=='string'||
        !tools.some(tool=>tool.name===request.params.name))throw new Error('tool_not_authorized');
    // Desktop scope is enforced on the arguments, not only on the catalog.
    // The runtime maps one authenticated control RPC to OS input, so a
    // view-only or clipboard-less grant must not reach the native handler.
    if(peer.mode==='control'){
      const name=request.params.name,args=request.params.arguments;
      if(name==='desktop_webrtc_offer'&&args&&typeof args==='object'&&args.input_control===true&&
          !desktopInputAllowed(peer))throw new Error('desktop_input_not_authorized');
      if(name==='desktop_webrtc_status'&&args&&typeof args==='object'&&
          args.include_ice===true&&!desktopViewer(peer))
        throw new Error('desktop_ice_not_authorized');
      if(name==='desktop_webrtc_control'){
        if(!desktopInputAllowed(peer))throw new Error('desktop_input_not_authorized');
        const input=args?.input;
        if(input&&typeof input==='object'&&input.kind==='clipboard'&&!desktopClipboardAllowed(peer))
          throw new Error('desktop_clipboard_not_authorized');
      }
    }
    const params={name:request.params.name,arguments:request.params.arguments};
    if(isFileReadMode(peer.mode)){
      assertFileReadArguments(params,peer);
      if(runtimeFor(peer).mcp!==mcp||runtimeFor(peer).runtimeDown)deny();
    }
    const budget=options();
    // Windows reads must never route through the ordinary agent runtime or
    // its generic invocation hook, even when both runtimes are available.
    // The desktop-ICE authorization marker travels inside the runtime
    // options (stripped before dispatch) so the public client forwarding
    // lambda does not need a new parameter.
    const runtimeBudget=desktopViewer(peer)?{...budget,desktopIce:true}:budget;
    const result=await (peer.mode===WINDOWS_FILE_READ_MODE?mcp.callTool(params,budget):invokeRuntimeTool
      ?invokeRuntimeTool(mcp,params,runtimeBudget,peer.fingerprint)
      :mcp.callTool(params,budget));
    deadlineSignal.throwIfAborted();
    remaining();
    return result;
  }
  async function handle(packet,options={}) {
    // Bound all asynchronous work, including the OS vault and cryptography,
    // before a packet can allocate a native security subprocess or buffer.
    try{
      if(closed||inFlight>=PACKET_LIMIT)deny();
      inFlight++;
      try{return await handlePacket(packet,options);}
      finally{inFlight--;}
    }catch(error){
      rejectedTotal=Math.min(Number.MAX_SAFE_INTEGER,rejectedTotal+1);
      throw error;
    }
  }
  async function handlePacket(packet,{signal}={}) {
    const started=monotonicNow();
    sweep();
    signal=signal?AbortSignal.any([signal,lifetime.signal]):lifetime.signal;
    signal.throwIfAborted();
    const peer=await peerFor(packet);
    const policy=policyOf(peer);
    const assertPeer=async({allowCancelled=false}={})=>{
      lifetime.signal.throwIfAborted();
      if(!allowCancelled)signal.throwIfAborted();
      if(policyOf(await peerFor(packet))!==policy)deny();
      lifetime.signal.throwIfAborted();
      if(!allowCancelled)signal.throwIfAborted();
    };
    const clear=await openE2eePacket({receiver:identity,sender:peer.publicKey,
      pinnedSender:peer.fingerprint,packet,device:deviceId,session:packet.session,
      call:packet.call,direction:'request',epoch,replay,now:now()});
    await assertPeer();
    const id=key(packet);
    // Pulls are authenticated too. They retrieve only this peer/session/call.
    // A relay cannot execute a tool by manufacturing or replaying a pull.
    let singleRequest;
    if(packet.chunks===1){
      try{singleRequest=JSON.parse(decode.decode(clear));}catch{ /* full request validated below */ }
      const pull=singleRequest;
      // Only a verified isolated read recipient can release its own completed
      // ciphertext. Never remove the executed-call tombstone or active reservation.
      if(pull?.method==='result/release'){
        const saved=results.get(id);
        if(peer.mode!==ISOLATED_FILE_READ_MODE||Object.keys(pull).sort().join(',')!=='method,params'||
          !pull.params||Object.keys(pull.params).join(',')!=='token'||
          typeof pull.params.token!=='string'||!saved?.releaseToken||pull.params.token!==saved.releaseToken||
          saved.policy!==policy||saved.expires<=now()||!executed.has(id)||active.has(id))deny();
        assertRuntime(peer,saved.fileRuntime);
        if(results.get(id)!==saved)deny();
        results.delete(id);buffered-=saved.bytes;
        const receipt=await sealE2eeMessage({sender:identity,recipient:peer.publicKey,
          pinnedRecipient:peer.fingerprint,device:deviceId,session:packet.session,call:packet.call,
          direction:'response',epoch,plaintext:encode.encode(JSON.stringify({released:true})),now:now()});
        await assertPeer();assertRuntime(peer,saved.fileRuntime);
        return {packet:receipt[0]};
      }
      if(pull?.method==='result/pull'){
        if(Object.keys(pull).sort().join(',')!=='method,params'||
            !Number.isSafeInteger(pull.params?.index))deny();
        const saved=results.get(id), selected=saved?.packets[pull.params.index];
        if(!selected||pull.params.index<0)deny();
        if(saved.policy!==policy||results.get(id)!==saved||saved.expires<=now())deny();
        if(scoped(peer))assertRuntime(peer,saved.fileRuntime);
        return {packet:selected};
      }
    }
    if(executed.has(id)||active.has(id))deny();
    const lifecycle=clear.length<=16*1024&&isLifecycle(singleRequest);
    const stop=lifecycle&&singleRequest.params.name==='desktop_webrtc_stop';
    const limit=stop?BUFFER_LIMIT:BUFFER_LIMIT-(lifecycle?STOP_HEADROOM:LIFECYCLE_HEADROOM);
    const callLimit=CALL_LIMIT-(stop?0:lifecycle?STOP_CALL_RESERVE:LIFECYCLE_CALL_RESERVE);
    const activeLimit=ACTIVE_LIMIT-(stop?0:lifecycle?2:4);
    let upload=uploads.get(id);
    if(!upload){
      // A complete, small Stop request never needs to occupy an upload slot.
      if(packet.chunk!==0||(!stop&&uploads.size>=32)||buffered+clear.length>limit)deny();
      upload={parts:[],bytes:0,chunks:packet.chunks,expires:packet.expires,policy};
      uploads.set(id,upload);
    }
    if(upload.policy!==policy||upload.expires<=now()||packet.expires<=now()||
        packet.chunk!==upload.parts.length||packet.chunks!==upload.chunks||
        upload.bytes+clear.length>E2EE_MESSAGE_LIMIT||buffered+clear.length>limit)deny();
    upload.parts.push(clear);upload.bytes+=clear.length;buffered+=clear.length;
    upload.expires=Math.min(upload.expires,packet.expires);
    if(upload.parts.length<upload.chunks)return {accepted:true};
    uploads.delete(id);
    const isolatedFile=peer.mode===ISOLATED_FILE_READ_MODE;
    const resultLimit=lifecycle?E2EE_CHUNK_BYTES:isolatedFile?ISOLATED_FILE_RESULT_LIMIT:E2EE_MESSAGE_LIMIT;
    const responseReserve=lifecycle?LIFECYCLE_RESERVE:isolatedFile?ISOLATED_FILE_RESERVE:RESULT_RESERVE;
    if(executed.size>=callLimit||active.size>=activeLimit||buffered+responseReserve>limit){buffered-=upload.bytes;deny();}
    const reservation=upload.bytes+responseReserve;
    active.set(id,reservation);buffered+=responseReserve;
    // Reserve synchronously before awaiting the runtime: concurrent fresh
    // ciphertext for the same call ID must never repeat a side effect.
    executed.set(id,now()+TTL+15000);
    try {
      let result;
      let fileRuntime=scoped(peer)?runtimeFor(peer).mcp:null;
      try {
        const body=new Uint8Array(upload.bytes);let offset=0;
        for(const part of upload.parts){body.set(part,offset);offset+=part.length;}
        const request=JSON.parse(decode.decode(body));
        if(!request||Object.keys(request).some(name=>!['method','params'].includes(name)))deny();
        // Only a freshly authenticated catalog request can start a private
        // worker. A result pull or ordinary tool call cannot start one.
        if(peer.mode===ISOLATED_FILE_READ_MODE&&request.method==='tools/list'&&
          request.params?.requiredFileRuntime===undefined&&
          (request.params?.requiredFileReadRoot===undefined||request.params.requiredFileReadRoot===peer.fileRoot)){
          await assertPeer();
          const budget=Math.floor((getRuntimeState().callTimeoutMs??110000)-(monotonicNow()-started));
          if(!Number.isFinite(budget)||budget<=0)throw new Error('runtime_call_deadline_exceeded');
          const startupSignal=AbortSignal.any([signal,AbortSignal.timeout(budget)]);
          await fileRuntimeProvider?.ensure(peer,{signal:startupSignal,assertActive:assertPeer});
          startupSignal.throwIfAborted();
          await assertPeer();
          fileRuntime=runtimeFor(peer).mcp;
        }
        result={result:await dispatch(request,peer,signal,assertPeer,started,fileRuntime),
          ...(request.params?.requiredFileReadRoot!==undefined?{fileReadRoot:peer.fileRoot,fileRuntimeId:fileRuntimeId(fileRuntime,peer)}:{})};
      } catch(error) {
        result={error:{message:signal?.aborted?'cancelled':String(error?.message||'tool_failed').slice(0,512)}};
      }
      if(signal.aborted)result={error:{message:'cancelled'}};
      const allowCancelled=result.error?.message==='cancelled';
      // No authority leaves the endpoint until the fresh post-seal check.
      // Avoid an extra OS-vault process before a purely local encryption step.
      lifetime.signal.throwIfAborted();
      // The token is inside the authenticated response, after the result.
      // Old clients ignore it; old agents never advertise it.
      let releaseToken=isolatedFile&&!result.error&&result.fileReadRoot===peer.fileRoot?randomUUID():undefined;
      let plaintext=encode.encode(JSON.stringify({...result,...(releaseToken?{releaseToken}:{})}));
      if(plaintext.length>resultLimit){
        releaseToken=undefined;
        plaintext=encode.encode(JSON.stringify({error:{message:'e2ee_result_too_large'}}));
      }
      const packets=await sealE2eeMessage({sender:identity,recipient:peer.publicKey,
        pinnedRecipient:peer.fingerprint,device:deviceId,session:packet.session,call:packet.call,
        direction:'response',epoch,plaintext,now:now()});
      await assertPeer({allowCancelled});
      if(scoped(peer))assertRuntime(peer,fileRuntime);
      const bytes=encode.encode(JSON.stringify(packets)).length;
      if(bytes>responseReserve)deny();
      results.set(id,{packets,bytes,policy,fileRuntime,releaseToken,expires:now()+TTL});buffered+=bytes;
      return {packet:packets[0]};
    } finally {
      if(active.delete(id)){buffered-=reservation;if(!closed)executed.set(id,now()+TTL+15000);}
    }
  }
  return Object.freeze({
    identity:()=>({version:E2EE_PROTOCOL,device:deviceId,publicKey:identity.publicKey,
      fingerprint:identity.fingerprint,epoch}),
    handle,
    // Owner-local diagnostic only: no per-call identities, timings or plaintext.
    // This accounts retained bytes and in-flight response reservations, not the complete heap.
    pressure(){
      sweep();
      return Object.freeze({uploadsPending:uploads.size,resultsCached:results.size,
        executedEntries:executed.size,bufferedBytes:buffered,
        bufferLimitBytes:BUFFER_LIMIT,rejectedTotal});
    },
    // The agent calls this only once the owner-private local approval socket
    // is actually listening; no approval is possible through the remote RPC.
    setEnrollmentListening:value=>{enrollmentListening=value===true;},
    setEnrollmentHandler:handler=>{enrollmentHandler=typeof handler==='function'?handler:null;},
    setEnrollmentCancelHandler:handler=>{enrollmentCancelHandler=typeof handler==='function'?handler:null;},
    rejectEnrollment:code=>pendingEnrollments.delete(code),
    async offerEnrollment(intent){
      if(closed||!enrollmentListening)deny();
      sweep();
      const code=await checkEnrollmentIntent(intent,{device:deviceId,
        publicKey:identity.publicKey,fingerprint:identity.fingerprint,epoch,now:now()});
      if(closed||!enrollmentListening||pendingEnrollments.size+approvals.size>=8||seenEnrollments.size>=128||
          pendingEnrollments.has(code)||approvals.has(code)||seenEnrollments.has(intent.nonce))deny();
      const expires=Math.min(intent.createdAt+ENROLL_TTL_MS,now()+ENROLL_TTL_MS);
      seenEnrollments.set(intent.nonce,expires);
      pendingEnrollments.set(code,{intent,expires});
      if(enrollmentHandler)void Promise.resolve().then(()=>{
        // A cancellation may arrive before the queued native dialog starts.
        if(pendingEnrollments.has(code))return enrollmentHandler({intent,code});
      }).catch(()=>{pendingEnrollments.delete(code);});
      // Never return a verification code from the server. The browser derives
      // it independently from its own key, device descriptor and nonce.
      return {pending:true};
    },
    pendingEnrollments:()=>{
      sweep();return [...pendingEnrollments.values()].map(({intent,expires})=>({
        fingerprint:intent.fingerprint,permission:intent.permission??null,expires}));
    },
    async cancelEnrollment(intent){
      if(closed||!enrollmentListening)deny();
      sweep();
      const code=await checkEnrollmentIntent(intent,{device:deviceId,
        publicKey:identity.publicKey,fingerprint:identity.fingerprint,epoch,now:now()});
      const entry=pendingEnrollments.get(code),approval=approvals.get(code),
        receipt=commitReceipts.get(code);
      const active=entry?.intent||approval?.intent||receipt?.intent;
      if(active&&(active.nonce!==intent.nonce||
          active.publicKey!==intent.publicKey))deny();
      // A started vault write may have committed even if its acknowledgement
      // was lost. Cancelling its old nonce must never claim remote revocation.
      if(receipt)return {cancelled:false};
      // Before vault commit, cancellation fences the owner grant. Once the
      // irreversible OS-vault write begins, cancellation cannot revoke it.
      if(approval&&!approval.committing)
        approval.controller.abort(new Error('enrollment_cancelled'));
      // A signed-in browser can cancel its own offer, including when the
      // cancel races ahead of the offer. The nonce tombstone blocks replays.
      if(seenEnrollments.size>=128&&!seenEnrollments.has(intent.nonce))deny();
      seenEnrollments.set(intent.nonce,intent.createdAt+ENROLL_TTL_MS);
      pendingEnrollments.delete(code);
      if(entry&&enrollmentCancelHandler){try{enrollmentCancelHandler(code);}catch{}}
      // This only cancels pending enrollment; an already committed owner
      // grant must be separately revoked on the local device.
      return {cancelled:approval?.committing!==true};
    },
    async approveEnrollment(code,persist){
      sweep();
      if(closed||!enrollmentListening||!validEnrollmentCode(code)||typeof persist!=='function')deny();
      const entry=pendingEnrollments.get(code);
      if(!entry)deny();
      // Claim exactly once before vault I/O. A timeout or failure must not
      // allow a concurrent process to authorize the same request again.
      pendingEnrollments.delete(code);
      const controller=new AbortController();
      const assertActive=()=>{
        controller.signal.throwIfAborted();
        if(closed||now()>=entry.expires)deny();
      };
      const approval={intent:entry.intent,controller,committing:false};
      const beginCommit=()=>{
        assertActive();approval.committing=true;
        // Record before the irreversible owner-vault operation: a write may
        // succeed even if the vault API later loses its acknowledgement.
        commitReceipts.set(code,{intent:entry.intent,expires:entry.expires});
      };
      approvals.set(code,approval);
      try{
        assertActive();
        await persist(entry.intent,{signal:controller.signal,assertActive,beginCommit});
        // A completed write is not undone by a late cancellation. Only a
        // grant that has not entered commit may still be rejected here.
        if(!approval.committing){
          assertActive();
          commitReceipts.set(code,{intent:entry.intent,expires:entry.expires});
        }
        return {approved:true};
      }finally{approvals.delete(code);}
    },
    close(){closed=true;clearInterval(sweepTimer);lifetime.abort(new Error("e2ee_endpoint_closed"));enrollmentListening=false;enrollmentHandler=null;enrollmentCancelHandler=null;
      try{writeController?.close();}catch{}writeController=null;
      for(const approval of approvals.values())if(!approval.committing)
        approval.controller.abort(new Error('enrollment_closed'));
      approvals.clear();pendingEnrollments.clear();seenEnrollments.clear();
      commitReceipts.clear();
      uploads.clear();results.clear();executed.clear();active.clear();buffered=0;},
  });
}
