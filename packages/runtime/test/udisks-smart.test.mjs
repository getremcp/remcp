import test from 'node:test';
import assert from 'node:assert/strict';
import {parseUdisksNvme} from '../src/tools/udisks-smart.mjs';
test('cached NVMe attributes use bytes and Kelvin, reject unavailable/unsafe data, preserve observed time',()=>{
 const at=1796781851000;
 const props=[{type:'t',data:at/1000},{type:'as',data:[]},{type:'t',data:8129},{type:'q',data:324}];
 const attrs={type:'a{sv}',data:[{percent_used:{type:'y',data:72},total_data_written:{type:'t',data:161155609088000},media_errors:{type:'t',data:0},temp_sensors:{type:'aq',data:[324,0,350]},wctemp:{type:'q',data:359},critical_temp_time:{type:'u',data:0},serial:{type:'s',data:'private'}}]};
 const r=parseUdisksNvme(props,attrs,at+1000);
 assert.equal(r.wearPercent,72);assert.equal(r.health,'passed');assert.equal(r.temperatureCelsius,50.85);assert.equal(r.smartObservedAt,at);assert.equal(r.nvmeDetails.writtenBytes,161155609088000);assert.equal(r.nvmeDetails.mediaErrors,0);assert.deepEqual(r.nvmeDetails.temperatureSensorsCelsius,[50.85,null,76.85]);assert.doesNotMatch(JSON.stringify(r),/private/);
 assert.equal(parseUdisksNvme([{type:'t',data:0},...props.slice(1)],attrs,at),null);
 assert.equal(parseUdisksNvme(props,attrs,at-61000),null);
});
test('ATA cache requires enabled supported and nonzero update, bad-sector unknown remains null',async()=>{
 const {parseUdisksAta}=await import('../src/tools/udisks-smart.mjs');
 const props=[{type:'b',data:true},{type:'b',data:true},{type:'t',data:1796782451},{type:'b',data:false},{type:'t',data:2361600},{type:'d',data:317},{type:'x',data:0},{type:'i',data:0},{type:'i',data:0}];
 const r=parseUdisksAta(props,1796782452000);
 assert.equal(r.powerOnHours,656);assert.equal(r.temperatureCelsius,43.85);assert.equal(r.ataDetails.badSectors,0);assert.equal(r.health,'passed');
 assert.equal(parseUdisksAta([{type:'b',data:false},...props.slice(1)],1796782452000),null);
});
