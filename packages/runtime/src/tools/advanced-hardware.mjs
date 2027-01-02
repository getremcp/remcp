import {nvidiaExtraMetrics,amdExtraMetrics} from './discrete-gpu-details.mjs';
import {udisksNvmeSmart,udisksAtaSmart} from './udisks-smart.mjs';
import {linuxDdr5Spd} from './spd-ddr5.mjs';
import {amdGpuThermals} from './gpu-thermal-details.mjs';
import {linuxMemoryPressureDetails} from './memory-pressure-details.mjs';
import {gpuIdentity} from './gpu-identity.mjs';
import {parseNvmeHealthDetails} from './nvme-health-details.mjs';
import {cpuPassport,parseWindowsCpuPassport} from './cpu-passport.mjs';
import {linuxDdr4Spd} from './spd-ddr4.mjs';
import {linuxHwmonDetails} from './hwmon-details.mjs';
import {parseDmiMemoryDetails} from './memory-module-details.mjs';
// Fixed read-only probes. Never run sudo, install drivers, or return serials.
import {readFile,readdir,readlink} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {hardwarePassport,parseWindowsDisks,parseWindowsAdapters,parseDarwinPassport,darwinPhysicalInventory,mergeDarwinPhysicalDisks} from './hardware-passport.mjs';
import {nativeGpuMetrics,intelGpuMetrics} from './native-gpu-monitor.mjs';
import {windowsSmbiosMemory,smbiosMemoryType} from './windows-smbios-memory.mjs';
const run=promisify(execFile);
const read=p=>readFile(p,'utf8').then(s=>s.trim()).catch(()=>null);
const list=p=>readdir(p).catch(()=>[]);
const num=(v,max=Number.MAX_SAFE_INTEGER,min=0)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:null;
const parsed=(v,max=Number.MAX_SAFE_INTEGER,min=0)=>typeof v==='string'&&/^-?\d+(?:\.\d+)?$/.test(v)?num(Number(v),max,min):null;
const safe=v=>typeof v==='string'?v.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,120)||null:null;
export function capacityHealth(full,design){
  return num(full)!==null&&num(design)!==null&&design>0?num(Math.round(full/design*1000)/10,200):null;
}
export function parseLinuxBatteryCapacity(raw){
  for(const [unit,fullRaw,designRaw,remainingRaw] of [['Wh',raw?.energyFull,raw?.energyDesign,raw?.energyNow],['Ah',raw?.chargeFull,raw?.chargeDesign,raw?.chargeNow]]){
    const full=parsed(fullRaw,1e11,1),design=parsed(designRaw,1e11,1);
    if(full===null||design===null)continue;
    const remaining=parsed(remainingRaw,full);
    return {unit,full:full/1e6,design:design/1e6,remaining:remaining===null?null:remaining/1e6};
  }
  return null;
}
export async function linuxBatteryHealth(base){
  const [cycles,energyFull,energyDesign,energyNow,chargeFull,chargeDesign,chargeNow]=await Promise.all(['cycle_count','energy_full','energy_full_design','energy_now','charge_full','charge_full_design','charge_now'].map(f=>read(base+'/'+f)));
  const capacity=parseLinuxBatteryCapacity({energyFull,energyDesign,energyNow,chargeFull,chargeDesign,chargeNow});
  return {cycleCount:parsed(cycles,100000),healthPercent:capacity?capacityHealth(capacity.full,capacity.design):null,...(capacity?{capacity}:{})};
}
export function parseNvidiaMetrics(input){
  return String(input).split(/\r?\n/).slice(0,16).flatMap(line=>{
    const f=line.split(',').map(v=>v.trim());
    if(![7,8,9].includes(f.length)||!/^\d{1,2}$/.test(f[0])||!safe(f[1]))return [];
    const bytes=v=>{const n=parsed(v,1e7);return n===null?null:Math.round(n*1048576);};
    return [{name:safe(f[1]),id:'nvidia'+f[0],loadPercent:parsed(f[2],100),vramTotalBytes:bytes(f[3]),vramUsedBytes:bytes(f[4]),powerWatts:parsed(f[5],2000),temperatureCelsius:parsed(f[6],125,-40),...(f.length>=8?{frequencyMHz:parsed(f[7],10000)}:{}),...(f.length===9?{memoryClockMHz:parsed(f[8],20000)}:{}),source:'nvidia-smi',...(gpuIdentity({source:'nvidia-smi',model:safe(f[1])}).kind!=='unknown'?gpuIdentity({source:'nvidia-smi',model:safe(f[1])}):{})}];
  });
}
export async function nvidiaMetrics(execute=run){
  const base='index,name,utilization.gpu,memory.total,memory.used,power.draw,temperature.gpu,clocks.gr';
  const query=async fields=>parseNvidiaMetrics((await execute('nvidia-smi',['--query-gpu='+fields,'--format=csv,noheader,nounits'],{timeout:1800,maxBuffer:16384,windowsHide:true})).stdout);
  try{return await query(base+',clocks.mem');}
  catch(e){
    // Only an actual command exit may indicate an unsupported field.
    // Missing binaries or timeouts must not start another expensive probe.
    if(typeof e?.code!=='number'||e.killed)return [];
    try{return await query(base);}catch{return [];}
  }
}
export function parseAmdClock(label,hz,dpm){
  const frequency=label==='sclk'?parsed(hz,1e10):null;
  if(frequency!==null)return frequency/1e6;
  const active=String(dpm??'').slice(0,4096).split(/\r?\n/).flatMap(line=>{
    const m=line.match(/^\s*\d{1,3}:\s*(\d{1,5}(?:\.\d{1,3})?)\s*mhz\s*\*\s*$/i);
    return m?[parsed(m[1],10000)]:[];
  });
  return active.length===1?active[0]:null;
}
export function parseAmdPpt(label,input){
  const value=label==='PPT'?parsed(input,2e9):null;
  return value===null?null:value/1e6;
}
export function selectReportedPower(primary,advanced){
  if(primary?.watts!=null&&primary.source)return primary;
  const adapters=(advanced?.gpuMetrics??[]).filter(g=>g.source==='amdgpu-sysfs');
  if(adapters.length!==1)return primary;
  const watts=num(adapters[0].pptWatts,2000);
  return watts===null?primary:{watts,source:'amd-ppt'};
}
async function amdMetrics(){
  const cards=(await list('/sys/class/drm')).filter(n=>/^card\d{1,3}$/.test(n)).slice(0,8);
  return (await Promise.all(cards.map(async id=>{
    const base='/sys/class/drm/'+id+'/device';
    const driver=await readlink(base+'/driver').catch(()=>null);
    if(!driver?.endsWith('/amdgpu'))return null;
    const chips=(await list(base+'/hwmon')).filter(n=>/^hwmon\d{1,3}$/.test(n)).slice(0,4);
    const chip=chips.length===1?base+'/hwmon/'+chips[0]:null;
    const [busy,total,used,power,temp,label,hz,dpm,pptLabel,pptInput,mclk,gttTotal,gttUsed,visibleTotal,visibleUsed,memBusy,deviceId,vendorId,thermalDetails,extraGpuDetails]=await Promise.all([read(base+'/gpu_busy_percent'),read(base+'/mem_info_vram_total'),read(base+'/mem_info_vram_used'),chip?read(chip+'/power1_average'):null,chip?read(chip+'/temp1_input'):null,chip?read(chip+'/freq1_label'):null,chip?read(chip+'/freq1_input'):null,read(base+'/pp_dpm_sclk'),chip?read(chip+'/power1_label'):null,chip?read(chip+'/power1_input'):null,read(base+'/pp_dpm_mclk'),read(base+'/mem_info_gtt_total'),read(base+'/mem_info_gtt_used'),read(base+'/mem_info_vis_vram_total'),read(base+'/mem_info_vis_vram_used'),read(base+'/mem_busy_percent'),read(base+'/device'),read(base+'/vendor'),amdGpuThermals(chip),amdExtraMetrics(chip)]);
    const p=parsed(power,2e9),t=parsed(temp,125000,-40000);
    return {id,name:deviceId==='0x1636'?'AMD Radeon Graphics (Renoir)':'AMD graphics '+id,...gpuIdentity({source:'linux-pci',vendorId:vendorId?.slice(2),deviceId:deviceId?.slice(2)}),vendorId:vendorId?.slice(2),deviceId:deviceId?.slice(2),visibleVramTotalBytes:parsed(visibleTotal),visibleVramUsedBytes:parsed(visibleUsed),memoryLoadPercent:parsed(memBusy,100),...(thermalDetails?{thermalDetails}:{}),...(extraGpuDetails?{extraGpuDetails}:{}),loadPercent:parsed(busy,100),vramTotalBytes:parsed(total),vramUsedBytes:parsed(used),powerWatts:p===null?null:p/1e6,pptWatts:parseAmdPpt(pptLabel,pptInput),temperatureCelsius:t===null?null:t/1000,frequencyMHz:parseAmdClock(label,hz,dpm),memoryClockMHz:parseAmdClock(null,null,mclk),gttTotalBytes:parsed(gttTotal),gttUsedBytes:parsed(gttUsed),source:'amdgpu-sysfs'};
  }))).filter(Boolean);
}
export function parseSmartHealth(raw){
  const nv=raw?.nvme_smart_health_information_log;
  return {health:typeof raw?.smart_status?.passed==='boolean'?raw.smart_status.passed?'passed':'failed':null,
    wearPercent:num(nv?.percentage_used,255),temperatureCelsius:num(nv?.temperature??raw?.temperature?.current,125,-40),
    powerOnHours:num(nv?.power_on_hours??raw?.power_on_time?.hours,1e9)};
}
async function smartDevice(id){
  const cached=await udisksNvmeSmart(id).catch(()=>null);
  if(cached)return cached;
  // NVMe only: do not wake sleeping rotating disks or probe arbitrary device paths.
  let stdout,status='unavailable';
  try{({stdout}=await run('/usr/sbin/smartctl',['-a','-j','/dev/'+id],{timeout:1800,maxBuffer:131072}));}
  catch(e){
    if(e?.code==='ENOENT')status='tool-missing';
    else if(e?.code==='EACCES'||e?.code==='EPERM')status='permission-denied';
    else if(e?.killed===true)status='timeout';
    // smartctl bit 1 may indicate access failure; do not assume why.
    if(typeof e?.code==='number'&&e.code>=0&&(e.code&7)===0)stdout=e.stdout;
  }
  try{
    const raw=JSON.parse(stdout),health=parseSmartHealth(raw),nvmeDetails=parseNvmeHealthDetails(raw);
    const available=nvmeDetails!==null||health.health!==null||health.wearPercent!==null;
    return {...health,smartStatus:available?'reported':status,...(nvmeDetails?{nvmeDetails}:{})};
  }catch{return {...parseSmartHealth(null),smartStatus:status};}
}
async function linuxStorage(){
  const names=(await list('/sys/class/nvme')).filter(n=>/^nvme\d{1,3}$/.test(n)).slice(0,8);
  const nvme=await Promise.all(names.map(async id=>{
    const root='/sys/class/nvme/'+id;
    const [model,smart,chips]=await Promise.all([read(root+'/model'),smartDevice(id),list(root)]);
    let temperatureCelsius=smart.temperatureCelsius;
    if(temperatureCelsius===null){
      for(const chip of chips.filter(n=>/^hwmon\d{1,3}$/.test(n)).slice(0,4)){
        const base=root+'/'+chip;
        if(await read(base+'/name')!=='nvme')continue;
        const t=parsed(await read(base+'/temp1_input'),125000,-40000);
        if(t!==null){temperatureCelsius=t/1000;break;}
      }
    }
    return {id,model:safe(model),...smart,temperatureCelsius,source:smart.source??(smart.smartStatus==='reported'?'smartctl':'nvme-sysfs')};
  }));
  const ataIds=(await list('/sys/block')).filter(n=>/^sd[a-z]{1,3}$/.test(n)).slice(0,8);
  const ata=await Promise.all(ataIds.map(async id=>{
    const smart=await udisksAtaSmart(id).catch(()=>null);
    if(!smart)return null;
    return {id,model:safe(await read('/sys/block/'+id+'/device/model')),...smart};
  }));
  return [...nvme,...ata.filter(Boolean)].slice(0,8);
}
export function parseMemoryModules(input){
  return String(input).split(/(?:^|\n)\s*Memory Device\s*\n/).slice(1,65).flatMap(block=>{
    const size=block.match(/^\s*Size:\s*(\d+)\s+(MB|GB|TB)\s*$/m);
    if(!size)return [];
    const bytes=Number(size[1])*1024**({MB:2,GB:3,TB:4}[size[2]]);
    if(!num(bytes,1e15,1))return [];
    const type=block.match(/^\s*Type:\s*((?:LP)?DDR[2-6]X?|HBM[1-4]?)\s*$/m)?.[1]??null;
    const speed=block.match(/^\s*Configured Memory Speed:\s*(\d+)\s+MT\/s\s*$/m)?.[1];
    const rated=block.match(/^\s*Speed:\s*(\d+)\s+MT\/s\s*$/m)?.[1];
    const manufacturer=safe(block.match(/^\s*Manufacturer:\s*([^\r\n]+)$/m)?.[1]);
    const part=safe(block.match(/^\s*Part Number:\s*([^\r\n]+)$/m)?.[1]);
    const usable=v=>v&&!/^(?:unknown|not specified|none|to be filled by o\.e\.m\.)$/i.test(v);
    return [{sizeBytes:bytes,type,configuredMTs:parsed(speed,50000,1),...(rated?{ratedMTs:parsed(rated,50000,1)}:{}),...(usable(manufacturer)?{manufacturer}:{}),...(usable(part)&&/^[A-Za-z0-9_.+ -]{1,80}$/.test(part)?{partNumber:part}:{}),...parseDmiMemoryDetails(block)}];
  });
}
async function linuxMemory(){
  try{const {stdout}=await run('dmidecode',['--type','17'],{timeout:1800,maxBuffer:131072});return parseMemoryModules(stdout);}catch{return [];}
}
function parseWindowsMemory(v){
  return (Array.isArray(v)?v:v?[v]:[]).slice(0,64).flatMap(row=>{
    const sizeBytes=num(Number(row?.Capacity),1e15,1);
    return sizeBytes===null?[]:[{sizeBytes,type:smbiosMemoryType(row.SMBIOSMemoryType),configuredMTs:null,reportedClockMHz:num(row.ConfiguredClockSpeed,50000,1)}];
  });
}
export function parseDarwinHardware(raw){
  const memoryModules=(Array.isArray(raw?.SPMemoryDataType)?raw.SPMemoryDataType:[]).slice(0,64).flatMap(row=>{
    const size=String(row?.SPMemoryDataType??row?.dimm_size??'').match(/^(\d+) (MB|GB|TB)$/);
    if(!size)return [];
    const sizeBytes=num(Number(size[1])*1024**({MB:2,GB:3,TB:4}[size[2]]),1e15,1);
    const type=typeof row.dimm_type==='string'&&/^(?:LP)?DDR[2-6]X?$/.test(row.dimm_type)?row.dimm_type:null;
    return sizeBytes===null?[]:[{sizeBytes,type,configuredMTs:null,...(typeof row.dimm_speed==='string'&&/^\d+ MHz$/.test(row.dimm_speed)?{reportedClockMHz:parsed(row.dimm_speed.split(' ')[0],50000,1)}:{}),...(safe(row.dimm_manufacturer)?{manufacturer:safe(row.dimm_manufacturer)}:{})}];
  });
  const storage=(Array.isArray(raw?.SPNVMeDataType)?raw.SPNVMeDataType:[]).slice(0,8).flatMap(row=>
    (Array.isArray(row?._items)?row._items:[]).slice(0,8).flatMap(d=>{
      if(typeof d?.bsd_name!=='string'||!/^disk\d{1,3}$/.test(d.bsd_name))return [];
      return [{id:d.bsd_name,model:safe(d.device_model),source:'darwin-profiler',health:d.smart_status==='Verified'?'passed':d.smart_status==='Failing'?'failed':null,wearPercent:null,temperatureCelsius:null,powerOnHours:null}];
    })).slice(0,8);
  return {memoryModules,storage,passport:parseDarwinPassport(raw)};
}
async function darwinStatic(){
 const [profile,physical]=await Promise.all([
  run('/usr/sbin/system_profiler',['-json','SPMemoryDataType','SPNVMeDataType','SPDisplaysDataType','SPHardwareDataType'],{timeout:6000,maxBuffer:524288})
   .then(({stdout})=>parseDarwinHardware(JSON.parse(stdout))).catch(()=>({memoryModules:[],storage:[]})),
  darwinPhysicalInventory(),
 ]);
 const disks=mergeDarwinPhysicalDisks(profile.passport?.disks??[],physical.listing,physical.details);
 if(!profile.passport&&!disks.length)return profile;
 return {...profile,passport:{...(profile.passport??parseDarwinPassport(null)),disks}};
}
export function parseWindowsStorage(input){
  let raw;try{raw=JSON.parse(input);}catch{return [];}
  // DeviceId is ambiguous on a bare reliability counter: it may be a
  // PhysicalDisk.DeviceId or an MSFT_Disk.Number. Only accept the latter
  // when the bounded collector explicitly queried that MSFT_Disk object.
  const rows=(Array.isArray(raw)?raw:[raw]).slice(0,8);
  const measured=(value,max,min=0)=>Number.isInteger(value)?num(value,max,min):null;
  return rows.flatMap(r=>{
    const number=measured(r?.DiskNumber,999);
    if(r?.Association!=='msft-disk-number'||number===null||r.DeviceId!==String(number)||
       rows.filter(v=>v?.DiskNumber===number).length!==1)return [];
    const wearPercent=measured(r.Wear,255),temperatureCelsius=measured(r.Temperature,125,1),powerOnHours=measured(r.PowerOnHours,65535);
    if(wearPercent===null&&temperatureCelsius===null&&powerOnHours===null)return [];
    return [{id:'disk'+number,association:'msft-disk-number',model:null,source:'windows-reliability',health:null,wearPercent,temperatureCelsius,powerOnHours}];
  });
}
// Emit completed categories separately. A slow storage provider must not
// erase a successfully measured memory module; truncated JSON is discarded.
export function parseWindowsStatic(input){
  const found=new Map(),duplicates=new Set();
  for(const line of String(input??'').slice(0,65536).split(/\r?\n/).slice(0,16)){
    let record;try{record=JSON.parse(line);}catch{continue;}
    if(!['memory','storage','disks','adapters','cpu'].includes(record?.kind)||!Array.isArray(record.rows))continue;
    if(found.has(record.kind))duplicates.add(record.kind);
    found.set(record.kind,record.rows);
  }
  return {...(found.has('cpu')?{cpuDetails:duplicates.has('cpu')?null:parseWindowsCpuPassport(found.get('cpu'))}:{}),memoryModules:duplicates.has('memory')?[]:parseWindowsMemory(found.get('memory')),
    storage:duplicates.has('storage')?[]:parseWindowsStorage(JSON.stringify(found.get('storage')??[])),...(found.has('disks')||found.has('adapters')?{passport:{disks:duplicates.has('disks')?[]:parseWindowsDisks(found.get('disks')),adapters:duplicates.has('adapters')?[]:parseWindowsAdapters(found.get('adapters'))}}:{})};
}
// The existing 8.5s subprocess limit also bounds this read-only disk query.
export const WINDOWS_DISK_RELIABILITY_SCRIPT="try {$s=@(foreach($d in @(Get-CimInstance -OperationTimeoutSec 3 -Namespace root/Microsoft/Windows/Storage -ClassName MSFT_Disk -ErrorAction Stop | Select-Object -First 8)){try {if($null -eq $d.Number){continue};$r=@(Get-StorageReliabilityCounter -Disk $d -ThrottleLimit 1 -ErrorAction Stop);if($r.Count -ne 1 -or [string]$r[0].DeviceId -cne $d.Number.ToString([Globalization.CultureInfo]::InvariantCulture)){continue}; [pscustomobject]@{Association='msft-disk-number';DiskNumber=$d.Number;DeviceId=[string]$r[0].DeviceId;Temperature=$r[0].Temperature;Wear=$r[0].Wear;PowerOnHours=$r[0].PowerOnHours}}catch{}}); @{kind='storage';rows=$s} | ConvertTo-Json -Compress -Depth 4} catch {}";
const windowsStaticParts=[
  "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'",
  "try {$m=@(Get-CimInstance -OperationTimeoutSec 3 Win32_PhysicalMemory | Select-Object Capacity,SMBIOSMemoryType,ConfiguredClockSpeed); @{kind='memory';rows=$m} | ConvertTo-Json -Compress -Depth 4} catch {}",
  "try {$d=@(Get-CimInstance -OperationTimeoutSec 3 Win32_DiskDrive | Select-Object Index,Size,Model,FirmwareRevision,InterfaceType,BytesPerSector); @{kind='disks';rows=$d} | ConvertTo-Json -Compress -Depth 4} catch {}",
  "try {$g=@(Get-CimInstance -OperationTimeoutSec 3 Win32_VideoController | Select-Object Name,DriverVersion,PNPDeviceID); @{kind='adapters';rows=$g} | ConvertTo-Json -Compress -Depth 4} catch {}",
  "try {$c=@(Get-CimInstance -OperationTimeoutSec 3 Win32_Processor | Select-Object Name,Manufacturer,NumberOfCores,NumberOfLogicalProcessors,L2CacheSize,L3CacheSize,MaxClockSpeed,Architecture); @{kind='cpu';rows=$c} | ConvertTo-Json -Compress -Depth 4} catch {}",
  // Get-StorageReliabilityCounter -Disk binds the counter to the OS disk,
  // not a possibly unrelated PhysicalDisk.DeviceId. No serials/IDs retained.
  WINDOWS_DISK_RELIABILITY_SCRIPT,
];
async function windowsStatic(){
  const memoryModules=await windowsSmbiosMemory();
  const script=windowsStaticParts.filter((_,i)=>!memoryModules.length||i!==1).join('; ');
  let parsed;
  try{
    const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{timeout:8500,maxBuffer:65536,windowsHide:true});
    parsed=parseWindowsStatic(stdout);
  }catch(e){parsed=parseWindowsStatic(e?.stdout);}
  return {...parsed,memoryModules:memoryModules.length?memoryModules:parsed.memoryModules};
}
let staticCache=null,pendingStatic=null;
async function staticInventory(){
  if(staticCache&&Date.now()-staticCache.at<staticCache.ttl)return staticCache.value;
  if(!pendingStatic)pendingStatic=(process.platform==='darwin'?darwinStatic():process.platform==='win32'?windowsStatic():Promise.all([process.platform==='linux'?linuxStorage():[],process.platform==='linux'?linuxMemory():[],Promise.all([linuxDdr4Spd(),linuxDdr5Spd()]).then(rows=>rows.flat().slice(0,16))]).then(([storage,memoryModules,spdProfiles])=>({storage,memoryModules,spdProfiles})))
    .then(value=>{staticCache={at:Date.now(),value,ttl:process.platform==='win32'&&!value.memoryModules.length&&!value.storage.length?30000:300000};return value;}).finally(()=>{pendingStatic=null;});
  return pendingStatic;
}
export async function advancedHardware(pdh=null){
  const [stat,amd,nvidia,native,intel,passport,hwmon,cpuDetails,memoryPressureDetails]=await Promise.all([staticInventory(),process.platform==='linux'?amdMetrics():[],['linux','win32'].includes(process.platform)?nvidiaMetrics().then(nvidiaExtraMetrics):[],nativeGpuMetrics(process.platform,pdh),process.platform==='linux'?intelGpuMetrics():[],hardwarePassport().catch(()=>null),linuxHwmonDetails().catch(()=>[]),cpuPassport().catch(()=>null),linuxMemoryPressureDetails().catch(()=>null)]);
  const combinedPassport=process.platform==='darwin'&&stat.passport?{...stat.passport,at:staticCache?.at??null}:passport?{...passport,...(stat.passport?{disks:stat.passport.disks,adapters:stat.passport.adapters}:{}),at:stat.passport?staticCache?.at??passport.at:passport.at}:null;
  return {...stat,passport:combinedPassport,hwmon,...(memoryPressureDetails?{memoryPressureDetails}:{}),cpuDetails:cpuDetails??stat.cpuDetails??null,gpuMetrics:[...amd,...intel,...nvidia,...(nvidia.length&&process.platform==='win32'?[]:native)].slice(0,16),storageSampledAt:staticCache?.at??null};
}
