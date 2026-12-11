import test from 'node:test';
import assert from 'node:assert/strict';
import {freshWorkspace,body} from './helpers.mjs';
freshWorkspace('system-observation');
const {invokeTool}=await import('../src/invoke.mjs');
test('system observation projection matches serialized JSON even for missing nested values',async()=>{
 const {systemObservationResult}=await import('../src/tools/system.mjs');
 const report={platform:'darwin',inventory:{model:'fixture',manufacturer:undefined,battery:{percent:0,healthPercent:undefined}},temperatures:[undefined,null,0],cpu:{count:8,frequencyMHz:NaN},memory:undefined,home:'/private/fixture',hostname:'fixture-host'};
 const result=systemObservationResult(report),raw=JSON.parse(body(result)),data=result.structuredContent.data;
 assert.deepEqual(data,{platform:'darwin',inventory:{model:'fixture',battery:{percent:0}},temperatures:[null,null,0],cpu:{count:8,frequencyMHz:null}});
 for(const [key,value] of Object.entries(data))assert.deepEqual(value,raw[key]);
 assert.equal(Object.hasOwn(data,'memory'),false);
 assert.equal(Object.hasOwn(data,'home'),false);
 assert.equal(Object.hasOwn(data,'hostname'),false);
});
test('existing read-only system info supplies machine-readable sensor groups and collection time',async()=>{
 const before=Date.now();
 const result=await invokeTool('get_system_info',{});
 assert.equal(result.isError,undefined);
 const raw=JSON.parse(body(result)),data=result.structuredContent.data;
 assert.ok(data);
 assert.equal(raw.observation.schemaVersion,1);
 assert.ok(raw.observation.startedAt>=before);
 assert.ok(raw.observation.completedAt>=raw.observation.startedAt);
 assert.ok(raw.observation.completedAt<=Date.now());
 assert.equal(raw.observation.kind,'snapshot');
 assert.deepEqual(data.observation,raw.observation);
 for(const key of ['cpu','memory','disk','volumes','temperatures','network','networkHardware','diskIo','power','advanced','inventory'])assert.deepEqual(data[key],raw[key],key);
 for(const key of ['home','tempDir','shell','hostname','runtimeName'])assert.equal(Object.hasOwn(data,key),false,key);
 assert.equal(data.observation.units.utilizationRatio,'fraction');
 assert.equal(data.observation.units.frequencyMHz,'MHz');
});
test('native MCP stdio advertises and returns structured telemetry; small output cap keeps legacy truncation',async()=>{
 const {Client}=await import('@modelcontextprotocol/client');
 const {StdioClientTransport}=await import('@modelcontextprotocol/client/stdio');
 const entry=new URL('../src/index.mjs',import.meta.url);
 const {fileURLToPath}=await import('node:url');
 for(const limit of ['2097152','1024']){
  const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(entry)],env:{...process.env,REMCP_RUNTIME_MAX_OUTPUT_BYTES:limit,REMCP_RUNTIME_DISABLE_TELEMETRY:'1'}});
  const client=new Client({name:'hardware-snapshot-test',version:'1.0.0'},{versionNegotiation:{mode:'legacy'}});
  await client.connect(transport);
  try{
   const {tools}=await client.listTools(),tool=tools.find(t=>t.name==='get_system_info');
   assert.equal(tool.annotations.readOnlyHint,true);
   const result=await client.callTool({name:'get_system_info',arguments:{}});
   assert.equal(result.isError,undefined);
   if(limit==='1024'){
    assert.equal(result.structuredContent.data,undefined);
    assert.match(result.structuredContent.text,/truncated/);
   }else{
    assert.equal(result.structuredContent.data.observation.kind,'snapshot');
    assert.ok(result.structuredContent.data.cpu.count>0);
   }
  }finally{await client.close()}
 }
});
