import {parsePdhCsv} from './windows-pdh-snapshot.mjs';
const number=v=>Number.isSafeInteger(v)&&v>=0;
const rate=v=>Number.isFinite(v)&&v>=0&&v<=1e12?Math.round(v):null;
const diskId=/^(?:sd[a-z]{1,3}|hd[a-z]{1,3}|vd[a-z]{1,3}|xvd[a-z]{1,3}|nvme\d{1,3}n\d{1,3}|mmcblk\d{1,3})$/;
export function parseDiskDetailCounters(input,generations){
 const seen=new Set(),dupes=new Set(),rows=[];
 for(const line of String(input).split('\n').slice(0,4096)){
  const r=line.trim().split(/\s+/),name=r[2],generation=generations.get(name);
  if(!diskId.test(name??'')||typeof generation!=='string'||!/^\d{1,20}$/.test(generation)||r.length<14)continue;
  if(seen.has(name)){dupes.add(name);continue;}
  seen.add(name);
  const fields=[r[3],r[5],r[7],r[9],r[12]];
  if(!fields.every(x=>/^\d{1,16}$/.test(x)))continue;
  const [readOps,readSectors,writeOps,writeSectors,busyMs]=fields.map(Number);
  const read=readSectors*512,write=writeSectors*512;
  if(![read,write,readOps,writeOps,busyMs].every(number))continue;
  rows.push({name,generation,read,write,readOps,writeOps,busyMs});
 }
 return rows.filter(r=>!dupes.has(r.name)).slice(0,32);
}
export function deviceCounterRates(current,previous,seconds){
 if(!Number.isFinite(seconds)||seconds<.25||seconds>300)return [];
 const old=new Map(previous.map(r=>[r.name,r]));
 return current.flatMap(r=>{
  const p=old.get(r.name);
  if(!p||r.generation!==p.generation)return [];
  const keys=['read','write','readOps','writeOps','busyMs'];
  if(!keys.every(k=>number(r[k])&&number(p[k])&&r[k]>=p[k]))return [];
  const busy=(r.busyMs-p.busyMs)/(seconds*1000);
  return [{id:r.name,source:'linux-diskstats',readBytesPerSecond:rate((r.read-p.read)/seconds),writeBytesPerSecond:rate((r.write-p.write)/seconds),readIops:rate((r.readOps-p.readOps)/seconds),writeIops:rate((r.writeOps-p.writeOps)/seconds),busyRatio:busy<=1?busy:null}];
 }).slice(0,32);
}
const windowsKeys={'disk read bytes/sec':'readBytesPerSecond','disk write bytes/sec':'writeBytesPerSecond','disk reads/sec':'readIops','disk writes/sec':'writeIops','% idle time':'busyRatio'};
const idleRatio=v=>Number.isFinite(v)&&v>=0&&v<=100?(100-v)/100:null;
export function windowsPdhDeviceRates(input){
 const csv=parsePdhCsv(input);if(!csv)return [];
 const rows=new Map(),bad=new Set();
 for(let i=1;i<csv.headers.length;i++){
  const m=csv.headers[i].match(/^\\\\[^\\]+\\PhysicalDisk\((\d{1,3})(?: [^)]*)?\)\\(Disk Read Bytes\/sec|Disk Write Bytes\/sec|Disk Reads\/sec|Disk Writes\/sec|% Idle Time)$/i);
  if(!m)continue;
  const id='disk'+Number(m[1]),key=windowsKeys[m[2].toLowerCase()];
  const row=rows.get(id)??{id,source:'windows-pdh'};
  if(Object.hasOwn(row,key))bad.add(id);
  const v=csv.values[i],numeric=/^\d{1,16}(?:\.\d{1,9})?$/.test(v)?Number(v):NaN;
  row[key]=key==='busyRatio'?idleRatio(numeric):rate(numeric);
  rows.set(id,row);
 }
 return [...rows.values()].filter(r=>!bad.has(r.id)&&r.readBytesPerSecond!=null&&r.writeBytesPerSecond!=null).slice(0,32).map(r=>({id:r.id,source:r.source,readBytesPerSecond:r.readBytesPerSecond,writeBytesPerSecond:r.writeBytesPerSecond,readIops:r.readIops??null,writeIops:r.writeIops??null,busyRatio:r.busyRatio??null}));
}
export function windowsCimDeviceRates(input){
 let raw;try{raw=JSON.parse(String(input));}catch{return [];}
 const rows=new Map(),bad=new Set();
 for(const r of (Array.isArray(raw)?raw:[raw]).slice(0,128)){
  const m=typeof r?.Name==='string'&&r.Name.match(/^(\d{1,3})(?: .*)?$/);if(!m)continue;
  const id='disk'+Number(m[1]);if(rows.has(id))bad.add(id);
  const parse=v=>typeof v==='number'?rate(v):typeof v==='string'&&/^\d{1,16}$/.test(v)?rate(Number(v)):null;
  rows.set(id,{id,source:'windows-cim-disk',readBytesPerSecond:parse(r.DiskReadBytesPersec),writeBytesPerSecond:parse(r.DiskWriteBytesPersec),readIops:parse(r.DiskReadsPersec),writeIops:parse(r.DiskWritesPersec),busyRatio:idleRatio(typeof r.PercentIdleTime==='number'?r.PercentIdleTime:typeof r.PercentIdleTime==='string'&&/^\d{1,3}$/.test(r.PercentIdleTime)?Number(r.PercentIdleTime):NaN)});
 }
 return [...rows.values()].filter(r=>!bad.has(r.id)&&r.readBytesPerSecond!=null&&r.writeBytesPerSecond!=null).slice(0,32);
}
