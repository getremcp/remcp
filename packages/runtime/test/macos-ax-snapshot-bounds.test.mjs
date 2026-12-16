import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {uiSnapshot} from '../src/extended/desktop-macos.mjs';
import {macWindowTargets,rememberMacWindowTarget,normalizeMacWindowTarget,MAX_MAC_WINDOW_TARGETS} from '../src/extended/desktop-macos-windows.mjs';
import {uiSnapshotCacheCovers} from '../src/extended/ui-snapshot-cache-coverage.mjs';
function fixture({width=0,broken=false}={}){
 let reads=0,childQueries=0,accessed=0;
 const children=Array.from({length:width},(_,i)=>({properties(){reads++;return {role:'AXButton',name:'Child '+i};},uiElements(){childQueries++;return [];}}));
 const root={name:()=> 'Fixture',properties:()=>({position:[0,0],size:[800,600]}),attributes:{byName:()=>({value:()=>true})},uiElements(){childQueries++;if(broken)throw Error('AX unavailable');return new Proxy(children,{get(t,k){if(/^\d+$/.test(String(k)))accessed++;return t[k];}});}};
 const proc={unixId:()=>123,name:()=> 'Fixture',frontmost:()=>true,windows:()=>[root]};
 const processes=()=>[proc];processes.whose=()=>()=>[proc];
 return {context:{Application:()=>({applicationProcesses:processes})},root,children,stats:()=>({reads,childQueries,accessed})};
}
async function capture(f,args={}){
 const r=await uiSnapshot({pid:123,...args},{runOsaFn:async script=>({stdout:vm.runInNewContext(script,f.context)})});
 return r.structuredContent;
}
test('wide tree only queues nodes that could fit the requested budget',async()=>{
 const f=fixture({width:20000}),r=await capture(f,{max_nodes:5});
 assert.equal(r.nodes.length,5);assert.equal(r.truncated,true);
 assert.deepEqual(r.nodes.map(n=>n.id),['mac:123:r','mac:123:r.0','mac:123:r.1','mac:123:r.2','mac:123:r.3']);
 assert.ok(f.stats().accessed<=4);assert.equal(f.stats().reads,4);
});
test('depth-first traversal keeps nested path IDs and prioritizes descendants over siblings',async()=>{
 const f=fixture({width:12});
 f.children[0].uiElements=()=>Array.from({length:10},()=>({properties:()=>({role:'AXButton'}),uiElements:()=>[]}));
 const r=await capture(f,{max_nodes:4});
 assert.deepEqual(r.nodes.map(n=>n.id),['mac:123:r','mac:123:r.0','mac:123:r.0.0','mac:123:r.0.1']);
 assert.equal(r.truncated,true);
});
test('root-only snapshot does not query native children',async()=>{
 const f=fixture({width:20000}),r=await capture(f,{max_nodes:1});
 assert.equal(r.nodes.length,1);assert.equal(r.truncated,true);assert.equal(f.stats().childQueries,0);
});
test('native read failures are explicit and cannot satisfy cache coverage',async()=>{
 const r=await capture(fixture({broken:true}),{max_nodes:5});
 assert.equal(r.partial,true);assert.equal(r.truncated,true);
 assert.equal(uiSnapshotCacheCovers({args:{pid:123},payload:r},{pid:123}),false);
});
test('PIN word boundary survives JXA template and hides field value',async()=>{
 const f=fixture({width:1});f.children[0].properties=()=>({role:'AXTextField',name:'PIN',value:'fixture-private-value'});
 const r=await capture(f);assert.equal(r.nodes[1].password,true);assert.equal(r.nodes[1].value,'');
});
test('empty stdout does not masquerade as an empty successful tree',async()=>{
 await assert.rejects(uiSnapshot({pid:123},{runOsaFn:async()=>({stdout:''})}),/accessibility snapshot/);
});
test('window target cache has a hard capacity and evicts old IDs without reassigning them',()=>{
 macWindowTargets.clear();try{
  assert.ok(Number.isInteger(MAX_MAC_WINDOW_TARGETS)&&MAX_MAC_WINDOW_TARGETS>0);
  for(let i=1;i<=MAX_MAC_WINDOW_TARGETS+2;i++)rememberMacWindowTarget({id:'mac:123:w0:g'+i,pid:123,app:'Fixture',title:'Fixture '+i,x:0,y:0,width:1,height:1});
  assert.equal(macWindowTargets.size,MAX_MAC_WINDOW_TARGETS);
  assert.equal(normalizeMacWindowTarget({id:'mac:123:w0:g1'},{useWindowId:true}).idCached,false);
  assert.equal(normalizeMacWindowTarget({id:'mac:123:w0:g'+(MAX_MAC_WINDOW_TARGETS+2)},{useWindowId:true}).idCached,true);
 }finally{macWindowTargets.clear();}
});
