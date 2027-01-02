import test from 'node:test';
import assert from 'node:assert/strict';
import {parseWindowsBatteryReport} from '../src/tools/windows-battery-monitor.mjs';
test('WinRT battery reports separate health, charge and signed discharge power',()=>{
 assert.deepEqual(parseWindowsBatteryReport(JSON.stringify({status:'Discharging',remaining:20000,full:40000,design:50000,rate:-12500,cycleCount:66})),{percent:50,status:'discharging',healthPercent:80,cycleCount:66,watts:12.5,capacity:{unit:'Wh',full:40,design:50,remaining:20}});
 assert.equal(parseWindowsBatteryReport('{"status":"Charging","rate":12000,"remaining":40000,"full":50000}').watts,null);
 const idle=parseWindowsBatteryReport('{"status":"Idle","rate":-1000}');
 assert.equal(idle.watts,null);assert.equal(idle.status,'idle');
 assert.equal(parseWindowsBatteryReport('{"status":"NotPresent"}'),null);
});
test('unknown, sentinel and impossible readings stay unavailable',()=>{
 const b=parseWindowsBatteryReport('{"status":"Discharging","rate":-2147483648,"remaining":4294967295,"full":40000,"design":0,"cycleCount":4294967295}');
 assert.deepEqual(b,{percent:null,status:'discharging',healthPercent:null,cycleCount:null,watts:null});
 assert.equal(parseWindowsBatteryReport('{"status":"Invalid"}'),null);
});
test('prototype properties are not a battery state',()=>{
 assert.equal(parseWindowsBatteryReport('{"status":"__proto__"}'),null);
});
