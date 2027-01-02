import test from 'node:test';
import assert from 'node:assert/strict';
import {capacityHealth,parseNvidiaMetrics,parseSmartHealth,parseMemoryModules} from '../src/tools/advanced-hardware.mjs';
test('battery health is capacity ratio, not state of charge',()=>{
 assert.equal(capacityHealth(42000,50000),84);
 assert.equal(capacityHealth(0,0),null);
 assert.equal(capacityHealth(51000,50000),102);
});
test('NVIDIA reports independently measured values and missing fields',()=>{
 assert.deepEqual(parseNvidiaMetrics('0, RTX 3060, 0, 12288, 123, 32.5, 45'),[{name:'RTX 3060',id:'nvidia0',loadPercent:0,vramTotalBytes:12288*1048576,vramUsedBytes:123*1048576,powerWatts:32.5,temperatureCelsius:45,source:'nvidia-smi'}]);
 assert.equal(parseNvidiaMetrics('0, GPU, N/A, N/A, N/A, N/A, N/A')[0].powerWatts,null);
});
test('SMART only extracts named health metrics, not identity secrets',()=>{
 const row=parseSmartHealth({smart_status:{passed:true},nvme_smart_health_information_log:{percentage_used:12,temperature:35,power_on_hours:300},serial_number:'secret'});
 assert.deepEqual(row,{health:'passed',wearPercent:12,temperatureCelsius:35,powerOnHours:300});
 assert.equal(parseSmartHealth({}).health,null);
});
test('DMI RAM skips empty slots and distinguishes configured MT/s',()=>{
 assert.deepEqual(parseMemoryModules('Memory Device\n\tSize: 8 GB\n\tType: DDR4\n\tSpeed: 3200 MT/s\n\tConfigured Memory Speed: 2666 MT/s\nMemory Device\n\tSize: No Module Installed\n\tType: Unknown'),[{sizeBytes:8*1073741824,type:'DDR4',configuredMTs:2666,ratedMTs:3200}]);
});
test('macOS profiler uses native memory type and disk SMART only, not serial',async()=>{
 const {parseDarwinHardware}=await import('../src/tools/advanced-hardware.mjs');
 const out=parseDarwinHardware({SPMemoryDataType:[{SPMemoryDataType:'8 GB',dimm_type:'LPDDR4'}],SPNVMeDataType:[{_items:[{bsd_name:'disk0',device_model:'APPLE SSD',smart_status:'Verified',device_serial:'secret'}]}]});
 assert.deepEqual(out.memoryModules,[{sizeBytes:8589934592,type:'LPDDR4',configuredMTs:null}]);
 assert.equal(out.storage[0].health,'passed');
 assert.equal('device_serial' in out.storage[0],false);
});
test('Windows storage reliability remains distinct from SMART',async()=>{
 const {parseWindowsStorage}=await import('../src/tools/advanced-hardware.mjs');
 const out=parseWindowsStorage('[{"Association":"msft-disk-number","DiskNumber":0,"DeviceId":"0","Temperature":35,"Wear":12,"PowerOnHours":200}]');
 assert.equal(out[0].wearPercent,12);
 assert.equal(out[0].health,null);
 assert.equal(out[0].source,'windows-reliability');
 assert.equal(out[0].association,'msft-disk-number');
 assert.equal(out[0].id,'disk0');
 assert.equal('DeviceId' in out[0],false);
 assert.deepEqual(parseWindowsStorage('[{"DeviceId":"0","Temperature":35,"Wear":12,"PowerOnHours":200}]'),[]);
 assert.deepEqual(parseWindowsStorage('[{"Association":"msft-disk-number","DiskNumber":0,"DeviceId":"1","Wear":12}]'),[]);
 assert.deepEqual(parseWindowsStorage('[{"Association":"msft-disk-number","DiskNumber":0,"DeviceId":"0","Wear":12},{"Association":"msft-disk-number","DiskNumber":0,"DeviceId":"0","Wear":15}]'),[]);
 assert.deepEqual(parseWindowsStorage('[{"Association":"msft-disk-number","DiskNumber":0,"DeviceId":"0","Temperature":0,"Wear":null,"PowerOnHours":65536}]'),[]);
 const validZero=parseWindowsStorage('[{"Association":"msft-disk-number","DiskNumber":2,"DeviceId":"2","Wear":0,"PowerOnHours":65535}]')[0];
 assert.equal(validZero.wearPercent,0);assert.equal(validZero.powerOnHours,65535);
});
test('Windows static inventory preserves completed memory records when storage is slow or missing',async()=>{
 const {parseWindowsStatic}=await import('../src/tools/advanced-hardware.mjs');
 const memory='{"kind":"memory","rows":[{"Capacity":6442450944,"SMBIOSMemoryType":7,"ConfiguredClockSpeed":0}]}';
 const storage='{"kind":"storage","rows":[{"Association":"msft-disk-number","DiskNumber":0,"DeviceId":"0","Temperature":35,"Wear":12,"PowerOnHours":200}]}';
 const partial=parseWindowsStatic(memory+'\n{"kind":"storage"');
 assert.deepEqual(partial.memoryModules,[{sizeBytes:6442450944,type:null,configuredMTs:null,reportedClockMHz:null}]);
 assert.deepEqual(partial.storage,[]);
 assert.equal(parseWindowsStatic(memory+'\n'+storage).storage[0].wearPercent,12);
 assert.deepEqual(parseWindowsStatic(memory+'\n'+memory).memoryModules,[]);
});
test('AMD clock accepts only the labeled frequency or one active DPM state',async()=>{
 const {parseAmdClock}=await import('../src/tools/advanced-hardware.mjs');
 assert.equal(parseAmdClock('sclk','400000000','0: 200Mhz\n1: 1500Mhz *'),400);
 assert.equal(parseAmdClock('mclk','400000000','0: 200Mhz\n1: 1500Mhz *'),1500);
 assert.equal(parseAmdClock('sclk','bad','0: 200Mhz *\n1: 1500Mhz *'),null);
 assert.equal(parseAmdClock(null,null,'0: 200Mhz\n1: 1500Mhz'),null);
 assert.equal(parseAmdClock('sclk','99999999999999',null),null);
 assert.equal(parseNvidiaMetrics('0, RTX, 0, 100, 10, 4, 45, 1350')[0].frequencyMHz,1350);
});
test('battery capacities are unit-consistent and never combine energy and charge',async()=>{
 const {parseLinuxBatteryCapacity}=await import('../src/tools/advanced-hardware.mjs');
 assert.deepEqual(parseLinuxBatteryCapacity({energyFull:'30294000',energyDesign:'50014000',energyNow:'30294000'}),{unit:'Wh',full:30.294,design:50.014,remaining:30.294});
 assert.deepEqual(parseLinuxBatteryCapacity({energyFull:'30294000',chargeFull:'3000000',chargeDesign:'5000000',chargeNow:'0'}),{unit:'Ah',full:3,design:5,remaining:0});
 assert.equal(parseLinuxBatteryCapacity({energyFull:'30294000',chargeDesign:'5000000'}),null);
 assert.equal(parseLinuxBatteryCapacity({energyFull:'1000000',energyDesign:'5000000',energyNow:'2000000'}).remaining,null);
});
test('AMD PPT instantaneous sensor is explicit, bounded and not mixed across adapters',async()=>{
 const {parseAmdPpt,selectReportedPower}=await import('../src/tools/advanced-hardware.mjs');
 assert.equal(parseAmdPpt('PPT','37000000'),37);
 assert.equal(parseAmdPpt('PPT','0'),0);
 assert.equal(parseAmdPpt('unknown','37000000'),null);
 assert.equal(parseAmdPpt('PPT','-1'),null);
 assert.equal(parseAmdPpt('PPT','2000000001'),null);
 const advanced={gpuMetrics:[{source:'amdgpu-sysfs',pptWatts:37}]};
 const missing={watts:null,source:null,unavailableReason:'permission-denied'};
 assert.deepEqual(selectReportedPower(missing,advanced),{watts:37,source:'amd-ppt'});
 assert.deepEqual(selectReportedPower({watts:12,source:'battery-discharge'},advanced),{watts:12,source:'battery-discharge'});
 assert.deepEqual(selectReportedPower(missing,{gpuMetrics:[...advanced.gpuMetrics,...advanced.gpuMetrics]}),missing);
});
test('NVIDIA memory clock query falls back only on actual command failure',async()=>{
 const {nvidiaMetrics}=await import('../src/tools/advanced-hardware.mjs');
 let calls=0;
 const row=await nvidiaMetrics(async(_file,args)=>{calls++;assert.match(args[0],/clocks.mem$/);return {stdout:'0, RTX, 0, 100, 10, 4, 45, 1350, 7000'};});
 assert.equal(row[0].memoryClockMHz,7000);assert.equal(calls,1);
 calls=0;
 const fallback=await nvidiaMetrics(async()=>{calls++;if(calls===1)throw Object.assign(new Error('unsupported'),{code:2});return {stdout:'0, RTX, 0, 100, 10, 4, 45, 1350'};});
 assert.equal(calls,2);assert.equal(fallback[0].frequencyMHz,1350);assert.equal(fallback[0].memoryClockMHz,undefined);
 calls=0;
 assert.deepEqual(await nvidiaMetrics(async()=>{calls++;throw Object.assign(new Error('missing'),{code:'ENOENT'});}),[]);
 assert.equal(calls,1);
});
