import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLinuxDiskCounters, diskCounterRates, batteryPowerWatts } from '../src/tools/hardware-sensors.mjs';

test('physical disk counters use 512-byte sectors and exclude partitions and virtual devices', () => {
  const rows = '259 0 nvme0n1 1 0 100 0 2 0 200 0 0 0 0\n259 1 nvme0n1p1 1 0 10 0 2 0 20 0 0 0 0\n7 0 loop0 1 0 10 0 2 0 20 0 0 0 0';
  assert.deepEqual(parseLinuxDiskCounters(rows, new Set(['nvme0n1'])), [{name:'nvme0n1',read:51200,write:102400}]);
});
test('rates reject reset and invalid interval; zero is a measured value', () => {
  const prev=[{name:'sda',read:512,write:1024}];
  assert.deepEqual(diskCounterRates([{name:'sda',read:1536,write:1024}],prev,2),{readBytesPerSecond:512,writeBytesPerSecond:0});
  assert.equal(diskCounterRates([{name:'sda',read:0,write:1024}],prev,2),null);
  assert.equal(diskCounterRates(prev,prev,0),null);
});
test('battery draw is not system or charging power', () => {
  assert.equal(batteryPowerWatts('Discharging', '12500000'),12.5);
  assert.equal(batteryPowerWatts('Charging', '12500000'),null);
  assert.equal(batteryPowerWatts('Discharging', ''),null);
  assert.equal(batteryPowerWatts('Discharging', '0'),0);
});

test('macOS storage registry counters are per driver, not a duplicate total', async()=>{
 const {parseDarwinDiskCounters}=await import('../src/tools/hardware-sensors.mjs');
 assert.deepEqual(parseDarwinDiskCounters('+-o IOBlockStorageDriver <class IOBlockStorageDriver, id 0x123, registered>\n  | "Statistics" = {"Bytes (Read)"=100,"Bytes (Write)"=200}\n+-o IOBlockStorageDriver <class IOBlockStorageDriver, id 0x456, registered>\n  | "Statistics" = {"Bytes (Write)"=300,"Bytes (Read)"=400}'),[{name:'0x123',read:100,write:200},{name:'0x456',read:400,write:300}]);
});
test('Windows disk total is read once and rejects malformed counters',async()=>{
 const {parseWindowsDiskRates}=await import('../src/tools/hardware-sensors.mjs');
 assert.deepEqual(parseWindowsDiskRates('[{"Name":"0 C:","DiskReadBytesPersec":2,"DiskWriteBytesPersec":5},{"Name":"_Total","DiskReadBytesPersec":"2","DiskWriteBytesPersec":5}]'),{readBytesPerSecond:2,writeBytesPerSecond:5});
 assert.equal(parseWindowsDiskRates('[{"Name":"0 C:","DiskReadBytesPersec":2,"DiskWriteBytesPersec":5}]'),null);
});
test('energy delta uses joules per second; a decreasing counter is not fabricated power',async()=>{
 const {energyDeltaWatts}=await import('../src/tools/hardware-sensors.mjs');
 assert.equal(energyDeltaWatts(10000000,22000000,2),6);
 assert.equal(energyDeltaWatts(22000000,10000000,2),null);
 assert.equal(energyDeltaWatts(0,10000000000,1),null);
});
test('macOS battery uses signed current, only while disconnected and discharging',async()=>{
 const {parseDarwinBattery}=await import('../src/tools/hardware-inventory.mjs');
 const value='  | "ExternalConnected" = No\n  | "IsCharging" = No\n  | "Voltage" = 12000\n  | "InstantAmperage" = 18446744073709550616\n  | "CurrentCapacity" = 66\n  | "MaxCapacity" = 100';
 assert.deepEqual(parseDarwinBattery(value),{percent:66,status:'discharging',watts:12});
 assert.deepEqual(parseDarwinBattery(value.replace('ExternalConnected" = No','ExternalConnected" = Yes')),{percent:66,status:'connected',watts:null});
});
test('clock values accept bounded kHz and preserve unavailable cores',async()=>{
 const {parseClockKHz}=await import('../src/tools/hardware-inventory.mjs');
 assert.equal(parseClockKHz('3989495'),3989.495);
 assert.equal(parseClockKHz('0'),null);
 assert.equal(parseClockKHz('invalid'),null);
});

test('Windows PDH CSV parses observed rates and rejects incomplete or invalid samples',async()=>{
 const {parseWindowsTypeperfRates}=await import('../src/tools/hardware-sensors.mjs');
 const header='"(PDH-CSV 4.0)","\\\\HOST\\PhysicalDisk(_Total)\\Disk Read Bytes/sec","\\\\HOST\\PhysicalDisk(_Total)\\Disk Write Bytes/sec"';
 assert.deepEqual(parseWindowsTypeperfRates(header+'\r\n"12/08/2026 23:52:50.969","0.000000","4038.748319"\r\n'),{readBytesPerSecond:0,writeBytesPerSecond:4039});
 assert.equal(parseWindowsTypeperfRates(header+'\n"time","-1","1"'),null);
 assert.equal(parseWindowsTypeperfRates(header),null);
});
test('Linux battery power fallback uses microamps and microvolts only during discharge',async()=>{
 const {batteryPowerFromCurrent}=await import('../src/tools/hardware-sensors.mjs');
 assert.equal(batteryPowerFromCurrent('Discharging','1000000','12000000'),12);
 assert.equal(batteryPowerFromCurrent('Charging','1000000','12000000'),null);
 assert.equal(batteryPowerFromCurrent('Discharging','1000000','0'),null);
 assert.equal(batteryPowerFromCurrent('Discharging','0','12000000'),0);
 assert.equal(batteryPowerFromCurrent('Discharging','99999999999','12000000'),null);
});
test('power failure reason distinguishes permission from missing and battery state',async()=>{
 const {powerUnavailable}=await import('../src/tools/hardware-sensors.mjs');
 assert.deepEqual(powerUnavailable({code:'EACCES'},'connected'),{watts:null,source:null,unavailableReason:'permission-denied'});
 assert.equal(powerUnavailable({code:'ENOENT'},'connected').unavailableReason,'battery-not-discharging');
 assert.equal(powerUnavailable(null,'discharging').unavailableReason,'sensor-unavailable');
 assert.deepEqual(powerUnavailable(null,'idle'),{watts:null,source:null,unavailableReason:'battery-not-discharging'});
});
