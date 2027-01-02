import test from 'node:test';
import assert from 'node:assert/strict';
import {callAgentRuntimeTool} from '../src/agent-media-ice.mjs';
import {validateDeviceIce} from '../src/webrtc-device-ice-contract.mjs';
const bindingCapability=()=>({experimental:{'remcp/native-control-peer':{version:1}}});
const sid='aaaaaaaa-1111-4111-8111-111111111111';
const config=()=>{const expiresAt=Math.floor(Date.now()/1000)+720;return {
 iceServers:[{urls:['turn:turn.remcp.site:3478?transport=tcp'],username:expiresAt+':'+'a'.repeat(32),credential:'A'.repeat(27)+'='}],
 expiresAt,ttlSeconds:720};};
test('agent fetches ICE as itself and forwards only validated local metadata to media runtime',async()=>{
 let captured,request;
 const ice=config();
 const result=await callAgentRuntimeTool({mcp:{getServerCapabilities:bindingCapability,callTool:async(p)=>{captured=p;return 'ok';}},
  params:{name:'desktop_webrtc_offer',arguments:{session_id:sid},_meta:{'remcp/native-ice':{evil:true}}},
  serverUrl:'https://remcp.site',deviceToken:'local-fixture-token',encrypted:true,encryptedPeer:'a'.repeat(64),
  fetchFn:async(url,options)=>{request={url:String(url),...options};return Response.json(ice);}});
 assert.equal(result,'ok');assert.equal(request.url,'https://remcp.site/api/agent-webrtc/native-ice');
 assert.equal(request.headers.Authorization,'Bearer local-fixture-token');
 assert.equal(request.redirect,'error');
 assert.deepEqual(JSON.parse(request.body),{session_id:sid,encrypted:true});
 assert.deepEqual(captured._meta,{'remcp/native-ice':ice,'remcp/native-control-peer':'a'.repeat(64)});
});
test('ordinary calls cannot inject private metadata and never fetch TURN',async()=>{
 let captured;
 await callAgentRuntimeTool({mcp:{getServerCapabilities:bindingCapability,callTool:async p=>{captured=p;}},params:{
  name:'read_file',arguments:{path:'fixture'},_meta:{'remcp/native-ice':config()}},
  fetchFn:async()=>{throw Error('Must not fetch');}});
 assert.equal(Object.hasOwn(captured,'_meta'),false);
});
test('expired, private destination, duplicate and oversized ICE fail before capture dispatch',async()=>{
 for(const mutate of [
  c=>{c.expiresAt=1;},
  c=>{c.iceServers[0].urls=['turn:localhost:3478?transport=tcp'];},
  c=>{c.iceServers[0].urls=['turn:169.254.169.254:3478?transport=udp'];},
  c=>{c.iceServers[0].urls.push(c.iceServers[0].urls[0]);},
  c=>{c.injected=true;},
 ]){
  const ice=config();mutate(ice);assert.throws(()=>validateDeviceIce(ice));
 }
 let calls=0;
 await assert.rejects(callAgentRuntimeTool({mcp:{getServerCapabilities:bindingCapability,callTool:async()=>{calls++;}},
  params:{name:'desktop_webrtc_offer',arguments:{session_id:sid}},
  serverUrl:'https://remcp.site',deviceToken:'fixture',encrypted:true,encryptedPeer:'a'.repeat(64),
  fetchFn:async()=>new Response('x'.repeat(4097))}),/Device TURN configuration unavailable/);
 assert.equal(calls,0);
});

test('native ICE credential fetch refuses arbitrary URL schemes and embedded credentials',async()=>{
 let outbound=0,toolCalls=0;
 for(const serverUrl of [
   'ftp://127.0.0.1:21',
   'file://localhost/tmp/pairing',
   'https://fixture:secret@remcp.site',
   'http://remcp.site',
 ]){
   await assert.rejects(callAgentRuntimeTool({
     mcp:{getServerCapabilities:bindingCapability,callTool:async()=>{toolCalls++;return 'should not dispatch';}},
     params:{name:'desktop_webrtc_offer',arguments:{session_id:sid}},
     serverUrl,deviceToken:'fixture-token',
     fetchFn:async()=>{outbound++;return Response.json(config());},
   }));
 }
 assert.equal(outbound,0,'never send Bearer tokens to untrusted schemes or credentials');
 assert.equal(toolCalls,0);
});


