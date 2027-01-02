// Fetch relay credentials as the paired device, then hand them to its private stdio runtime.
import {randomUUID} from 'node:crypto';
import {validateDeviceIce} from './webrtc-device-ice-contract.mjs';
import {normalizedServerUrl} from './agent-utilities.mjs';
export const privateMaintenanceTool=name=>['prepare_maintenance_cleanup','quarantine_maintenance_files','list_maintenance_quarantine','prepare_maintenance_recovery','apply_maintenance_recovery'].includes(name);

// The paired device, never the browser or relay, requests native TURN
// credentials with its own bearer token. Validate the fixed first-party
// contract before the value can reach a media runtime or an HPKE response.
async function fetchNativeIce({serverUrl,deviceToken,sessionId,encrypted,signal:outer,fetchFn}){
  const url=new URL('/api/agent-webrtc/native-ice',normalizedServerUrl(serverUrl));
  const signal=outer?AbortSignal.any([outer,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000);
  try{
    // STOP must win even if an injected or misbehaving transport ignores
    // AbortSignal; never request credentials for an already stopped session.
    signal.throwIfAborted();
    const response=await fetchFn(url,{method:'POST',redirect:'error',signal,
      headers:{Authorization:'Bearer '+deviceToken,'Content-Type':'application/json'},
      body:JSON.stringify({session_id:sessionId,...(encrypted?{encrypted:true}:{})})});
    if(signal.aborted){
      if(response.body)await response.body.cancel().catch(()=>{});
      signal.throwIfAborted();
    }
    if(!response.ok){
      // A rejected ICE response can still carry a live error body. Close
      // it so failed capture requests cannot retain relay HTTP streams.
      if(response.body)await response.body.cancel().catch(()=>{});
      throw Error();
    }
    const reader=response.body.getReader();let length=0;const chunks=[];
    try{for(;;){const part=await reader.read();if(part.done)break;
      length+=part.value.length;if(length>4096)throw Error();chunks.push(part.value);}}
    finally{await reader.cancel().catch(()=>{});}
    const data=new Uint8Array(length);let offset=0;
    for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.length;}
    const config=validateDeviceIce(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data)));
    // A session can be cancelled while credentials are read or validated.
    signal.throwIfAborted();
    return config;
  }catch{throw Error('Device TURN configuration unavailable; retry before starting capture');}
}

// The native status reply is the only documented JSON text in this result.
// A malformed payload never becomes a successful status with invented fields.
function withIce(result,config){
  if(!result||result.isError||!Array.isArray(result.content))return result;
  const index=result.content.findIndex(part=>part?.type==='text'&&typeof part.text==='string');
  if(index<0)return result;
  let status;
  try{status=JSON.parse(result.content[index].text);}catch{return result;}
  if(!status||typeof status!=='object'||Array.isArray(status))return result;
  const content=result.content.slice();
  content[index]={...content[index],text:JSON.stringify({...status,ice:config})};
  return {...result,content};
}

// Only a paired, authenticated desktop viewer may opt into direct video.
// This flag does not authorize capture, input, or a new ICE destination.
function directVideo(sdp, encrypted, mcp){
  if(typeof sdp!=='string'||!sdp.includes('a=x-remcp-direct-video:'))return false;
  const lines=sdp.split(/\r?\n/);
  const routes=lines.filter(line=>line.startsWith('a=x-remcp-direct-video:'));
  const candidates=lines.filter(line=>/^a=candidate:/i.test(line));
  if(!encrypted||routes.length!==1||routes[0]!=='a=x-remcp-direct-video:1'||
     mcp.getServerCapabilities?.()?.experimental?.['remcp/native-direct-video']?.version!==1||
     !candidates.length||lines.some(line=>/^a=remote-candidates:/i.test(line))||
     candidates.some(line=>{
       const parts=line.split(/\s+/);
       return parts[1]!=='1'||parts[2]?.toLowerCase()!=='udp'||
         parts[6]!=='typ'||parts[7]!=='host'||
         parts.slice(8).some(field=>/^(typ|raddr|rport)$/i.test(field));
     }))throw Error('Direct video requires encrypted host candidates and a compatible runtime');
  return true;
}

