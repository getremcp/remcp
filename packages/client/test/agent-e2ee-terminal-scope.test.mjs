import test from 'node:test';
import assert from 'node:assert/strict';
import {createE2eeIdentity} from '../src/agent-e2ee-crypto.mjs';
import {createAgentE2eeEndpoint} from '../src/agent-e2ee-endpoint.mjs';
import {createE2eeDeviceClient} from '../src/agent-e2ee-client.mjs';
import {TERMINAL_E2EE_TOOLS} from '../src/e2ee-terminal-scope.mjs';
import {DESKTOP_E2EE_TOOLS} from '../src/cli/e2ee-native-enrollment.mjs';

const deviceId='device-terminal-scope';
async function fixture(peerOverrides={}){
  const device=await createE2eeIdentity(),owner=await createE2eeIdentity(),calls=[];
  const catalog=[...new Set([...TERMINAL_E2EE_TOOLS,...DESKTOP_E2EE_TOOLS,'start_process','write'])].map(name=>({
    name,annotations:{readOnlyHint:name==='get_runtime_info'},
  }));
  let peer={publicKey:owner.publicKey,fingerprint:owner.fingerprint,mode:'control',
    tools:[...TERMINAL_E2EE_TOOLS],...peerOverrides};
  const endpoint=createAgentE2eeEndpoint({identity:device,deviceId,getPeer:async()=>peer,
    getRuntimeState:()=>({runtimeDown:false,mcp:{
      listTools:async()=>({tools:catalog}),
      callTool:async args=>{calls.push(args);return {content:[{type:'text',text:'ok'}],
        structuredContent:{pid:7,status:'running',exited:false,exitCode:null,output:'ok'}};},
    }})});
  const client=createE2eeDeviceClient({identity:owner,deviceId,pinnedDevice:device.fingerprint,
    describe:async()=>endpoint.identity(),
    dispatch:async packet=>endpoint.handle(packet)});
  return {calls,client,endpoint,setPeer:value=>{peer=value;}};
}
test('a dedicated terminal grant exposes exactly the fixed terminal tools',async()=>{
  const f=await fixture();
  assert.deepEqual((await f.client.listTools()).tools.map(tool=>tool.name).sort(),
    [...TERMINAL_E2EE_TOOLS].sort());
  await f.client.callTool({name:'start_process',arguments:{command:'pwd',timeout_ms:500}});
  assert.equal(f.calls.length,1);
  for(const name of ['desktop_webrtc_control','desktop_webrtc_offer','write']){
    await assert.rejects(f.client.callTool({name,arguments:{}}),/tool_not_authorized/,name);
  }
});
test('desktop, files and legacy control grants cannot reach terminal tools',async()=>{
  for(const overrides of [
    {tools:[...DESKTOP_E2EE_TOOLS],desktopScope:{input:true,clipboard:true}},
    {tools:undefined},
    {mode:'read',tools:[...TERMINAL_E2EE_TOOLS]},
    {tools:[...TERMINAL_E2EE_TOOLS],desktopScope:{input:true,clipboard:true}},
    {tools:[...TERMINAL_E2EE_TOOLS,'desktop_webrtc_control']},
  ]){
    const f=await fixture(overrides);
    const listed=(await f.client.listTools()).tools.map(tool=>tool.name);
    for(const name of TERMINAL_E2EE_TOOLS)assert.equal(listed.includes(name),false,
      JSON.stringify(overrides)+' must not list '+name);
    for(const name of TERMINAL_E2EE_TOOLS){
      await assert.rejects(f.client.callTool({name,arguments:{command:'pwd',pid:7}}),
        /tool_not_authorized/,JSON.stringify(overrides)+' '+name);
    }
    assert.equal(f.calls.length,0);
  }
});
