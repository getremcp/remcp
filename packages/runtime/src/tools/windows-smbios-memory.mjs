import {smbiosModuleDetails} from './memory-module-details.mjs';
// Best-effort read-only registry fast path. Interpret only bounded Type 17
// numeric fields; skip the string area entirely (no serials or asset tags).
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
const MAX_TABLE=1024*1024;
// SMBIOSMemoryType is the raw DMTF Type 17 enumeration, not CIM MemoryType.
const types={18:'DDR',19:'DDR2',20:'DDR2',24:'DDR3',26:'DDR4',27:'LPDDR',28:'LPDDR2',29:'LPDDR3',30:'LPDDR4',32:'HBM',33:'HBM2',34:'DDR5',35:'LPDDR5',36:'HBM3'};
export const smbiosMemoryType=n=>Number.isInteger(n)&&Object.hasOwn(types,n)?types[n]:null;
export function parseRawSmbiosMemory(raw){
  if(!Buffer.isBuffer(raw)||raw.length<14||raw.length>MAX_TABLE)return [];
  const major=raw[1],minor=raw[2];
  if(![2,3].includes(major)||raw.readUInt32LE(4)!==raw.length-8)return [];
  const modern=major===3&&minor>=1;
  let p=8,records=0;
  const modules=[],handles=new Set();
  while(p+4<=raw.length&&records++<4096){
    const type=raw[p],length=raw[p+1];
    if(length<4||p+length+2>raw.length)return [];
    const end=raw.indexOf(Buffer.from([0,0]),p+length);
    if(end<0)return [];
    if(type===127)return length===4&&end+2===raw.length?modules:[];
    if(type===17&&length>=0x15){
      const size=raw.readUInt16LE(p+0x0c);
      if(size!==0&&size!==0xffff){
        let sizeBytes=null;
        if(size===0x7fff){
          if(length>=0x20){
            const ext=raw.readUInt32LE(p+0x1c);
            if(ext>0&&ext<=0x7fffffff)sizeBytes=ext*1048576;
          }
        }else sizeBytes=(size&0x7fff)*(size&0x8000?1024:1048576);
        if(Number.isSafeInteger(sizeBytes)&&sizeBytes>0&&sizeBytes<=1e15){
          const handle=raw.readUInt16LE(p+2);
          // Duplicate populated handles are ambiguous, reject the table.
          if(handles.has(handle)||modules.length>=64)return [];
          handles.add(handle);
          let speed=length>=0x22?raw.readUInt16LE(p+0x20):0;
          if(speed===0xffff&&modern&&minor>=3&&length>=0x5c)speed=raw.readUInt32LE(p+0x58);
          if(speed<=0||speed>50000)speed=null;
          let rated=length>=0x17?raw.readUInt16LE(p+0x15):0;
          if(rated===0xffff&&modern&&minor>=3&&length>=0x58)rated=raw.readUInt32LE(p+0x54);
          const ratedFields=rated>0&&rated<=50000?(modern?{ratedMTs:rated}:{ratedClockMHz:rated}):{};
          modules.push({...ratedFields,sizeBytes,type:smbiosMemoryType(raw[p+0x12]),configuredMTs:modern?speed:null,reportedClockMHz:modern?null:speed,...smbiosModuleDetails(raw,p,length)});
        }
      }
    }
    p=end+2;
  }
  return [];
}
export function parseRegistrySmbiosMemory(input){
  if(typeof input!=='string'||input.length>MAX_TABLE*2+4096)return [];
  const matches=[...input.matchAll(/^\s*SMBiosData\s+REG_BINARY\s+([0-9a-f]+)\s*$/gim)];
  if(matches.length!==1||matches[0][1].length%2||matches[0][1].length>MAX_TABLE*2)return [];
  return parseRawSmbiosMemory(Buffer.from(matches[0][1],'hex'));
}
export async function windowsSmbiosMemory(){
  if(process.platform!=='win32')return [];
  try{
    const {stdout}=await run('reg.exe',['query','HKLM\\SYSTEM\\CurrentControlSet\\Services\\mssmbios\\Data','/v','SMBiosData'],{windowsHide:true,timeout:1800,maxBuffer:MAX_TABLE*2+4096});
    return parseRegistrySmbiosMemory(stdout);
  }catch{return [];}
}
