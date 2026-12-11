import test from 'node:test';
import assert from 'node:assert/strict';
import {parseLinuxCpuPassport,parseDarwinCpuPassport} from '../src/tools/cpu-passport.mjs';
test('CPU passport preserves cache scope and reports only selected instruction flags',()=>{
 const fields={'Model name':'AMD Ryzen','Vendor ID':'AuthenticAMD','CPU(s)':'12','Socket(s)':'1','Core(s) per socket':'6','Thread(s) per core':'2','CPU family':'23','Model':'96','Stepping':'1','CPU max MHz':'4006.5710','CPU min MHz':'408.514','Flags':'aes avx avx2 svm secret','Virtualization':'AMD-V','NUMA node(s)':'1'};
 const raw={lscpu:Object.entries(fields).map(([field,data])=>({field:field+':',data}))};
 const p=parseLinuxCpuPassport(raw,{caches:[{name:'L3','one-size':'4194304','all-size':'8388608',ways:16,'coherency-size':64,level:3,type:'Unified'}]});
 assert.equal(p.logicalCpus,12);assert.equal(p.coresPerSocket,6);assert.equal(p.caches[0].totalBytes,8388608);assert.equal(p.caches[0].instanceBytes,4194304);
 assert.deepEqual(p.features,['aes','avx','avx2','svm']);assert.doesNotMatch(JSON.stringify(p),/secret/);
});
test('Mac cache values remain OS-reported and do not invent total cache or sockets',()=>{
 const p=parseDarwinCpuPassport('hw.physicalcpu: 8\nhw.logicalcpu: 8\nhw.l1dcachesize: 65536\nhw.l2cachesize: 4194304\nhw.optional.arm.FEAT_AES: 1\nmachdep.cpu.brand_string: Apple M1');
 assert.equal(p.logicalCpus,8);assert.equal(p.physicalCores,8);assert.equal(p.sockets,null);
 assert.equal(p.caches[0].totalBytes,null);assert.equal(p.caches[0].instanceBytes,null);assert.equal(p.caches[0].reportedBytes,65536);
 assert.deepEqual(p.features,['aes']);
});
test('Apple performance levels are distinct, not summed as total L2',()=>{
 const p=parseDarwinCpuPassport('hw.physicalcpu: 8\nhw.logicalcpu: 8\nhw.perflevel0.name: Performance\nhw.perflevel0.physicalcpu: 4\nhw.perflevel0.l2cachesize: 12582912\nhw.perflevel1.name: Efficiency\nhw.perflevel1.physicalcpu: 4\nhw.perflevel1.l2cachesize: 4194304');
 assert.deepEqual(p.clusters.map(c=>[c.name,c.cores,c.l2Bytes]),[['Performance',4,12582912],['Efficiency',4,4194304]]);
});
test('Windows CPU package count, physical and logical core totals and per-package cache scope',async()=>{
 const {parseWindowsCpuPassport}=await import('../src/tools/cpu-passport.mjs');
 const p=parseWindowsCpuPassport([{Name:'Virtual CPU',Manufacturer:'AuthenticAMD',NumberOfCores:3,NumberOfLogicalProcessors:6,L2CacheSize:1536,L3CacheSize:4096,MaxClockSpeed:3000,Architecture:9,ProcessorId:'secret'}]);
 assert.equal(p.physicalCores,3);assert.equal(p.logicalCpus,6);assert.equal(p.sockets,1);assert.equal(p.architecture,'x86_64');assert.equal(p.caches[0].reportedBytes,1572864);
 assert.doesNotMatch(JSON.stringify(p),/secret/);
 const mixed=parseWindowsCpuPassport([{Name:'Virtual CPU',NumberOfCores:3,NumberOfLogicalProcessors:6,L2CacheSize:1536},{Name:'Virtual CPU',NumberOfCores:2,NumberOfLogicalProcessors:4,L2CacheSize:1024}]);
 assert.equal(mixed.physicalCores,5);assert.equal(mixed.coresPerSocket,null);assert.equal(mixed.caches.length,0);
});
