import test from 'node:test';
import assert from 'node:assert/strict';
import {parseLinuxDisks,parsePciAdapter,parseWindowsDisks,parseLinuxMemorySummary} from '../src/tools/hardware-passport.mjs';
test('physical disks exclude virtual devices and never expose serials or paths',()=>{
 const rows=parseLinuxDisks({blockdevices:[
  {name:'sda',type:'disk',size:2000000000000,rota:false,tran:'usb',model:'T7',rev:'1','log-sec':512,'phy-sec':4096,serial:'secret',mountpoint:'/home/secret'},
  {name:'nvme0n1',type:'disk',size:512000000000,rota:false,tran:'nvme'},
  {name:'zram0',type:'disk',size:100},{name:'loop0',type:'loop',size:100},{name:'sda1',type:'part',size:10}]});
 assert.equal(rows.length,2);assert.equal(rows[0].capacityBytes,2000000000000);assert.equal(rows[0].physicalSectorBytes,4096);assert.equal(rows[0].rotational,false);
 assert.doesNotMatch(JSON.stringify(rows),/secret|mountpoint|serial/);
});
test('PCI readings are bounded and IDs are product IDs, not device instance identifiers',()=>{
 const row=parsePciAdapter('card1',{vendor:'0x1002',device:'0x1636',subsystem_vendor:'0x1043',subsystem_device:'0x12fd',current_link_speed:'8.0 GT/s PCIe',current_link_width:'16',max_link_speed:'8.0 GT/s PCIe',max_link_width:'16',driver:'amdgpu'});
 assert.equal(row.currentLinkGTs,8);assert.equal(row.currentLinkWidth,16);assert.equal(row.vendorId,'1002');
 assert.equal(parsePciAdapter('card1',{vendor:'0x1002',device:'0x1636',current_link_width:'9999'}).currentLinkWidth,null);
 assert.equal(parsePciAdapter('../bad',{vendor:'0x1002',device:'0x1636'}),null);
});
test('Windows disk drive reports OS interface, not inferred physical SSD or bus',()=>{
 const rows=parseWindowsDisks([{Index:0,Size:'64424509440',Model:'QEMU HARDDISK',InterfaceType:'SCSI',FirmwareRevision:'2.5+',BytesPerSector:512,SerialNumber:'secret'}]);
 assert.equal(rows[0].interface,'SCSI');assert.equal(rows[0].rotational,null);assert.equal(rows[0].capacityBytes,64424509440);assert.doesNotMatch(JSON.stringify(rows),/secret/);
});
test('Linux memory summary preserves kernel definitions and zero swap',()=>{
 const row=parseLinuxMemorySummary('MemTotal: 16384 kB\nMemAvailable: 8192 kB\nCached: 1024 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n');
 assert.equal(row.totalBytes,16777216);assert.equal(row.availableBytes,8388608);assert.equal(row.swapTotalBytes,0);
});
test('module detail normalizer only reads recognized numeric and categorical fields',async()=>{
 const {parseDmiMemoryDetails}=await import('../src/tools/memory-module-details.mjs');
 assert.deepEqual(parseDmiMemoryDetails('Form Factor: SODIMM\nTotal Width: 64 bits\nData Width: 64 bits\nRank: 2\nConfigured Voltage: 1.2 V\nSerial Number: PRIVATE'),{formFactor:'SO-DIMM',totalWidthBits:64,dataWidthBits:64,rankCount:2,configuredVoltageMv:1200});
});
test('Windows BIOS registry ignores private fields and preserves firmware details',async()=>{
 const {parseWindowsBoard}=await import('../src/tools/hardware-passport.mjs');
 assert.deepEqual(parseWindowsBoard('    BIOSVendor    REG_SZ    Ubuntu distribution of EDK II\r\n    BIOSReleaseDate    REG_SZ    10/08/2026\r\n    BIOSVersion    REG_SZ    2025.11-3ubuntu7.4\r\n    SystemSerialNumber    REG_SZ    private'),{biosVendor:'Ubuntu distribution of EDK II',biosDate:'10/08/2026',biosVersion:'2025.11-3ubuntu7.4'});
});
test('macOS profiler selects actual SSD firmware/capacity and graphics model',async()=>{
 const {parseDarwinPassport}=await import('../src/tools/hardware-passport.mjs');
 const row=parseDarwinPassport({SPNVMeDataType:[{_items:[{bsd_name:'disk0',device_model:'APPLE SSD AP0256Q',device_revision:'591.40.3',size_in_bytes:251000193024,serial_number:'private'}]}],SPDisplaysDataType:[{sppci_model:'Apple M1'}],SPHardwareDataType:[{machine_name:'MacBook Air',boot_rom_version:'20457.41.3',serial_number:'private'}]});
 assert.equal(row.disks[0].capacityBytes,251000193024);assert.equal(row.disks[0].firmware,'591.40.3');
 assert.equal(row.adapters[0].model,'Apple M1');assert.equal(row.board.bootRomVersion,'20457.41.3');
 assert.doesNotMatch(JSON.stringify(row),/private|serial/);
});
test('Darwin physical inventory augments NVMe and includes external disks without identifiers',async()=>{
 const {parseDarwinPassport,mergeDarwinPhysicalDisks}=await import('../src/tools/hardware-passport.mjs');
 const original=parseDarwinPassport({SPNVMeDataType:[{_items:[{bsd_name:'disk0',device_model:'APPLE SSD',device_revision:'1.2',size_in_bytes:251000193024}]}]});
 const listing={WholeDisks:['disk0','disk2','disk0s1','../bad'],AllDisksAndPartitions:[{DeviceIdentifier:'disk0',Size:251000193024},{DeviceIdentifier:'disk2',Size:500000000000},{DeviceIdentifier:'disk0s1',Size:100}]};
 const info=[{DeviceIdentifier:'disk0',TotalSize:251000193024,MediaName:'APPLE SSD',BusProtocol:'Apple Fabric',SolidState:true,DeviceBlockSize:4096,DiskUUID:'PRIVATE'},
 {DeviceIdentifier:'disk2',TotalSize:500000000000,MediaName:'External SSD',BusProtocol:'USB',SolidState:true,DeviceBlockSize:512,VolumeName:'PRIVATE'},
 {DeviceIdentifier:'disk9',TotalSize:1,MediaName:'Unexpected'}];
 const disks=mergeDarwinPhysicalDisks(original.disks,listing,info);
 assert.equal(disks.length,2);
 assert.deepEqual(disks[0],{id:'disk0',source:'darwin-diskutil',model:'APPLE SSD',firmware:'1.2',interface:'Apple Fabric',capacityBytes:251000193024,rotational:false,logicalSectorBytes:4096,physicalSectorBytes:null});
 assert.equal(disks[1].interface,'USB');
 assert.doesNotMatch(JSON.stringify(disks),/PRIVATE|disk9|disk0s1/);
 assert.deepEqual(mergeDarwinPhysicalDisks(original.disks,null,[]),original.disks);
 const partial=mergeDarwinPhysicalDisks(original.disks,listing,[]);
 assert.equal(partial[0].firmware,'1.2');
 assert.equal(partial[1].capacityBytes,500000000000);
 assert.equal(partial[1].rotational,null);
 assert.equal(mergeDarwinPhysicalDisks(original.disks,listing,[{...info[0],TotalSize:9}])[0].interface,'NVMe');
});
test('Acer Intel Cherryview gets a named PCI passport without guessing for adjacent IDs',async()=>{
 const {gpuIdentity}=await import('../src/tools/gpu-identity.mjs');
 const acer=parsePciAdapter('card0',{vendor:'0x8086',device:'0x22b1',driver:'i915'});
 assert.equal(acer.model,'Intel HD Graphics (Cherryview)');
 assert.deepEqual(gpuIdentity(acer),{kind:'integrated',kindSource:'pci-product-id'});
 for(const [vendor,device] of [['0x8086','0x22bf'],['0x1234','0x22b1']]){
  const other=parsePciAdapter('card0',{vendor,device,driver:'i915'});
  assert.equal(other.model,undefined);
  assert.deepEqual(gpuIdentity(other),{kind:'unknown',kindSource:null});
 }
 const renoir=parsePciAdapter('card1',{vendor:'0x1002',device:'0x1636',driver:'amdgpu'});
 assert.equal(renoir.model,'AMD Radeon Graphics (Renoir)');
 assert.equal(gpuIdentity(renoir).kind,'integrated');
});
