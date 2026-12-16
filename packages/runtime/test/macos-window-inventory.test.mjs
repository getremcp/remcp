import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {listWindows} from '../src/extended/desktop-macos.mjs';
import {macWindowTargets,normalizeMacWindowTarget} from '../src/extended/desktop-macos-windows.mjs';
function fixture({broken=false,empty=false}={}){
 let batch=0,individual=0;
 const name='Line one\tline two\nline three';
 const w={properties(){batch++;return {name,position:[-10,20],size:[800,600]};},name(){individual++;return name;},position(){individual++;return [-10,20];},size(){individual++;return [800,600];}};
 const p={name:()=> 'Fixture',unixId:()=>123,frontmost:()=>true,windows:()=>{if(broken)throw Error('AX unavailable');return empty?[]:[w];}};
 const processes=()=>[p];processes.whose=()=>()=>[p];
 return {context:{Application:()=>({applicationProcesses:processes})},stats:()=>({batch,individual}),w,name};
}
async function scan(f){
 const result=await listWindows({}, {runOsaFn:async(script,options)=>{
  assert.equal(options.javascript,true);assert.ok(options.timeout<=15000);
  return {stdout:vm.runInNewContext(script,f.context)};
 }});
 return result.structuredContent.data;
}
test('JSON window inventory preserves tabs, newlines and index IDs using batched AX properties',async()=>{
 const f=fixture(),rows=await scan(f);
 assert.equal(rows.length,1);const row=rows[0];assert.equal(row.title,f.name);assert.equal(row.x,-10);assert.equal(row.active,true);
 assert.deepEqual(f.stats(),{batch:1,individual:0});
 assert.equal(normalizeMacWindowTarget({id:row.id},{useWindowId:true}).expectedTitle,f.name);
});
test('native property fallback preserves original window index',async()=>{
 const f=fixture();f.w.properties=()=>{throw Error('unavailable');};
 const rows=await scan(f);assert.equal(rows.length,1);assert.equal(rows[0].title,f.name);assert.equal(f.stats().individual,3);
});
test('true empty desktop differs from failed native enumeration',async()=>{
 assert.deepEqual(await scan(fixture({empty:true})),[]);
 await assert.rejects(scan(fixture({broken:true})),/window inventory/);
});
test('malformed inventory cannot publish handles or masquerade as success',async()=>{
 macWindowTargets.clear();
 for(const stdout of ['', '{"rows":[]}', '{"rows":[{"pid":0}],"failures":0}']){
  await assert.rejects(listWindows({}, {runOsaFn:async()=>({stdout})}),/window inventory/);
 }
 assert.equal(macWindowTargets.size,0);
});
