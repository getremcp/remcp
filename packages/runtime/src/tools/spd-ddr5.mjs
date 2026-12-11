// DDR5 base SPD geometry and timings for conventional symmetric monolithic
// UDIMM/SO-DIMM. JESD400-5 base fields: 512-byte CRC, ps timing values,
// tRFC in ns. No writes, raw I2C, unique serial reads, or XMP/EXPO decoding.
import {open,readdir} from 'node:fs/promises';
import {spdCrc16} from './spd-ddr4.mjs';
const root='/sys/bus/i2c/drivers/spd5118';
export function parseDdr5Spd(b,mfg,part){
 if(!Buffer.isBuffer(b)||b.length!==512||b[2]!==0x12||(b[1]>>4)!==1||(b[0]>>4&7)!==3||
   (b[19]&0xc3)!==0||spdCrc16(b.subarray(0,510))!==b.readUInt16LE(510))return null;
 const form=({2:'UDIMM',3:'SO-DIMM'})[b[3]&15];if(!form)return null;
 const density=[0,4,8,12,16,24,32,48,64][b[4]&31],die=b[4]>>5,device=b[6]>>5,
   ranks=((b[234]>>3)&7)+1,channels=b[235]>>5,bus=b[235]&7,extension=(b[235]>>3)&3;
 if(!density||die!==0||device>3||(b[234]&0x40)||channels>1||bus>2||extension>1||(b[8]&31)!==0)return null;
 const subchannels=2**channels,deviceWidthBits=4*2**device,perChannel=8*2**bus;
 if(perChannel<deviceWidthBits)return null;
 const dataWidthBits=perChannel*subchannels;
 // ECC extension code 1 is not needed to compute usable capacity. Preserve
 // unknown total width rather than assuming a DDR4-style extra 8 bits.
 const totalWidthBits=extension===0?dataWidthBits:null;
 const sizeBytes=density*1024**3/8*(perChannel/deviceWidthBits)*ranks*subchannels;
 const tck=b.readUInt16LE(20),tmax=b.readUInt16LE(22);
 if(!Number.isSafeInteger(sizeBytes)||sizeBytes<128*1024**2||sizeBytes>1024**4||tck<200||tck>1000||tmax<tck)return null;
 const timing=(offset,scale=1000)=>{const v=b.readUInt16LE(offset);return v>0&&v<65535?v/scale:null;};
 const manufacturerCode=Buffer.isBuffer(mfg)&&mfg.length===2&&!mfg.every(v=>v===0)&&!mfg.every(v=>v===255)?[...mfg].map(v=>v.toString(16).padStart(2,'0')).join(':'):null;
 const partNumber=Buffer.isBuffer(part)&&part.length===30&&part.every(v=>v>=32&&v<=126)?part.toString('ascii').trim()||null:null;
 return {source:'ddr5-spd',type:'DDR5',formFactor:form,sizeBytes,rankCount:ranks,subchannels,deviceWidthBits,dataWidthBits,totalWidthBits,
  ratedMTs:Math.round(2e6/tck),tCKminNs:tck/1000,tAAminNs:timing(30),tRCDminNs:timing(32),tRPminNs:timing(34),tRASminNs:timing(36),tRCminNs:timing(38),tRFC1minNs:timing(42,1),manufacturerCode,partNumber};
}
async function exact(handle,length,offset){
 const b=Buffer.alloc(length);let n=0;
 while(n<length){const {bytesRead}=await handle.read(b,n,length-n,offset+n);if(!bytesRead)return null;n+=bytesRead;}
 return b;
}
export async function linuxDdr5Spd(){
 if(process.platform!=='linux')return [];
 const names=(await readdir(root).catch(()=>[])).filter(n=>/^\d{1,4}-005[0-7]$/.test(n)).sort().slice(0,16),rows=[];
 for(const name of names){
  let h;
  try{
   h=await open(root+'/'+name+'/eeprom','r');
   const b=await exact(h,512,0);if(!parseDdr5Spd(b))continue;
   // Manufacturing fields only; skip bytes 517–520 (serial number).
   const mfg=await exact(h,2,512).catch(()=>null),part=await exact(h,30,521).catch(()=>null);
   const p=parseDdr5Spd(b,mfg,part);if(p)rows.push(p);
  }catch{}finally{await h?.close().catch(()=>{});}
 }
 return rows;
}