export async function callAgentRuntimeTool({mcp,params,options={},serverUrl,deviceToken,encrypted=false,encryptedPeer,fetchFn=fetch}){
  // The desktop-ICE authorization marker travels in the runtime options so
  // the public client forwarding lambda stays unchanged; strip it before any
  // runtime call and keep the rest of the options intact.
  const {desktopIce:authorizedDesktopIce,...runtimeOptions}=options;
  const desktopIce=authorizedDesktopIce===true;
  const safe={name:params?.name,arguments:params?.arguments};
  // A runtime can restart independently of the agent. Never trust a cached version.
  if((safe.name==='pointer'||safe.name==='drag_drop')&&Object.hasOwn(safe.arguments??{},'windows_target')&&
     mcp.getServerCapabilities?.()?.experimental?.['remcp/windows-target']?.version!==1)
    throw Error('windows_target_unsupported');
  if(privateMaintenanceTool(safe.name))throw Error('workspace_maintenance_approval_required');
  // The local tool supports 120 seconds, but a remote call must leave
  // room for startup, container finalization and returning its result.
  // Do not silently shorten a recording or start one that cannot fit.
  runtimeOptions.signal?.throwIfAborted();
  // The hosted relay is not an end-to-end control channel. Local stdio
  // clients still use the native runtime directly; remote agent requests
  // may only start input or issue input through authenticated HPKE.
  if(!encrypted&&(safe.name==='desktop_webrtc_control'||
      (safe.name==='desktop_webrtc_offer'&&safe.arguments?.input_control===true)))
    throw Error('encrypted_desktop_control_required');
  // The fingerprint comes only from the locally authenticated HPKE endpoint.
  // Never copy caller metadata, even on an already authenticated TLS call.
  if(encrypted&&['desktop_webrtc_offer','desktop_webrtc_control','desktop_webrtc_heartbeat'].includes(safe.name)){
    if(typeof encryptedPeer!=='string'||!/^[a-f0-9]{64}$/.test(encryptedPeer))
      throw Error('Invalid encrypted desktop peer');
    if(mcp.getServerCapabilities?.()?.experimental?.['remcp/native-control-peer']?.version!==1)
      throw Error('Native desktop peer binding is required; update the local runtime');
    safe._meta={'remcp/native-control-peer':encryptedPeer};
  }
  if(safe.name==='record_screen'&&Number.isFinite(runtimeOptions.timeout)){
    const raw=Number(safe.arguments?.duration_seconds);
    const seconds=Number.isFinite(raw)?Math.min(120,Math.max(1,Math.trunc(raw))):5;
    const maximum=Math.max(0,Math.min(120,Math.floor((runtimeOptions.timeout-40_000)/1000)));
    if(seconds>maximum)
      throw Error('Requested screen recording exceeds remote call budget; maximum '+maximum+' seconds for this connection. Use a shorter recording or local runtime.');
  }
  if(safe.name==='desktop_webrtc_offer'){
    const sid=safe.arguments?.session_id;
    if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sid||''))
      throw Error('Invalid native media session');
    if(!directVideo(safe.arguments?.sdp,encrypted,mcp)){
      const config=await fetchNativeIce({serverUrl,deviceToken,sessionId:sid,
        encrypted,signal:runtimeOptions.signal,fetchFn});
      safe._meta={...safe._meta,'remcp/native-ice':config};
    }
  }
  // Browser ICE is a secret-bearing relay allocation. Only the encrypted
  // desktop channel may request it, and only for an authenticated peer whose
  // owner-approved desktop grant includes the offer capability.
  const sealedIce=encrypted&&desktopIce===true&&safe.name==='desktop_webrtc_status'&&
    safe.arguments&&typeof safe.arguments==='object'&&safe.arguments.include_ice===true;
  if(encrypted&&safe.name==='desktop_webrtc_status'&&safe.arguments?.include_ice===true&&!sealedIce)
    throw Error('desktop_ice_not_authorized');
  if(sealedIce){
    if(typeof encryptedPeer!=='string'||!/^[a-f0-9]{64}$/.test(encryptedPeer))
      throw Error('Invalid encrypted desktop peer');
    // The argument is an agent-only extension; the installed runtime catalog
    // never has to accept or interpret it.
    const argumentsWithoutIce={...safe.arguments};
    delete argumentsWithoutIce.include_ice;
    const result=await mcp.callTool({...safe,arguments:argumentsWithoutIce},runtimeOptions);
    if(result?.isError)return result;
    const config=await fetchNativeIce({serverUrl,deviceToken,sessionId:randomUUID(),
      encrypted:true,signal:runtimeOptions.signal,fetchFn});
    return withIce(result,config);
  }
  // Caller-provided metadata is always stripped, including for non-media calls.
  return mcp.callTool(safe,runtimeOptions);
}
