import test from 'node:test';
import assert from 'node:assert/strict';
import {spdCrc16} from '../src/tools/spd-ddr4.mjs';
import {parseDdr5Spd} from '../src/tools/spd-ddr5.mjs';
const crc=b=>{b.writeUInt16LE(spdCrc16(b.subarray(0,510)),510);return b;};
function fixture(){
 const b=Buffer.alloc(512);b[0]=0x30;b[1]=0x11;b[2]=0x12;b[3]=3;b[4]=4;b[6]=0x20;b[234]=0;b[235]=0x22;
 for(const [offset,v] of [[20,400],[22,833],[30,16000],[32,16000],[34,16000],[36,32000],[38,48000],[42,295]])b.writeUInt16LE(v,offset);
 return crc(b);
}
test('synthetic symmetric 16 GiB DDR5 SO-DIMM, CRC and timing units',()=>{
 const b=fixture(),p=parseDdr5Spd(b,Buffer.from([0x80,0x2c]),Buffer.from('TEST-DDR5'.padEnd(30)));
 assert.equal(p.sizeBytes,16*1024**3);assert.equal(p.ratedMTs,5000);assert.equal(p.subchannels,2);assert.equal(p.dataWidthBits,64);assert.equal(p.deviceWidthBits,8);assert.equal(p.tCKminNs,.4);assert.equal(p.tAAminNs,16);assert.equal(p.tRFC1minNs,295);
 assert.equal(p.partNumber,'TEST-DDR5');b[30]^=1;assert.equal(parseDdr5Spd(b),null);
});
test('rejects unknown geometry, time bases, mixed ranks and truncated EEPROM',()=>{
 for(const [index,value] of [[4,0x24],[234,0x40],[19,1],[235,0xff],[3,6],[2,0x0c]]){const b=fixture();b[index]=value;assert.equal(parseDdr5Spd(crc(b)),null);}
 assert.equal(parseDdr5Spd(fixture().subarray(0,128)),null);
});
