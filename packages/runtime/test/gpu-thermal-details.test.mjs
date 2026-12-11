import test from 'node:test';
import assert from 'node:assert/strict';
import {parseGpuThermals} from '../src/tools/gpu-thermal-details.mjs';
test('AMD temperature labels distinguish edge, junction and memory; no positional guess',()=>{
 const r=parseGpuThermals([{label:'edge',input:'58000',crit:'95000'},{label:'junction',input:'72000',crit:'110000'},{label:'mem',input:'61000'},{label:'other',input:'99000'}]);
 assert.deepEqual(r,{edge:{celsius:58,criticalCelsius:95},junction:{celsius:72,criticalCelsius:110},memory:{celsius:61,criticalCelsius:null}});
 assert.equal(parseGpuThermals([{label:'edge',input:'58000'},{label:'edge',input:'60000'}]),null);
 assert.equal(parseGpuThermals([{label:null,input:'58000'}]),null);
});
