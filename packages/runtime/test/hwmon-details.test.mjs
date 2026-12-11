import test from 'node:test';
import assert from 'node:assert/strict';
import {parseHwmonReading} from '../src/tools/hwmon-details.mjs';
test('hwmon uses driver units, preserves zero and does not infer a temperature from unknown chips',()=>{
 assert.deepEqual(parseHwmonReading('hwmon7','amdgpu','in0','1162','vddgfx',null,null),{id:'hwmon7:in0',driver:'amdgpu',channel:'in0',label:'vddgfx',metric:'voltage',value:1.162,max:null,critical:null,source:'linux-hwmon'});
 assert.equal(parseHwmonReading('hwmon3','nvme','temp1','42850','Composite','85000','90000').critical,90);
 assert.equal(parseHwmonReading('hwmon2','asus','fan1','0','cpu_fan',null,null).value,0);
 assert.equal(parseHwmonReading('hwmon3','unknown','temp1','42850',null,null,null),null);
 assert.equal(parseHwmonReading('hwmon3','amdgpu','in0','Infinity',null,null,null),null);
 assert.equal(parseHwmonReading('hwmon3','amdgpu','in0','1200','/home/private',null,null).label,null);
});