test('unavailable TURN endpoint cancels its HTTP error body before rejecting capture',async()=>{
 let cancelled=false,dispatched=0;
 const body=new ReadableStream({
  start(controller){controller.enqueue(new TextEncoder().encode('unavailable'));},
  cancel(){cancelled=true;},
 });
 await assert.rejects(callAgentRuntimeTool({
  mcp:{getServerCapabilities:bindingCapability,callTool:async()=>{dispatched++;}},
  params:{name:'desktop_webrtc_offer',arguments:{session_id:sid}},
  serverUrl:'https://remcp.site',deviceToken:'synthetic-test-token',
  fetchFn:async()=>new Response(body,{status:503}),
 }),/Device TURN configuration unavailable/);
 assert.equal(cancelled,true,'the failed HTTP response stream must be cancelled');
 assert.equal(dispatched,0,'no native desktop capture may start on ICE error');
});


test('cancelled desktop ICE preparation never starts capture if transport ignores AbortSignal',async()=>{
 for(const alreadyAborted of [true,false]){
  const controller=new AbortController();
  if(alreadyAborted)controller.abort();
  let fetched=0,dispatched=0;
  await assert.rejects(callAgentRuntimeTool({
   mcp:{getServerCapabilities:bindingCapability,callTool:async()=>{dispatched++;return 'should not start';}},
   params:{name:'desktop_webrtc_offer',arguments:{session_id:sid}},
   options:{signal:controller.signal},serverUrl:'https://remcp.site',
   deviceToken:'synthetic-test-token',
   fetchFn:async()=>{
    fetched++;
    if(!alreadyAborted)controller.abort();
    return Response.json(config());
   },
  }),/Device TURN configuration unavailable|Abort/);
  assert.equal(dispatched,0,'stopped desktop session cannot start capture');
  assert.equal(fetched,alreadyAborted?0:1,
   'an already cancelled operation must not contact the TURN service');
 }
});


test('STOP during native ICE body read rejects late valid credentials',async()=>{
 const controller=new AbortController();
 const bytes=new TextEncoder().encode(JSON.stringify(config()));
 let reads=0,dispatched=0;
 const response={ok:true,body:{getReader:()=>({
  read:async()=>{
   if(reads++===0){controller.abort();return {done:false,value:bytes};}
   return {done:true};
  },
  cancel:async()=>{},
 })}};
 await assert.rejects(callAgentRuntimeTool({
  mcp:{getServerCapabilities:bindingCapability,callTool:async()=>{dispatched++;}},
  params:{name:'desktop_webrtc_offer',arguments:{session_id:sid}},
  options:{signal:controller.signal},
  serverUrl:'https://remcp.site',deviceToken:'synthetic-test-token',
  fetchFn:async()=>response,
 }),/Device TURN configuration unavailable/);
 assert.equal(reads,2,'read and parse a valid response before detecting late STOP');
 assert.equal(dispatched,0,'the late STOP must block native desktop capture');
});

test('ICE expiry enforces exact maximum TTL and clock skew',()=>{
  const now=1_800_000_000_000;
  const candidate=(ttl,offset)=>{
    const value=config();value.ttlSeconds=ttl;value.expiresAt=now/1000+offset;
    value.iceServers[0].username=value.expiresAt+':'+'a'.repeat(32);return value;
  };
  for(const validate of [validateDeviceIce]){
    for(const ttl of [120,720,900]){
      const max=candidate(ttl,ttl+15);
      assert.deepEqual(validate(max,now),max);
      assert.throws(()=>validate(candidate(ttl,ttl+16),now));
      assert.deepEqual(validate(candidate(ttl,60),now),candidate(ttl,60));
      assert.throws(()=>validate(candidate(ttl,59),now));
    }
    for(const ttl of [119,901,NaN,Infinity])assert.throws(()=>validate(candidate(ttl,120),now));
    for(const expiry of [NaN,Infinity,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER+1]){
      const value=candidate(900,915);value.expiresAt=expiry;
      assert.throws(()=>validate(value,now));
    }
  }
});


test('recording admission refuses a duration outside the remote deadline before capture',async()=>{
  let dispatched=0;
  const mcp={getServerCapabilities:bindingCapability,callTool:async()=>{dispatched++;return 'ok';}};
  const call=(duration,timeout)=>callAgentRuntimeTool({mcp,
    params:{name:'record_screen',arguments:{duration_seconds:duration}},options:{timeout}});
  await assert.rejects(call(120,110000),/maximum 70 seconds/);
  await assert.rejects(call(5,40000),/maximum 0 seconds/);
  assert.equal(dispatched,0);
  assert.equal(await call(70,110000),'ok');
  assert.equal(await call(120,160000),'ok');
  assert.equal(dispatched,2);
});

