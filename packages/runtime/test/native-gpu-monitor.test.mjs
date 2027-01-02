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

test('actual AMD WDDM names containing spaces preserve the physical-engine aggregate',async()=>{
 const {parseWindowsGpuTypeperf}=await import('../src/tools/native-gpu-monitor.mjs');
 const row=(pid,eng,type,value)=>({Name:'pid_'+pid+'_luid_0x00000000_0x00001234_phys_0_eng_'+eng+'_engtype_'+type,UtilizationPercentage:value});
 // Engine types observed on Radeon integrated graphics on Windows; synthetic counter values.
 const rows=[row(1,0,'High Priority 3D',20),row(2,0,'High Priority 3D',30),row(1,1,'Video Codec 0',40),
  row(1,2,'Compute 0',7),row(1,3,'Video JPEG 0',0),row(1,4,'Security 0',0),row(1,5,'Timer 0',0),
  row(1,6,'High Priority Compute',0),row(1,7,'Video Decode 0',10)];
 const raw=parseWindowsGpu(JSON.stringify(rows));
 assert.equal(raw.length,1);
 assert.equal(raw[0].loadPercent,50);
 assert.equal(raw[0].source,'windows-wddm');
 assert.equal(raw[0].temperatureCelsius,null);
 assert.equal(raw[0].powerWatts,null);
 assert.doesNotMatch(JSON.stringify(raw),/luid|pid_|1234|Priority|Video Codec/);
 const prefix='\\\\QA\\GPU Engine(',suffix=')\\Utilization Percentage';
 const mem='\\\\QA\\GPU Adapter Memory(luid_0x00000000_0x00001234_phys_0)\\';
 const headers=['(PDH-CSV 4.0)',...rows.map(r=>prefix+r.Name+suffix),mem+'Dedicated Usage',mem+'Shared Usage'];
 const data=['time',...rows.map(r=>String(r.UtilizationPercentage)),'1024','4096'];
 const csv=(a,b)=>[a,b].map(r=>r.map(v=>'"'+v+'"').join(',')).join('\r\n');
 const pdh=parseWindowsGpuTypeperf(csv(headers,data));
 assert.equal(pdh.length,1);
 assert.equal(pdh[0].loadPercent,50);
 assert.equal(pdh[0].vramUsedBytes,1024);
 assert.equal(pdh[0].sharedUsedBytes,4096);
 assert.equal(pdh[0].vramTotalBytes,null);
 assert.doesNotMatch(JSON.stringify(pdh),/luid|pid_|1234|Priority|Video Codec/);
 // Both parsers fail closed for bad counters, rather than fabricating a lower load.
 for(const bad of ['',' Compute','Compute ','Compute  0','Compute/0','Compute\t0','Compute\n','Compute 0\r','X'.repeat(65)]){
  assert.deepEqual(parseWindowsGpu(JSON.stringify([...rows,row(1,8,bad,0)])),[]);
 }
 const duplicate={...rows[0],Name:rows[0].Name.toUpperCase()};
 assert.deepEqual(parseWindowsGpu(JSON.stringify([...rows,duplicate])),[]);
 assert.deepEqual(parseWindowsGpu(JSON.stringify([...rows,row(3,0,'High Priority 3D',60)])),[]);
 assert.deepEqual(parseWindowsGpu(JSON.stringify([...rows,row(3,8,'Valid Engine',-1)])),[]);
 assert.deepEqual(parseWindowsGpu(JSON.stringify([...rows,row(3,8,'Valid Engine','10')])),[]);
 assert.deepEqual(parseWindowsGpu(JSON.stringify(Array.from({length:1025},(_,i)=>row(i,0,'3D',0)))),[]);
 assert.deepEqual(parseWindowsGpuTypeperf(csv([...headers,prefix+duplicate.Name+suffix],[...data,'1'])),[]);
});

test('PDH duplicate instance indexes remain distinct measured instances, not separate physical engines',async()=>{
 const {parseWindowsGpuTypeperf}=await import('../src/tools/native-gpu-monitor.mjs');
 const base='pid_7_luid_0x00000000_0x00001234_phys_0_eng_0_engtype_High Priority 3D';
 const other=base.replace('_eng_0_','_eng_1_');
 const prefix='\\\\QA\\GPU Engine(',suffix=')\\Utilization Percentage';
 const csv=(names,values)=>[
  ['(PDH-CSV 4.0)',...names.map(n=>prefix+n+suffix)],
  ['time',...values.map(String)]
 ].map(r=>r.map(v=>'"'+v+'"').join(',')).join('\r\n');
 // The unindexed name is first; #1 and #2 are distinct PDH counters with the
 // same base name. Sum all three on the SAME physical engine, then take max.
 const rows=parseWindowsGpuTypeperf(csv([base,base+'#1',base+'#2',other],[10,23,17,45]));
 assert.equal(rows.length,1);assert.equal(rows[0].loadPercent,50);
 assert.doesNotMatch(JSON.stringify(rows),/pid_|luid_|Priority|#1|#2/);
 // Indexed names are a PDH path feature, not an unrestricted CIM name grammar.
 assert.deepEqual(parseWindowsGpu(JSON.stringify([{Name:base+'#1',UtilizationPercentage:10}])),[]);
 // No aliases for instance 0 or alternate spellings; no arbitrary suffixes.
 for(const bad of ['#0','#01','#-1','#+1','#1025','#99999','#1#2','#one','#1 ','#1\n']){
  assert.deepEqual(parseWindowsGpuTypeperf(csv([base,base+bad],[10,20])),[]);
 }
 assert.deepEqual(parseWindowsGpuTypeperf(csv([base,base+'#1',base.toUpperCase()+'#1'],[10,20,20])),[]);
 // Distinct instance values must never inflate a physical engine past 100.
 assert.deepEqual(parseWindowsGpuTypeperf(csv([base,base+'#1',base+'#2'],[70,25,10])),[]);
 assert.equal(parseWindowsGpuTypeperf(csv([base,base+'#1'],[0,0]))[0].loadPercent,0);
});
