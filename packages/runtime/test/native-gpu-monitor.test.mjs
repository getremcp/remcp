import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDarwinGpu,parseWindowsGpu} from '../src/tools/native-gpu-monitor.mjs';
test('Apple driver utilization and shared allocation are distinct from dedicated VRAM',()=>{
 const rows=parseDarwinGpu('  | "PerformanceStatistics" = {"Alloc system memory"=1844953088,"Device Utilization %"=49,"Renderer Utilization %"=80}',true);
 assert.equal(rows[0].loadPercent,49);
 assert.equal(rows[0].sharedAllocatedBytes,1844953088);
 assert.equal(rows[0].vramUsedBytes,null);
 assert.equal(rows[0].vramTotalBytes,null);
 assert.equal(rows[0].source,'darwin-ioreg');
 assert.deepEqual(parseDarwinGpu(' "PerformanceStatistics" = {"Device Utilization %"=101}',true),[]);
 assert.deepEqual(parseDarwinGpu(' "PerformanceStatistics" = {"Device Utilization %"=10}\n "PerformanceStatistics" = {"Device Utilization %"=30}',true),[]);
});
test('Windows uses busiest physical engine without summing different engines or leaking process IDs',()=>{
 const name=(pid,eng)=>'pid_'+pid+'_luid_0x00000000_0x00001234_phys_0_eng_'+eng+'_engtype_3D';
 const sample=[{Name:name(1,0),UtilizationPercentage:20},{Name:name(2,0),UtilizationPercentage:30},{Name:name(1,1),UtilizationPercentage:40}];
 const rows=parseWindowsGpu(JSON.stringify(sample));
 assert.equal(rows[0].loadPercent,50);
 assert.equal(rows[0].source,'windows-wddm');
 assert.doesNotMatch(JSON.stringify(rows),/luid|pid_|1234/);
 assert.deepEqual(parseWindowsGpu(JSON.stringify([{Name:name(1,0),UtilizationPercentage:100},{Name:name(2,0),UtilizationPercentage:5}])),[]);
 assert.equal(parseWindowsGpu(JSON.stringify([{Name:name(1,0),UtilizationPercentage:0}]))[0].loadPercent,0);
});
test('Intel frequency is read from the actual GT channel, never inferred as load',async()=>{
 const {intelGpuMetrics}=await import('../src/tools/native-gpu-monitor.mjs');
 const roots={'/sys/class/drm':['card0','card0-DP-1'],'/sys/class/drm/card0/gt':['gt0']};
 const read=async p=>({'/sys/class/drm/card0/gt/gt0/rps_act_freq_mhz':'200','/sys/class/drm/card0/gt_act_freq_mhz':'300'})[p]??null;
 const rows=await intelGpuMetrics({list:async p=>roots[p]??[],read,driver:async()=>'/bus/pci/drivers/i915'});
 assert.equal(rows[0].frequencyMHz,200);
 assert.equal(rows[0].loadPercent,null);
 assert.equal(rows[0].source,'intel-sysfs');
});
test('Intel multi-GT does not pretend one tile is the whole GPU',async()=>{
 const {intelGpuMetrics}=await import('../src/tools/native-gpu-monitor.mjs');
 const rows=await intelGpuMetrics({list:async p=>p==='/sys/class/drm'?['card0']:['gt0','gt1'],read:async()=>'200',driver:async()=>'/bus/pci/drivers/i915'});
 assert.deepEqual(rows,[]);
});

test('PDH GPU CSV uses busiest engine, independent dedicated/shared bytes, no adapter identifiers',async()=>{
 const {parseWindowsGpuTypeperf}=await import('../src/tools/native-gpu-monitor.mjs');
 const engine=(pid,eng)=>'\\\\W-\\GPU Engine(pid_'+pid+'_luid_0x00000000_0x00001234_phys_0_eng_'+eng+'_engtype_3D)\\Utilization Percentage';
 const memory=(kind,id='1234')=>'\\\\W-\\GPU Adapter Memory(luid_0x00000000_0x0000'+id+'_phys_0)\\'+kind+' Usage';
 const csv=(header,values)=>[header,values].map(r=>r.map(v=>'"'+v+'"').join(',')).join('\r\n');
 const header=['(PDH-CSV 4.0)',engine(1,0),engine(2,0),engine(1,1),memory('Dedicated'),memory('Dedicated','1235'),memory('Shared')];
 const rows=parseWindowsGpuTypeperf(csv(header,['12/09/2026 00:42:00.000','20.5','30.25','40','0.000000','1024.000000','16384.000000']));
 assert.equal(rows[0].loadPercent,50.75);
 assert.equal(rows[0].vramUsedBytes,1024);
 assert.equal(rows[0].vramTotalBytes,null);
 assert.equal(rows[0].sharedUsedBytes,16384);
 assert.doesNotMatch(JSON.stringify(rows),/luid|pid_|1234/);
 const zero=parseWindowsGpuTypeperf(csv(['(PDH-CSV 4.0)',engine(1,0)],['time','0.000000']));
 assert.equal(zero[0].loadPercent,0);
 assert.equal(zero[0].vramUsedBytes,null);
 assert.deepEqual(parseWindowsGpuTypeperf(csv(['(PDH-CSV 4.0)',engine(1,0),engine(1,0)],['time','5','6'])),[]);
 assert.deepEqual(parseWindowsGpuTypeperf(csv(['(PDH-CSV 4.0)',engine(1,0)],['time','NaN'])),[]);
});