test('hosted plaintext cannot start a control capture or send native input even with forged metadata',async()=>{
 let dispatched=0,ice=0;
 const mcp={getServerCapabilities:bindingCapability,callTool:async()=>{dispatched++;}};
 for(const params of [
  {name:'desktop_webrtc_offer',arguments:{session_id:sid,input_control:true}},
  {name:'desktop_webrtc_control',arguments:{session_id:sid,input:{seq:1,kind:'keyboard',shortcut:'Tab'}}}
 ]){
  await assert.rejects(callAgentRuntimeTool({mcp,params:{...params,_meta:{'remcp/native-control-peer':'a'.repeat(64)}},
    fetchFn:async()=>{ice++;return Response.json(config());}}),/encrypted_desktop_control_required/);
 }
 assert.equal(dispatched,0);assert.equal(ice,0);
 await callAgentRuntimeTool({mcp,params:{name:'desktop_webrtc_control',arguments:{session_id:sid}},encrypted:true,encryptedPeer:'a'.repeat(64)});
 assert.equal(dispatched,1);
});

test('trusted HPKE peer is forwarded for desktop input, never taken from caller metadata',async()=>{
 const peer='a'.repeat(64),forged='b'.repeat(64),received=[];
 const mcp={getServerCapabilities:bindingCapability,callTool:async p=>{received.push(p);}};
 const params={name:'desktop_webrtc_control',arguments:{session_id:sid,input:{seq:1}},
  _meta:{'remcp/native-control-peer':forged}};
 await callAgentRuntimeTool({mcp,params,encrypted:true,encryptedPeer:peer});
 assert.deepEqual(received[0]._meta,{'remcp/native-control-peer':peer});
 await assert.rejects(callAgentRuntimeTool({mcp,params}),/encrypted_desktop_control_required/);
 await callAgentRuntimeTool({mcp,params:{...params,name:'desktop_webrtc_status'}});
 assert.equal(received[1]._meta,undefined);
 await assert.rejects(callAgentRuntimeTool({mcp,params,encrypted:true}),/encrypted desktop peer/);
 await assert.rejects(callAgentRuntimeTool({mcp,params,encrypted:true,encryptedPeer:'invalid'}),/encrypted desktop peer/);
 assert.equal(received.length,2);
});

