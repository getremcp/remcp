import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDdr4Spd,spdCrc16} from '../src/tools/spd-ddr4.mjs';
function fixture(){
 const b=Buffer.alloc(128);b[0]=0x23;b[1]=0x11;b[2]=0x0c;b[3]=3;b[4]=0x85;b[12]=9;b[13]=3;b[18]=5;b[24]=110;b[25]=110;b[26]=110;b[27]=0x11;b[28]=0;b[29]=0x6e;b[30]=0xf0;b[31]=0x0a;
 b.writeUInt16LE(spdCrc16(b.subarray(0,126)),126);return b;
}
test('DDR4 SPD CRC, standard timings and module geometry are decoded without active-clock claims',()=>{
 const b=fixture(),r=parseDdr4Spd(b,Buffer.from([0x80,0x2c]),Buffer.from('TEST-16GB-3200      '));
 assert.equal(r.type,'DDR4');assert.equal(r.sizeBytes,16*1024**3);assert.equal(r.formFactor,'SO-DIMM');assert.equal(r.rankCount,2);assert.equal(r.ratedMTs,3200);assert.equal(r.tAAminNs,13.75);assert.equal(r.tRCDminNs,13.75);assert.equal(r.tRPminNs,13.75);assert.equal(r.tRASminNs,32);assert.equal(r.manufacturerCode,'80:2c');assert.equal(r.partNumber,'TEST-16GB-3200');
 assert.equal(r.configuredMTs,undefined);assert.equal(r.serial,undefined);
 b[24]++;assert.equal(parseDdr4Spd(b),null);
});
test('unknown memory type/timebase/package and incomplete base are not guessed',()=>{
 for(const [offset,value] of [[2,0x12],[17,1],[6,0x80]]){const b=fixture();b[offset]=value;b.writeUInt16LE(spdCrc16(b.subarray(0,126)),126);assert.equal(parseDdr4Spd(b),null);}
 assert.equal(parseDdr4Spd(fixture().subarray(0,127)),null);
});
