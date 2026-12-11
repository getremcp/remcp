import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDiskDetailCounters,deviceCounterRates,windowsPdhDeviceRates} from '../src/tools/disk-device-rates.mjs';
test('Linux rates use device generation, 512-byte sectors, IOPS and busy time',()=>{
 const line='8 0 sda 1 0 100 0 2 0 200 0 0 100 0';
 const old=parseDiskDetailCounters(line,new Map([['sda','10']]));
 const current=parseDiskDetailCounters('8 0 sda 5 0 104 0 8 0 208 0 0 600 0\n8 16 sdb 1 0 200 0 1 0 200 0 0 10 0',new Map([['sda','10'],['sdb','11']]));
 const rows=deviceCounterRates(current,old,2);
 assert.deepEqual(rows,[{id:'sda',source:'linux-diskstats',readBytesPerSecond:1024,writeBytesPerSecond:2048,readIops:2,writeIops:3,busyRatio:.25}]);
 assert.deepEqual(deviceCounterRates(current,[{...old[0],generation:'9'}],2),[]);
 assert.deepEqual(deviceCounterRates(old,current,2),[]);
 assert.deepEqual(deviceCounterRates(current,old,.1),[]);
 assert.doesNotMatch(JSON.stringify(rows),/generation/);
});
test('Windows disk counters use numeric disk index, never mount names or host',()=>{
 const h=['(PDH-CSV 4.0)','\\\\HOST\\PhysicalDisk(0 C:)\\Disk Read Bytes/sec','\\\\HOST\\PhysicalDisk(0 C:)\\Disk Write Bytes/sec','\\\\HOST\\PhysicalDisk(_Total)\\Disk Read Bytes/sec','\\\\HOST\\PhysicalDisk(1 D:)\\Disk Read Bytes/sec','\\\\HOST\\PhysicalDisk(1 D:)\\Disk Write Bytes/sec'];
 const csv=(a,b)=>[a,b].map(r=>r.map(x=>'"'+x+'"').join(',')).join('\n');
 const rows=windowsPdhDeviceRates(csv(h,['time','0','12.5','2','25','30']));
 assert.deepEqual(rows,[{id:'disk0',source:'windows-pdh',readBytesPerSecond:0,writeBytesPerSecond:13,readIops:null,writeIops:null,busyRatio:null},{id:'disk1',source:'windows-pdh',readBytesPerSecond:25,writeBytesPerSecond:30,readIops:null,writeIops:null,busyRatio:null}]);
 assert.doesNotMatch(JSON.stringify(rows),/HOST|C:|D:/);
 assert.deepEqual(windowsPdhDeviceRates(csv([...h,h[1]],['time','0','12.5','2','25','30','99'])).map(r=>r.id),['disk1']);
});
test('Windows optional operations and busy time use measured operation rates and complement of idle time',()=>{
 const h=['(PDH-CSV 4.0)','\\\\HOST\\PhysicalDisk(0 C:)\\Disk Read Bytes/sec','\\\\HOST\\PhysicalDisk(0 C:)\\Disk Write Bytes/sec','\\\\HOST\\PhysicalDisk(0 C:)\\Disk Reads/sec','\\\\HOST\\PhysicalDisk(0 C:)\\Disk Writes/sec','\\\\HOST\\PhysicalDisk(0 C:)\\% Idle Time'];
 const csv=(a,b)=>[a,b].map(r=>r.map(x=>'"'+x+'"').join(',')).join('\n');
 const row=windowsPdhDeviceRates(csv(h,['time','0','12.5','2.3','8.6','75']))[0];
 assert.equal(row.readIops,2);assert.equal(row.writeIops,9);assert.equal(row.busyRatio,.25);
 assert.equal(windowsPdhDeviceRates(csv(h,['time','0','12.5','2.3','8.6','101']))[0].busyRatio,null);
});
