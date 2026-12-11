import {windowsBoardInventory} from './hardware-passport.mjs';
// Fixed, non-privileged inventory probes. No serial numbers, UUIDs, or raw registry output.
import { readFile, readdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import {capacityHealth,linuxBatteryHealth} from './advanced-hardware.mjs';
import {windowsBattery} from './windows-battery-monitor.mjs';
const run=promisify(execFile);
const read=path=>readFile(path,'utf8').then(v=>v.trim()).catch(()=>null);
const safe=value=>typeof value==='string' ? value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,120)||null:null;
const integer=(value,max)=>typeof value==='string'&&/^\d{1,10}$/.test(value)&&Number(value)<=max?Number(value):null;
export function parseClockKHz(value) {
  const khz=integer(value,100_000_000);
  return khz!==null&&khz>0?khz/1000:null;
}
export function parseDarwinBattery(input) {
  const properties=new Map();
  for(const line of String(input).split(/\r?\n/).slice(0,5000)){
    const match=line.match(/^\s*\|\s+"(ExternalConnected|IsCharging|Voltage|InstantAmperage|CurrentCapacity|MaxCapacity|CycleCount|AppleRawMaxCapacity|DesignCapacity)"\s*=\s*(Yes|No|-?\d{1,20})\s*$/);
    if(match)properties.set(match[1],match[2]);
  }
  if(!properties.size)return null;
  const external=properties.get('ExternalConnected'),charging=properties.get('IsCharging');
  const current=integer(properties.get('CurrentCapacity'),1e7),max=integer(properties.get('MaxCapacity'),1e7);
  const percent=current!==null&&max>0&&current<=max?Math.round(current/max*100):null;
  const status=charging==='Yes'?'charging':external==='Yes'?'connected':external==='No'&&charging==='No'?'discharging':null;
  const voltage=integer(properties.get('Voltage'),100000);
  let watts=null;
  try {
    const raw=properties.get('InstantAmperage');
    if(status==='discharging'&&voltage!==null&&raw&&/^-?\d{1,20}$/.test(raw)){
      const amps=BigInt(raw);
      if(amps>=-(1n<<63n)&&amps<(1n<<64n)){
        const ma=Number(BigInt.asIntN(64,amps));
        const w=-ma*voltage/1e6;
        if(ma<0&&Number.isFinite(w)&&w<=2000)watts=Number(w.toFixed(2));
      }
    }
  }catch{ /* Unavailable, never estimate. */ }
  const healthPercent=capacityHealth(integer(properties.get("AppleRawMaxCapacity"),1e7),integer(properties.get("DesignCapacity"),1e7));
  const cycleCount=integer(properties.get("CycleCount"),100000);
  return {percent,status,watts,...(healthPercent!==null?{healthPercent}:{}),...(cycleCount!==null?{cycleCount}:{})};
}
let pendingBattery=null;
export async function darwinBattery(){
  if(!pendingBattery)pendingBattery=run('/usr/sbin/ioreg',['-r','-c','AppleSmartBattery','-w0'],{timeout:2500,maxBuffer:512*1024})
    .then(({stdout})=>parseDarwinBattery(stdout)).catch(()=>null).finally(()=>{pendingBattery=null;});
  return pendingBattery;
}
async function linuxBattery() {
  const names=(await readdir('/sys/class/power_supply').catch(()=>[])).filter(n=>/^BAT\d{1,2}$/.test(n));
  if(names.length!==1)return null;
  const base='/sys/class/power_supply/'+names[0];
  const [capacity,rawStatus]=await Promise.all([read(base+'/capacity'),read(base+'/status')]);
  const status=({'Charging':'charging','Discharging':'discharging','Full':'full','Not charging':'connected'})[rawStatus]??null;
  return {percent:integer(capacity,100),status,...await linuxBatteryHealth(base)};
}
async function linuxCpu() {
  const count=os.cpus().length;
  if(!count||count>256)return {};
  const rows=await Promise.all(Array.from({length:count},async(_,i)=>{
    const base='/sys/devices/system/cpu/cpu'+i;
    const [frequency,core,pkg]=await Promise.all([read(base+'/cpufreq/scaling_cur_freq'),read(base+'/topology/core_id'),read(base+'/topology/physical_package_id')]);
    return {frequency:parseClockKHz(frequency),core:integer(core,100000),pkg:integer(pkg,100000)};
  }));
  const physicalCores=rows.every(r=>r.core!==null&&r.pkg!==null)?new Set(rows.map(r=>r.pkg+':'+r.core)).size:null;
  const perCoreFrequencyMHz=rows.map(r=>r.frequency);
  const frequencyMHz=perCoreFrequencyMHz.every(v=>v!==null)?Math.round(perCoreFrequencyMHz.reduce((a,b)=>a+b,0)/count):null;
  return {physicalCores,frequencyMHz,perCoreFrequencyMHz:perCoreFrequencyMHz.slice(0,64)};
}
async function linuxFans(){
  const chips=(await readdir('/sys/class/hwmon').catch(()=>[])).filter(n=>/^hwmon\d{1,3}$/.test(n)).slice(0,24);
  const rows=await Promise.all(chips.map(async chip=>{
    const base='/sys/class/hwmon/'+chip;
    const name=await read(base+'/name');
    if(!name||!/^[a-zA-Z0-9_.-]{1,30}$/.test(name))return [];
    const channels=(await readdir(base).catch(()=>[])).filter(n=>/^fan\d{1,2}_input$/.test(n)).slice(0,8);
    return Promise.all(channels.map(async channel=>({name:name+' '+chip+' '+channel.replace('_input',''),rpm:integer(await read(base+'/'+channel),100000)})));
  }));
  return rows.flat().filter(row=>row.rpm!==null).slice(0,32);
}
async function linuxGpu(){
  try{
    const {stdout}=await run('lspci',['-nn'],{timeout:1500,maxBuffer:64*1024});
    return stdout.split('\n').slice(0,256).flatMap(line=>{
      const match=line.match(/^[\da-f:.]+\s+(?:VGA compatible controller|3D controller|Display controller)\s+\[03[0-9a-f]{2}\]:\s+(.+)$/i);
      return match?[safe(match[1])]:[];
    }).filter(Boolean).slice(0,8);
  }catch{return [];}
}
async function linuxInventory(){
  const root='/sys/class/dmi/id/';
  const [manufacturer,model,motherboard,biosVersion,cpu,battery,fans,gpus]=await Promise.all([
    read(root+'sys_vendor'),read(root+'product_name'),read(root+'board_name'),read(root+'bios_version'),
    linuxCpu(),linuxBattery(),linuxFans(),linuxGpu(),
  ]);
  return {manufacturer:safe(manufacturer),model:safe(model),motherboard:safe(motherboard),biosVersion:safe(biosVersion),...cpu,battery,fans,gpus};
}
async function darwinInventory(){
  const sysctl=key=>run('/usr/sbin/sysctl',['-n',key],{timeout:1500,maxBuffer:4096}).then(({stdout})=>stdout.trim()).catch(()=>null);
  const [model,cores,battery]=await Promise.all([sysctl('hw.model'),sysctl('hw.physicalcpu'),darwinBattery()]);
  return {model:safe(model),physicalCores:integer(cores,4096),battery:battery?{percent:battery.percent,status:battery.status,healthPercent:battery.healthPercent,cycleCount:battery.cycleCount,...(battery.capacity?{capacity:battery.capacity}:{})}:null};
}
async function windowsInventory(){
  const [board,battery]=await Promise.all([windowsBoardInventory(),windowsBattery()]);
  return {manufacturer:board.manufacturer,model:board.model,motherboard:board.motherboard,biosVersion:board.biosVersion,battery:battery?{percent:battery.percent,status:battery.status,healthPercent:battery.healthPercent,cycleCount:battery.cycleCount,...(battery.capacity?{capacity:battery.capacity}:{})}:null};
}
let pending=null;
export async function hardwareInventory(){
  if(!pending){
    const provider=process.platform==='linux'?linuxInventory:process.platform==='darwin'?darwinInventory:process.platform==='win32'?windowsInventory:null;
    if(!provider)return null;
    pending=provider().catch(()=>null).finally(()=>{pending=null;});
  }
  return pending;
}
