import test from 'node:test';
import assert from 'node:assert/strict';
import {parseNvidiaExtra,mergeNvidiaExtra,parseAmdExtra} from '../src/tools/discrete-gpu-details.mjs';
test('NVIDIA optional readings preserve units and missing values, merge only unique matching slot',()=>{
 const rows=parseNvidiaExtra('0, 40, P2, 20, 125.5, 1800, 7000, 3, 8, 4, 16\n1, [N/A], P8, 0, [N/A], 1200, 5000, 1, 4, 3, 8');
 assert.equal(rows[0].details.fanPercent,40);assert.equal(rows[0].details.powerLimitWatts,125.5);assert.equal(rows[0].details.pcieMaxWidth,16);assert.equal(rows[1].details.fanPercent,null);
 assert.equal(mergeNvidiaExtra([{id:'nvidia0'}],rows)[0].extraGpuDetails.pstate,'P2');
 assert.equal(mergeNvidiaExtra([{id:'nvidia0'}],[rows[0],rows[0]])[0].extraGpuDetails,undefined);
});
test('AMD native fan and power limits are separate from measured power',()=>{
 assert.deepEqual(parseAmdExtra({fan:'1800',cap:'85000000'}),{source:'amdgpu-sysfs',fanRpm:1800,powerLimitWatts:85});
 assert.equal(parseAmdExtra({fan:'invalid',cap:'0'}),null);
});
