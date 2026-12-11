import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMemoryPressure,parseMemoryBreakdown,parseVmCounters,vmCounterRates} from '../src/tools/memory-pressure-details.mjs';
test('PSI preserves independent time windows and zero, rejects duplicate and invalid rows',()=>{
 assert.deepEqual(parseMemoryPressure('some avg10=1.56 avg60=2.77 avg300=1.94 total=42\nfull avg10=0.00 avg60=1.41 avg300=1.21 total=10'),{some:{avg10:1.56,avg60:2.77,avg300:1.94},full:{avg10:0,avg60:1.41,avg300:1.21}});
 assert.equal(parseMemoryPressure('some avg10=101 avg60=0 avg300=0 total=1'),null);
 assert.equal(parseMemoryPressure('some avg10=0 avg60=0 avg300=0 total=1\nsome avg10=0 avg60=0 avg300=0 total=1'),null);
});
test('meminfo units and commitment are distinct from physical occupancy',()=>{
 const r=parseMemoryBreakdown('MemTotal: 1000 kB\nAnonPages: 200 kB\nDirty: 0 kB\nCommitted_AS: 4000 kB\nCommitLimit: 2000 kB\nSlab: 100 kB');
 assert.equal(r.anonymousBytes,204800);assert.equal(r.dirtyBytes,0);assert.equal(r.committedBytes,4096000);assert.equal(r.commitLimitBytes,2048000);assert.equal(r.slabBytes,102400);
 assert.equal(parseMemoryBreakdown('MemTotal: 1000 kB\nAnonPages: 1001 kB').anonymousBytes,null);
});
test('vmstat counters use deltas, no page-size guessing, missing or reset counters unavailable',()=>{
 const a=parseVmCounters('pgfault 100\npgmajfault 10\npswpin 2\npswpout 4');
 const b=parseVmCounters('pgfault 120\npgmajfault 12\npswpin 4\npswpout 8');
 assert.deepEqual(vmCounterRates(b,a,2),{faultsPerSecond:10,majorFaultsPerSecond:1,swapInPagesPerSecond:1,swapOutPagesPerSecond:2});
 assert.equal(vmCounterRates(a,b,2).faultsPerSecond,null);assert.equal(vmCounterRates(b,a,.1),null);
});
