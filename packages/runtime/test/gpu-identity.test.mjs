import test from 'node:test';
import assert from 'node:assert/strict';
import {gpuIdentity} from '../src/tools/gpu-identity.mjs';
test('exact verified PCI IDs classify known APU and virtual GPUs; unknown AMD is not assumed discrete',()=>{
 assert.equal(gpuIdentity({source:'linux-pci',vendorId:'1002',deviceId:'1636'}).kind,'integrated');
 assert.equal(gpuIdentity({source:'linux-pci',vendorId:'1af4',deviceId:'1050'}).kind,'virtual');
 assert.equal(gpuIdentity({source:'linux-pci',vendorId:'1002',deviceId:'ffff'}).kind,'unknown');
});
test('Apple built-in chip and discrete model families are explicit, not inferred from memory size',()=>{
 assert.equal(gpuIdentity({source:'darwin-profiler',model:'Apple M1',builtIn:true}).kind,'integrated');
 assert.equal(gpuIdentity({source:'darwin-profiler',model:'Apple M1'}).kind,'unknown');
 assert.equal(gpuIdentity({source:'nvidia-smi',model:'NVIDIA GeForce RTX 4060 Laptop GPU'}).kind,'discrete');
 assert.equal(gpuIdentity({source:'windows-cim',model:'Microsoft Basic Display Adapter'}).kind,'unknown');
});
test('Windows extracts only PCI product identity, Apple built-in core count is reported',async()=>{
 const {parseWindowsAdapters,parseDarwinPassport}=await import('../src/tools/hardware-passport.mjs');
 const row=parseWindowsAdapters([{Name:'Microsoft Basic Display Adapter',PNPDeviceID:'PCI\\VEN_1AF4&DEV_1050&SUBSYS_00000000\\PRIVATE'}])[0];
 assert.equal(row.kind,'virtual');assert.equal(row.vendorId,'1af4');assert.equal(row.deviceId,'1050');assert.doesNotMatch(JSON.stringify(row),/PRIVATE|PNPDeviceID/);
 const apple=parseDarwinPassport({SPDisplaysDataType:[{sppci_model:'Apple M1',sppci_bus:'spdisplays_builtin',sppci_cores:'7'}]}).adapters[0];
 assert.equal(apple.kind,'integrated');assert.equal(apple.gpuCores,7);
});
