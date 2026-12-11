import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDarwinDiskCounters} from '../src/tools/hardware-sensors.mjs';
import {darwinDeviceRates} from '../src/tools/darwin-disk-details.mjs';
const input=(id='0x123',read=100,write=200,ops=10)=>[
 '+-o IOBlockStorageDriver  <class IOBlockStorageDriver, id '+id+', registered>',
 '  | "Statistics" = {"Bytes (Read)"='+read+',"Bytes (Write)"='+write+',"Operations (Read)"='+ops+',"Operations (Write)"='+ops+'}',
 '  +-o APPLE SSD Media <class IOMedia, id 0x456, registered>',
 '      "Whole" = Yes',
 '      "BSD Name" = "disk0"'
].join('\n');
test('Mac rates use whole media name and private driver generation, not partitions or registry IDs',()=>{
 const before=parseDarwinDiskCounters(input());
 const after=parseDarwinDiskCounters(input('0x123',2100,4200,18));
 assert.deepEqual(darwinDeviceRates(after,before,2),[{id:'disk0',source:'darwin-ioreg',readBytesPerSecond:1000,writeBytesPerSecond:2000,readIops:4,writeIops:4,busyRatio:null}]);
 assert.deepEqual(darwinDeviceRates(parseDarwinDiskCounters(input('0x124',2100,4200,18)),before,2),[]);
 assert.deepEqual(darwinDeviceRates(parseDarwinDiskCounters(input().replace('Whole" = Yes','Whole" = No')),before,2),[]);
 assert.deepEqual(darwinDeviceRates(after,before,.1),[]);
 assert.deepEqual(darwinDeviceRates(before,after,2),[]);
});
test('ambiguous whole media names and duplicate driver identities never map to a disk',()=>{
 const a=parseDarwinDiskCounters(input()+'\n'+input('0x124'));
 assert.deepEqual(darwinDeviceRates(a,a,2),[]);
 const b=parseDarwinDiskCounters(input()+'\n'+input());
 assert.deepEqual(b,[]);
});
