// DDR4 JEDEC SPD base block; only an already-bound ee1004 kernel driver.
// Never open raw I2C devices or read the unique serial number bytes 325–328.
import {open,readdir} from 'node:fs/promises';
const DRIVER='/sys/bus/i2c/drivers/ee1004';
export function spdCrc16(bytes){
 let crc=0;
 for(const byte of bytes){
  crc^=byte<<8;
  for(let i=0;i<8;i++)crc=((crc<<1)^((crc&0x8000)?0x1021:0))&0xffff;
 }
 return crc;
}
export function parseDdr4Spd(b,mfg,part){
 if(!Buffer.isBuffer(b)||b.length!==128||b[2]!==0x0c||(b[1]>>4)!==1||(b[0]&15)<1||
    (b[0]>>4&7)!==2||b[17]!==0||(b[6]&0x80)!==0||spdCrc16(b.subarray(0,126))!==b.readUInt16LE(126))return null;
 const density=b[4]&15,widthCode=b[12]&7,busCode=b[13]&7,rankCount=((b[12]>>3)&7)+1,extension=(b[13]>>3)&3;
 // Only symmetric monolithic DDR4 modules with conventional JEDEC geometry.
 if(density>7||widthCode>3||busCode>3||extension>1||(b[12]&0x40))return null;
 const deviceWidthBits=4*2**widthCode,dataWidthBits=8*2**busCode,totalWidthBits=dataWidthBits+(extension?8:0);
 if(dataWidthBits<deviceWidthBits)return null;
 const sizeBytes=32*1024**2*2**density*(dataWidthBits/deviceWidthBits)*rankCount;
 const ps=(coarse,fine)=>coarse*125+(fine==null?0:b.readInt8(fine));
 const tck=ps(b[18],125);
 if(tck<250||tck>5000||sizeBytes<128*1024**2||sizeBytes>1024**4)return null;
 const timing=(coarse,fine)=>{const v=ps(coarse,fine);return v>0&&v<=1e7?v/1000:null;};
 const form=({1:'RDIMM',2:'UDIMM',3:'SO-DIMM',4:'LRDIMM'})[b[3]&15]??null;
 const manufacturerCode=Buffer.isBuffer(mfg)&&mfg.length===2&&!mfg.every(v=>v===0)&&!mfg.every(v=>v===255)?[...mfg].map(v=>v.toString(16).padStart(2,'0')).join(':'):null;
 const partNumber=Buffer.isBuffer(part)&&part.length===20&&part.every(v=>v>=32&&v<=126)?part.toString('ascii').trim()||null:null;
 return {source:'ddr4-spd',type:'DDR4',formFactor:form,sizeBytes,rankCount,deviceWidthBits,dataWidthBits,totalWidthBits,
  ratedMTs:Math.round(2e6/tck),tCKminNs:tck/1000,tAAminNs:timing(b[24],123),tRCDminNs:timing(b[25],122),tRPminNs:timing(b[26],121),
  tRASminNs:timing((b[27]&15)*256+b[28]),tRCminNs:timing((b[27]>>4)*256+b[29],120),tRFC1minNs:timing(b.readUInt16LE(30)),
  manufacturerCode,partNumber};
}
async function readExact(handle,length,offset){
 const b=Buffer.alloc(length);let done=0;
 while(done<length){
  const {bytesRead}=await handle.read(b,done,length-done,offset+done);
  if(!bytesRead)return null;
  done+=bytesRead;
 }
 return b;
}
export async function linuxDdr4Spd(){
 if(process.platform!=='linux')return [];
 const names=(await readdir(DRIVER).catch(()=>[])).filter(n=>/^\d{1,4}-005[0-7]$/.test(n)).sort().slice(0,16);
 const rows=[];
 // Sequential reads avoid stressing the shared bus. No extra reads on each live scan:
 // the caller retains these static profiles in its existing inventory cache.
 for(const name of names){
  let handle;
  try{
   handle=await open(DRIVER+'/'+name+'/eeprom','r');
   const base=await readExact(handle,128,0);
   if(!parseDdr4Spd(base))continue;
   const [mfg,part]=[(base[0]&15)>=3?await readExact(handle,2,320).catch(()=>null):null,(base[0]&15)>=3?await readExact(handle,20,329).catch(()=>null):null];
   const row=parseDdr4Spd(base,mfg,part);
   if(row)rows.push(row);
  }catch{ /* Missing access or unreadable SPD is not an error for system monitoring. */ }
  finally{await handle?.close().catch(()=>{});}
 }
 return rows;
}