test('sealed status ICE is desktop-authorized, strips its agent-only argument and merges inside the reply',async()=>{
 let captured,fetched=0,request;
 const result=await callAgentRuntimeTool({
  mcp:{callTool:async params=>{captured=params;
   return {content:[{type:'text',text:JSON.stringify({ok:true})}]};}},
  params:{name:'desktop_webrtc_status',arguments:{include_ice:true}},
  serverUrl:'https://remcp.site',deviceToken:'fixture-token',encrypted:true,
  encryptedPeer:'a'.repeat(64),options:{desktopIce:true},
  fetchFn:async(url,options)=>{fetched++;request={url:String(url),...options};
   return Response.json(config());}});
 assert.deepEqual(JSON.parse(result.content[0].text),{ok:true,ice:config()});
 assert.deepEqual(captured.arguments,{});
 assert.equal(fetched,1);
 assert.equal(request.url,'https://remcp.site/api/agent-webrtc/native-ice');
 assert.equal(request.headers.Authorization,'Bearer fixture-token');
 const body=JSON.parse(request.body);
 assert.match(body.session_id,/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
 assert.equal(body.encrypted,true);
});
test('status ICE without a desktop grant is refused before runtime or TURN',async()=>{
 let calls=0,fetched=0;
 await assert.rejects(callAgentRuntimeTool({
  mcp:{callTool:async()=>{calls++;}},
  params:{name:'desktop_webrtc_status',arguments:{include_ice:true}},
  encrypted:true,encryptedPeer:'a'.repeat(64),options:{desktopIce:false},
  fetchFn:async()=>{fetched++;return Response.json(config());},
 }),/desktop_ice_not_authorized/);
 assert.equal(calls,0);assert.equal(fetched,0);
});
test('plaintext status cannot turn an agent-only argument into a TURN allocation',async()=>{
 let captured,fetched=0;
 await callAgentRuntimeTool({
  mcp:{callTool:async params=>{captured=params;}},
  params:{name:'desktop_webrtc_status',arguments:{include_ice:true}},
  fetchFn:async()=>{fetched++;return Response.json(config());},
 });
 assert.equal(fetched,0);
 assert.deepEqual(captured.arguments,{include_ice:true},
  'plaintext caller arguments are left for the runtime schema to reject');
});

test('encrypted desktop admission requires explicit peer-binding capability before any side effect',async()=>{
 const peer='a'.repeat(64);
 for(const capability of [undefined,{}, {experimental:{}},
  {experimental:{'remcp/native-control-peer':{version:0}}},
  {experimental:{'remcp/native-control-peer':{version:2}}},
  {experimental:{'remcp/native-control-peer':{version:'1'}}}]){
  let dispatched=0,fetched=0;
  const mcp={getServerCapabilities:()=>capability,callTool:async()=>{dispatched++;}};
  for(const name of ['desktop_webrtc_offer','desktop_webrtc_control','desktop_webrtc_heartbeat']){
   await assert.rejects(callAgentRuntimeTool({mcp,params:{name,arguments:{session_id:sid,input_control:true}},
    encrypted:true,encryptedPeer:peer,serverUrl:'https://remcp.site',deviceToken:'fixture',
    fetchFn:async()=>{fetched++;return Response.json(config());}}),/peer binding.*required/i);
  }
  assert.equal(dispatched,0);assert.equal(fetched,0);
  await callAgentRuntimeTool({mcp,params:{name:'desktop_webrtc_stop',arguments:{session_id:sid}},encrypted:true,encryptedPeer:peer});
  assert.equal(dispatched,1,'authorized recovery Stop remains available');
 }
});

test('explicit encrypted direct video does not fetch TURN or forward caller metadata',async()=>{
 const direct=()=>({experimental:{...bindingCapability().experimental,'remcp/native-direct-video':{version:1}}});
 const marker='a=x-remcp-direct-video:1',host='a=candidate:1 1 udp 123 192.0.2.1 44000 typ host';
 let calls=0,fetches=0;
 const attempt=(sdp,encrypted=true,cap=direct,peer='a'.repeat(64))=>callAgentRuntimeTool({
  encrypted,encryptedPeer:peer,fetchFn:async()=>{fetches++;throw Error('unexpected TURN request');},
  mcp:{getServerCapabilities:cap,callTool:async p=>{calls++;return p;}},
  params:{name:'desktop_webrtc_offer',arguments:{session_id:sid,sdp},_meta:{'remcp/native-ice':config()}}
 });
 const offer=host+'\r\n'+marker+'\r\n';
 const result=await attempt(offer);
 assert.deepEqual(result._meta,{'remcp/native-control-peer':'a'.repeat(64)});
 assert.equal(result.arguments.sdp,offer);
 for(const bad of [marker,offer+marker,offer+host.replace('host','relay'),offer+host.replace('udp','tcp'),
  offer+'a=remote-candidates:1 192.0.2.2 1',offer+host+' raddr 192.0.2.2',offer.replace('video:1','video:0')]){
  await assert.rejects(attempt(bad),/Direct video/);
 }
 await assert.rejects(attempt(offer,false),/Direct video/);
 await assert.rejects(attempt(offer,true,bindingCapability),/Direct video/);
 await assert.rejects(attempt(offer,true,direct,'invalid'),/Invalid encrypted desktop peer/);
 assert.equal(calls,1);assert.equal(fetches,0);
});

test('bound Windows gestures require a live runtime capability before input',async()=>{
 for(const name of ['pointer','drag_drop']){
  const sent=[],params={name,arguments:{windows_target:'14:17'}};
  const mcp={callTool:p=>sent.push(p)};
  await assert.rejects(callAgentRuntimeTool({mcp,params}),/windows_target_unsupported/);
  assert.equal(sent.length,0);
  mcp.getServerCapabilities=()=>({experimental:{'remcp/windows-target':{version:1}}});
  await callAgentRuntimeTool({mcp,params});
  assert.deepEqual(sent,[params]);
  delete mcp.getServerCapabilities;
  await callAgentRuntimeTool({mcp,params:{name,arguments:{}}});
  assert.equal(sent.length,2);
 }
});
