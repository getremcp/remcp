import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRawSmbiosMemory,parseRegistrySmbiosMemory} from '../src/tools/windows-smbios-memory.mjs';
function table(major,minor,records){
 const end=Buffer.from([127,4,0xff,0xff,0,0]);
 const data=Buffer.concat([...records,end]),header=Buffer.alloc(8);
 header[1]=major;header[2]=minor;header.writeUInt32LE(data.length,4);
 return Buffer.concat([header,data]);
}
function memory(size,type,speed,extended=0,length=40){
 const data=Buffer.alloc(length);data[0]=17;data[1]=length;
 data.writeUInt16LE(size,12);data[18]=type;
 if(length>=32)data.writeUInt32LE(extended,28);
 if(length>=34)data.writeUInt16LE(speed,32);
 return Buffer.concat([data,Buffer.from('PRIVATE_SERIAL\0PRIVATE_PART\0\0')]);
}
test('SMBIOS 2.x and 3.0 configured MHz remain distinct from 3.1+ MT/s',()=>{
 const old=parseRawSmbiosMemory(table(2,8,[memory(6144,7,1600)]));
 assert.deepEqual(old,[{sizeBytes:6442450944,type:null,configuredMTs:null,reportedClockMHz:1600}]);
 assert.deepEqual(parseRawSmbiosMemory(table(3,0,[memory(8192,26,2666)])),[{sizeBytes:8589934592,type:'DDR4',configuredMTs:null,reportedClockMHz:2666}]);
 const modern=parseRawSmbiosMemory(table(3,3,[memory(0x7fff,34,5600,65536),memory(0,34,0),memory(0xffff,34,0)]));
 assert.deepEqual(modern,[{sizeBytes:68719476736,type:'DDR5',configuredMTs:5600,reportedClockMHz:null}]);
 assert.doesNotMatch(JSON.stringify(modern),/PRIVATE|serial/);
});
test('raw tables reject incorrect lengths, malformed structure, missing end marker and duplicate registry values',()=>{
 const good=table(2,8,[memory(6144,7,0)]);
 assert.equal(parseRegistrySmbiosMemory('  SMBiosData    REG_BINARY    '+good.toString('hex'))[0].sizeBytes,6442450944);
 assert.deepEqual(parseRawSmbiosMemory(good.subarray(0,-1)),[]);
 const broken=Buffer.from(good);broken[9]=3;
 assert.deepEqual(parseRawSmbiosMemory(broken),[]);
 const line='SMBiosData REG_BINARY '+good.toString('hex');
 assert.deepEqual(parseRegistrySmbiosMemory(line+'\n'+line),[]);
});
test('raw DMTF enum does not confuse older DDR with CIM MemoryType codes',async()=>{
 const {smbiosMemoryType}=await import('../src/tools/windows-smbios-memory.mjs');
 assert.equal(smbiosMemoryType(0x12),'DDR');
 assert.equal(smbiosMemoryType(0x13),'DDR2');
 assert.equal(smbiosMemoryType(0x15),null);
 assert.equal(smbiosMemoryType(0x24),'HBM3');
});
test('SMBIOS module reports form factor, widths, rank and configured voltage without strings',()=>{
 const record=memory(8192,26,3200,0,40);
 record.writeUInt16LE(72,8);record.writeUInt16LE(64,10);record[14]=13;record[27]=2;record.writeUInt16LE(1200,38);
 const row=parseRawSmbiosMemory(table(3,3,[record]))[0];
 assert.equal(row.formFactor,'SO-DIMM');assert.equal(row.totalWidthBits,72);assert.equal(row.dataWidthBits,64);assert.equal(row.rankCount,2);assert.equal(row.configuredVoltageMv,1200);
 assert.doesNotMatch(JSON.stringify(row),/PRIVATE/);
});
test('rated and configured speeds are separate with version-dependent units',()=>{
 const record=memory(8192,26,2666);record.writeUInt16LE(3200,0x15);
 const modern=parseRawSmbiosMemory(table(3,3,[record]))[0];
 assert.equal(modern.ratedMTs,3200);assert.equal(modern.configuredMTs,2666);
 const old=parseRawSmbiosMemory(table(2,8,[record]))[0];
 assert.equal(old.ratedClockMHz,3200);assert.equal(old.reportedClockMHz,2666);assert.equal(old.ratedMTs,undefined);
});
