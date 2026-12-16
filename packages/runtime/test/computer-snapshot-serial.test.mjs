import test from 'node:test';
import assert from 'node:assert/strict';
import { computerSnapshot, settleComputerSnapshotProbes } from '../src/extended/desktop-computer-snapshot.mjs';

test('readiness-only snapshot does not probe an unrelated desktop session', async () => {
  let sessionProbes = 0;
  const result = await computerSnapshot({
    browser_readiness:true,
    include_ui:false,
    include_screenshot:false,
    include_browser:false,
    include_ocr:false,
  }, {
    desktopSessionProbe:async () => { sessionProbes++; throw new Error('desktop is unavailable'); },
    browserReadinessProbe:async () => ({
      status:'unavailable',ready:false,candidate_pages:0,next_step:'use_native_accessibility',
    }),
  });
  assert.equal(sessionProbes, 0);
  assert.equal(result.structuredContent.browser_readiness.status, 'unavailable');
  assert.deepEqual(result.structuredContent.errors, []);
  assert.deepEqual(result.structuredContent.windows, []);
  assert.deepEqual(result.structuredContent.displays, []);
});

test('serial Windows probes run one at a time and keep rejection results', async () => {
  const order = [];
  let active = 0;
  let maxActive = 0;
  const make = (name, fail = false) => async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    order.push(`start:${name}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active -= 1;
    order.push(`end:${name}`);
    if (fail) throw new Error(name);
    return name;
  };

  const results = await settleComputerSnapshotProbes(
    [make('windows'), make('displays', true), make('cursor')],
    { concurrency: 1 },
  );

  assert.equal(maxActive, 1);
  assert.deepEqual(order, [
    'start:windows', 'end:windows',
    'start:displays', 'end:displays',
    'start:cursor', 'end:cursor',
  ]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].status, 'rejected');
  assert.equal(results[2].status, 'fulfilled');
});

test('non-Windows probes still start together', async () => {
  let started = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const run = async () => {
    started += 1;
    await gate;
    return started;
  };

  const pending = settleComputerSnapshotProbes([run, run], { concurrency: 2 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(started, 2);
  release();
  const results = await pending;
  assert.equal(results.length, 2);
  assert.ok(results.every((result) => result.status === 'fulfilled'));
});

test('Windows snapshot concurrency is capped at two probes', async () => {
  let active = 0;
  let maxActive = 0;
  const order = [];
  const make = (name) => async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    order.push(`start:${name}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active -= 1;
    order.push(`end:${name}`);
    return name;
  };

  const results = await settleComputerSnapshotProbes(
    [make('a'), make('b'), make('c'), make('d')],
    { concurrency: 2 },
  );

  assert.equal(maxActive, 2);
  const firstEnd = order.findIndex((entry) => entry.startsWith('end:'));
  assert.ok(firstEnd > 0);
  assert.ok(order.slice(0, firstEnd).filter((entry) => entry.startsWith('start:')).length <= 2);
  assert.equal(order.filter((entry) => entry.startsWith('start:')).length, 4);
  assert.equal(order.filter((entry) => entry.startsWith('end:')).length, 4);
  assert.deepEqual(results.map((result) => result.value), ['a', 'b', 'c', 'd']);
});

test('parallel probes retain synchronous errors without skipping other probes', async () => {
  const results=await settleComputerSnapshotProbes([()=>{throw new Error('failed')},()=>42],{concurrency:2});
  assert.equal(results[0].status,'rejected');
  assert.deepEqual(results[1],{status:'fulfilled',value:42});
});

test('desktop snapshot requests one display inventory and maps windows using that result', async () => {
  const {jsonResult}=await import('../src/extended/common.mjs');
  let displayCalls=0,windowArgs;
  const result=await computerSnapshot({include_ui:false,include_browser:false,include_screenshot:false,include_ocr:false},{
    desktopSessionProbe:async()=>({status:'available',available:true}),
    probes:{listWindows:async args=>{windowArgs=args;return jsonResult([{id:'window',x:-900,y:10,width:800,height:600}]);},
      displayInventory:async()=>{displayCalls++;return jsonResult([{name:'main',x:0,y:0,width:1920,height:1080},{name:'left',x:-1920,y:0,width:1920,height:1080}]);},
      clipboard:async()=>({content:[{type:'text',text:''}]}),cursorPosition:async()=>jsonResult({x:1,y:2})}
  });
  assert.equal(windowArgs.include_monitor,false);assert.equal(displayCalls,1);
  assert.equal(result.structuredContent.windows[0].monitor,'left');assert.equal(result.structuredContent.windows[0].monitor_index,1);
});

test('desktop snapshot preserves partial success but reports failed accessibility unavailable',async()=>{
 const {jsonResult}=await import('../src/extended/common.mjs');
 const probes={listWindows:async()=>jsonResult([]),displayInventory:async()=>jsonResult([]),clipboard:async()=>({content:[{type:'text',text:''}]}),cursorPosition:async()=>jsonResult({x:1,y:2}),uiSnapshot:async()=>({isError:true,content:[{type:'text',text:'native timeout'}]})};
 const options={desktopSessionProbe:async()=>({status:'available',available:true}),probes};
 const args={include_screenshot:false,include_browser:false,include_ocr:false};
 const result=await computerSnapshot(args,options);
 assert.equal(result.structuredContent.ui.unavailable,true);
 assert.equal(result.structuredContent.fallback_chain.accessibility.available,false);
 assert.deepEqual(result.structuredContent.errors,[{source:'ui',message:'native timeout'}]);
 probes.uiSnapshot=async()=>jsonResult({count:0});
 const malformed=await computerSnapshot(args,options);
 assert.equal(malformed.structuredContent.fallback_chain.accessibility.available,false);
 assert.match(malformed.structuredContent.errors[0].message,/invalid result shape/);
});
