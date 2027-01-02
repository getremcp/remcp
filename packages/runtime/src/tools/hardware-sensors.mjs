import {parseDarwinDiskCounters,darwinDeviceRates} from './darwin-disk-details.mjs';
import {parseDiskDetailCounters,deviceCounterRates,windowsPdhDeviceRates,windowsCimDeviceRates} from './disk-device-rates.mjs';
import {parsePdhCsv} from './windows-pdh-snapshot.mjs';
// Bounded, read-only host sensors. Never substitute TDP or charge rate for power draw.
import { readFile, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { darwinBattery } from './hardware-inventory.mjs';
import { windowsBattery } from './windows-battery-monitor.mjs';
const run=promisify(execFile);
const number = value => Number.isSafeInteger(value) && value >= 0;
const read = path => readFile(path,'utf8').then(value=>value.trim()).catch(()=>null);
export function parseLinuxDiskCounters(input, physicalNames) {
  return String(input).split('\n').slice(0,4096).flatMap(line=>{
    const row=line.trim().split(/\s+/), name=row[2];
    if (!physicalNames.has(name) || !/^[a-zA-Z0-9_-]{1,40}$/.test(name) || row.length<14) return [];
    if (!/^\d+$/.test(row[5]) || !/^\d+$/.test(row[9])) return [];
    const read=Number(row[5])*512, write=Number(row[9])*512;
    return number(read)&&number(write)?[{name,read,write}]:[];
  }).slice(0,64);
}
export function diskCounterRates(current,previous,seconds) {
  if (!Number.isFinite(seconds)||seconds<0.25||seconds>300||!current.length||current.length!==previous.length) return null;
  let read=0,write=0;
  const old=new Map(previous.map(row=>[row.name,row]));
  for (const row of current) {
    const p=old.get(row.name);
    if (!p || (row.generation!=null && p.generation!=null && row.generation!==p.generation) || ![row.read,row.write,p.read,p.write].every(number)||row.read<p.read||row.write<p.write) return null;
    read+=row.read-p.read; write+=row.write-p.write;
  }
  return number(read)&&number(write)?{readBytesPerSecond:Math.round(read/seconds),writeBytesPerSecond:Math.round(write/seconds)}:null;
}
export function batteryPowerWatts(status, raw) {
  if (status!=='Discharging'||typeof raw!=='string'||!/^\d{1,12}$/.test(raw)) return null;
  const watts=Number(raw)/1e6;
  return watts<=2000?watts:null;
}
export function batteryPowerFromCurrent(status,current,voltage){
  if(status!=='Discharging'||typeof current!=='string'||typeof voltage!=='string'||!/^\d{1,10}$/.test(current)||!/^\d{1,10}$/.test(voltage))return null;
  const amps=Number(current),volts=Number(voltage);
  if(volts<=0||volts>100000000)return null;
  const watts=amps*volts/1e12;
  return watts<=2000?Number(watts.toFixed(2)):null;
}
async function physicalDiskCounters() {
  const names=(await readdir('/sys/block')).filter(name=>/^(?:sd[a-z]+|nvme\d+n\d+|vd[a-z]+|hd[a-z]+|mmcblk\d+|xvd[a-z]+)$/.test(name)).slice(0,64);
  // Whole block devices only. Do not sum partitions, loop, mapper or RAID aliases.
  const generations=new Map(await Promise.all(names.map(async name=>[name,await read('/sys/block/'+name+'/diskseq')])));
  const raw=await readFile('/proc/diskstats','utf8');
  const details=parseDiskDetailCounters(raw,generations);
  return parseLinuxDiskCounters(raw,new Set(names)).map(row=>({...row,...details.find(d=>d.name===row.name)}));
}
export {parseDarwinDiskCounters};
export function parseWindowsDiskRates(input) {
  let parsed;
  try{parsed=JSON.parse(String(input));}catch{return null;}
  const rows=Array.isArray(parsed)?parsed:[parsed];
  const total=rows.slice(0,128).filter(row=>row?.Name==='_Total');
  if(total.length!==1)return null;
  const rate=value=>{
    const n=typeof value==='number'?value:typeof value==='string'&&/^\d{1,16}$/.test(value)?Number(value):NaN;
    return number(n)&&n<=1e12?n:null;
  };
  const readBytesPerSecond=rate(total[0].DiskReadBytesPersec),writeBytesPerSecond=rate(total[0].DiskWriteBytesPersec);
  return readBytesPerSecond===null||writeBytesPerSecond===null?null:{readBytesPerSecond,writeBytesPerSecond};
}
export function parseWindowsTypeperfRates(input) {
  const csv=parsePdhCsv(input);
  if(!csv)return null;
  const find=name=>{
    const ids=csv.headers.flatMap((h,i)=>h.toLowerCase().endsWith(name.toLowerCase())&&/^\\\\[^\\]+\\PhysicalDisk\(_Total\)\\/i.test(h)?[i]:[]);
    if(ids.length!==1)return null;
    const raw=csv.values[ids[0]];
    const n=/^\d{1,16}(?:\.\d{1,9})?$/.test(raw)?Number(raw):NaN;
    return Number.isFinite(n)&&n>=0&&n<=1e12?Math.round(n):null;
  };
  const readBytesPerSecond=find('\\PhysicalDisk(_Total)\\Disk Read Bytes/sec');
  const writeBytesPerSecond=find('\\PhysicalDisk(_Total)\\Disk Write Bytes/sec');
  return readBytesPerSecond===null||writeBytesPerSecond===null?null:{readBytesPerSecond,writeBytesPerSecond};
}
async function readDiskCounters() {
  if(process.platform==='linux')return physicalDiskCounters();
  const {stdout}=await run('/usr/sbin/ioreg',['-r','-c','IOBlockStorageDriver','-w0','-l','-d','2'],{timeout:2500,maxBuffer:512*1024});
  return parseDarwinDiskCounters(stdout);
}
let previous=null,pending=null;
async function sampleDisk(pdh=null) {
  try {
    if(process.platform==='win32'){
      if(pdh){
        const measured=parseWindowsTypeperfRates(pdh.stdout);
        if(measured)return {...measured,devices:windowsPdhDeviceRates(pdh.stdout)};
        if(pdh.timedOut||pdh.elapsedMs>3000)return null;
      }
      try {
        const {stdout}=await run('typeperf.exe',['\\PhysicalDisk(*)\\Disk Read Bytes/sec','\\PhysicalDisk(*)\\Disk Write Bytes/sec','-sc','1'],{windowsHide:true,timeout:3500,maxBuffer:64*1024});
        const measured=parseWindowsTypeperfRates(stdout);
        if(measured)return {...measured,devices:windowsPdhDeviceRates(stdout)};
      } catch { /* Localized counter names or unavailable PDH: try CIM. */ }
      const script='Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk | Select-Object Name,DiskReadBytesPersec,DiskWriteBytesPersec,DiskReadsPersec,DiskWritesPersec,PercentIdleTime | ConvertTo-Json -Compress';
      const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:4500,maxBuffer:64*1024});
      const total=parseWindowsDiskRates(stdout);const devices=windowsCimDeviceRates(stdout);
      return total||devices.length?{...total,devices}:null;
    }
    let current=await readDiskCounters(), at=performance.now();
    let prior=previous;
    if (!prior || at-prior.at<250 || at-prior.at>300000) {
      prior={at,rows:current}; await delay(1100);
      current=await readDiskCounters(); at=performance.now();
    }
    previous={at,rows:current};
    const seconds=(at-prior.at)/1000;
    const total=diskCounterRates(current,prior.rows,seconds);
    const devices=process.platform==='darwin'?darwinDeviceRates(current,prior.rows,seconds):deviceCounterRates(current.filter(r=>r.generation!=null),prior.rows.filter(r=>r.generation!=null),seconds);
    return total||devices.length?{...total,devices}:null;
  } catch {previous=null;return null;}
}
export async function diskIoRates(pdh=null) {
  if(!['linux','darwin','win32'].includes(process.platform))return null;
  if(!pending)pending=sampleDisk(pdh).finally(()=>{pending=null;});
  return pending;
}
export function energyDeltaWatts(before,after,seconds){
  if(!number(before)||!number(after)||after<before||!Number.isFinite(seconds)||seconds<0.25||seconds>10)return null;
  const watts=(after-before)/1e6/seconds;
  return watts<=2000?Number(watts.toFixed(2)):null;
}
export function powerUnavailable(error,batteryStatus){
  const unavailableReason=['EACCES','EPERM'].includes(error?.code)?'permission-denied':
    ['Charging','Full','Not charging','charging','connected','full','idle'].includes(batteryStatus)?'battery-not-discharging':'sensor-unavailable';
  return {watts:null,source:null,unavailableReason};
}
async function packagePower() {
  // Package domains only, no overlapping child/core/DRAM domains.
  const entries=(await readdir('/sys/class/powercap')).filter(n=>/^(?:intel|amd)-rapl:\d{1,3}$/.test(n)).slice(0,16);
  if(!entries.length)return null;
  const paths=entries.map(n=>'/sys/class/powercap/'+n);
  const names=await Promise.all(paths.map(p=>read(p+'/name')));
  if(!names.every(n=>n&&/^package-\d{1,3}$/.test(n)))return null;
  const snapshot=async()=>Promise.all(paths.map(async p=>{
    const v=(await readFile(p+'/energy_uj','utf8')).trim();return v&&/^\d{1,16}$/.test(v)?Number(v):null;
  }));
  const before=await snapshot(),start=performance.now();
  if(!before.every(number))return null;
  await delay(1000);
  const after=await snapshot(),seconds=(performance.now()-start)/1000;
  const watts=after.map((v,i)=>energyDeltaWatts(before[i],v,seconds));
  if(!watts.every(v=>v!==null))return null;
  const total=watts.reduce((sum,v)=>sum+v,0);
  return total<=2000?{watts:Number(total.toFixed(2)),source:'cpu-package'}:null;
}
let pendingPower=null;
async function samplePower(){
  let batteryStatus=null;
  try {
    const names=(await readdir('/sys/class/power_supply')).filter(name=>/^BAT\d{1,2}$/.test(name)).slice(0,8);
    if(names.length===1){
      const base='/sys/class/power_supply/'+names[0];
      const [status,power,current,voltage]=await Promise.all(['status','power_now','current_now','voltage_now'].map(f=>read(base+'/'+f)));
      batteryStatus=status;
      const watts=batteryPowerWatts(status,power)??batteryPowerFromCurrent(status,current,voltage);
      if(watts!==null)return {watts,source:'battery-discharge'};
    }
  } catch { /* No accessible battery. Try package sensor. */ }
  try{return await packagePower()??powerUnavailable(null,batteryStatus);}catch(error){return powerUnavailable(error,batteryStatus);}
}
export async function hardwarePower() {
  if(process.platform==='darwin'){
    const battery=await darwinBattery();
    return battery?.watts==null?powerUnavailable(null,battery?.status):{watts:battery.watts,source:'battery-discharge'};
  }
  if(process.platform==='win32'){
    const battery=await windowsBattery();
    return battery?.watts==null?powerUnavailable(null,battery?.status):{watts:battery.watts,source:'battery-discharge'};
  }
  if(process.platform!=='linux')return null;
  if(!pendingPower)pendingPower=samplePower().finally(()=>{pendingPower=null;});
  return pendingPower;
}
