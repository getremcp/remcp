import {gpuIdentity,linuxPciGpuModel} from './gpu-identity.mjs';
import {linuxDiskLinkDetails} from './disk-link-details.mjs';
import {linuxDiskQueueDetails} from './disk-queue-details.mjs';
// Fixed read-only hardware inventory; no serial, UUID, mount path or PCI instance address.
import {readFile,readdir,readlink} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
const read=p=>readFile(p,'utf8').then(s=>s.trim()).catch(()=>null);
const list=p=>readdir(p).catch(()=>[]);
const label=v=>typeof v==='string'?v.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,120)||null:null;
const integer=(v,max=1e15,min=0)=>{
 const n=typeof v==='string'&&/^\d{1,16}$/.test(v)?Number(v):v;
 return Number.isSafeInteger(n)&&n>=min&&n<=max?n:null;
};
const diskId=/^(?:sd[a-z]{1,3}|hd[a-z]{1,3}|vd[a-z]{1,3}|xvd[a-z]{1,3}|nvme\d{1,3}n\d{1,3}|mmcblk\d{1,3}|disk\d{1,3})$/;
const sector=v=>integer(v,65536,128);
const pciId=v=>typeof v==='string'&&/^0x[0-9a-f]{4}$/i.test(v)?v.slice(2).toLowerCase():null;
const linkRate=v=>{
 const m=typeof v==='string'&&v.match(/^(\d{1,3}(?:\.\d{1,3})?) GT\/s PCIe$/);
 return m&&Number(m[1])<=128?Number(m[1]):null;
};
const diskRows=rows=>{
 const seen=new Set();
 return rows.filter(r=>r&&!seen.has(r.id)&&seen.add(r.id)).slice(0,32);
};
export function parseLinuxDisks(raw){
 return diskRows((Array.isArray(raw?.blockdevices)?raw.blockdevices:[]).slice(0,512).flatMap(r=>{
  if(r?.type!=='disk'||typeof r.name!=='string'||!diskId.test(r.name))return [];
  const capacityBytes=integer(r.size,1e15,1);if(capacityBytes===null)return [];
  return [{id:r.name,source:'linux-lsblk',model:label(r.model),firmware:label(r.rev),interface:label(r.tran),capacityBytes,
   rotational:typeof r.rota==='boolean'?r.rota:r.rota===0?false:r.rota===1?true:null,
   logicalSectorBytes:sector(r['log-sec']),physicalSectorBytes:sector(r['phy-sec'])}];
 }));
}
export function parseWindowsDisks(raw){
 return diskRows((Array.isArray(raw)?raw:raw?[raw]:[]).slice(0,64).flatMap(r=>{
  const index=integer(r?.Index,999),capacityBytes=integer(r?.Size,1e15,1);
  if(index===null||capacityBytes===null)return [];
  return [{id:'disk'+index,source:'windows-cim',model:label(r.Model),firmware:label(r.FirmwareRevision),interface:label(r.InterfaceType),capacityBytes,rotational:null,logicalSectorBytes:sector(r.BytesPerSector),physicalSectorBytes:null}];
 }));
}
export function parsePciAdapter(id,r){
 const vendorId=pciId(r?.vendor),deviceId=pciId(r?.device);
 if(!/^card\d{1,3}$/.test(id)||!vendorId||!deviceId)return null;
 const model=linuxPciGpuModel(vendorId,deviceId);
 return {id,source:'linux-pci',vendorId,deviceId,...(model?{model}:{}),subsystemVendorId:pciId(r.subsystem_vendor),subsystemDeviceId:pciId(r.subsystem_device),
  driver:typeof r.driver==='string'&&/^[a-zA-Z0-9_-]{1,32}$/.test(r.driver)?r.driver:null,
  currentLinkGTs:linkRate(r.current_link_speed),maxLinkGTs:linkRate(r.max_link_speed),currentLinkWidth:integer(r.current_link_width,64,1),maxLinkWidth:integer(r.max_link_width,64,1)};
}
export function parseLinuxMemorySummary(input){
 const found=new Map(),duplicate=new Set();
 const keys=['MemTotal','MemAvailable','Cached','Buffers','SwapTotal','SwapFree'];
 for(const line of String(input??'').slice(0,32768).split('\n')){
  const m=line.match(/^(\w+):\s+(\d{1,13}) kB$/);if(!m||!keys.includes(m[1]))continue;
  if(found.has(m[1]))duplicate.add(m[1]);
  found.set(m[1],integer(Number(m[2])*1024));
 }
 const val=k=>duplicate.has(k)?null:found.get(k)??null;
 const totalBytes=val('MemTotal');if(!totalBytes)return null;
 const bounded=(v,max)=>v!==null&&max!==null&&v<=max?v:null;
 return {source:'linux-meminfo',totalBytes,availableBytes:bounded(val('MemAvailable'),totalBytes),cachedBytes:bounded(val('Cached'),totalBytes),bufferBytes:bounded(val('Buffers'),totalBytes),swapTotalBytes:val('SwapTotal'),swapFreeBytes:bounded(val('SwapFree'),val('SwapTotal'))};
}
async function linuxDisks(){
 try{const {stdout}=await run('lsblk',['--json','--bytes','--nodeps','--output','NAME,TYPE,SIZE,ROTA,TRAN,MODEL,REV,LOG-SEC,PHY-SEC'],{timeout:1800,maxBuffer:131072});
 const disks=parseLinuxDisks(JSON.parse(stdout));
 return Promise.all(disks.map(async disk=>{const [queue,link]=await Promise.all([linuxDiskQueueDetails(disk.id),linuxDiskLinkDetails(disk.id,disk.interface)]);return {...disk,queue,link};}));}catch{return [];}
}
async function linuxAdapters(){
 const ids=(await list('/sys/class/drm')).filter(n=>/^card\d{1,3}$/.test(n)).slice(0,16);
 const keys=['vendor','device','subsystem_vendor','subsystem_device','current_link_speed','current_link_width','max_link_speed','max_link_width','vbios_version'];
 return (await Promise.all(ids.map(async id=>{
  const base='/sys/class/drm/'+id+'/device/';
  const fields=Object.fromEntries(await Promise.all(keys.map(async k=>[k,await read(base+k)])));
  const driver=await readlink(base+'driver').catch(()=>null);
  const adapter=parsePciAdapter(id,{...fields,driver:driver?.split('/').at(-1)});
  return adapter?{...adapter,...gpuIdentity(adapter),...(adapter.driver==='amdgpu'&&fields.vbios_version?{vbiosVersion:label(fields.vbios_version)}:{})}:null;
 }))).filter(Boolean);
}
async function linuxBoard(){
 const fields={boardVendor:'board_vendor',boardVersion:'board_version',biosVendor:'bios_vendor',biosDate:'bios_date',productFamily:'product_family',motherboard:'board_name',biosVersion:'bios_version',chassisVendor:'chassis_vendor',chassisType:'chassis_type'};
 const entries=await Promise.all(Object.entries(fields).map(async([key,file])=>[key,label(await read('/sys/class/dmi/id/'+file))]));
 return Object.fromEntries(entries);
}
export function parseWindowsBoard(stdout){
 const map={BaseBoardManufacturer:'boardVendor',BaseBoardVersion:'boardVersion',BIOSVendor:'biosVendor',BIOSReleaseDate:'biosDate',SystemFamily:'productFamily',SystemManufacturer:'manufacturer',SystemProductName:'model',BaseBoardProduct:'motherboard',BIOSVersion:'biosVersion'};
 const result={};
 for(const line of String(stdout??'').slice(0,65536).split(/\r?\n/)){
  const m=line.match(/^\s*(\w+)\s+REG_SZ\s+(.+)$/);
  if(m&&Object.hasOwn(map,m[1]))result[map[m[1]]]=label(m[2]);
 }
 return result;
}
let windowsBoardCache=null,windowsBoardPending=null;
export async function windowsBoardInventory(){
 if(windowsBoardCache&&Date.now()-windowsBoardCache.at<300000)return windowsBoardCache.value;
 if(!windowsBoardPending)windowsBoardPending=(async()=>{
  try{
   const {stdout}=await run('reg.exe',['query','HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS'],{windowsHide:true,timeout:4000,maxBuffer:65536});
   const value=parseWindowsBoard(stdout);
   if(Object.values(value).some(Boolean))windowsBoardCache={at:Date.now(),value};
   return value;
  }catch{return {};}
 })().finally(()=>{windowsBoardPending=null;});
 return windowsBoardPending;
}
export function parseWindowsAdapters(raw){
 return (Array.isArray(raw)?raw:raw?[raw]:[]).slice(0,16).flatMap((r,i)=>{
  const model=label(r?.Name);if(!model)return [];
  const pci=typeof r.PNPDeviceID==='string'?r.PNPDeviceID.match(/^PCI\\VEN_([0-9a-f]{4})&DEV_([0-9a-f]{4})(?:&|$)/i):null;
  const row={id:'gpu'+i,source:'windows-cim',model,driverVersion:label(r.DriverVersion),vendorId:pci?.[1].toLowerCase()??null,deviceId:pci?.[2].toLowerCase()??null};
  return [{...row,...gpuIdentity(row)}];
 });
}
export function parseDarwinPassport(raw){
 const disks=diskRows((Array.isArray(raw?.SPNVMeDataType)?raw.SPNVMeDataType:[]).slice(0,8).flatMap(r=>(Array.isArray(r?._items)?r._items:[]).slice(0,8).flatMap(d=>{
  if(typeof d?.bsd_name!=='string'||!/^disk\d{1,3}$/.test(d.bsd_name))return [];
  const capacityBytes=integer(d.size_in_bytes,1e15,1);if(capacityBytes===null)return [];
  return [{id:d.bsd_name,source:'darwin-profiler',model:label(d.device_model),firmware:label(d.device_revision),interface:'NVMe',capacityBytes,rotational:null,logicalSectorBytes:null,physicalSectorBytes:null}];
 })));
 const adapters=(Array.isArray(raw?.SPDisplaysDataType)?raw.SPDisplaysDataType:[]).slice(0,16).flatMap((r,i)=>{
  const model=label(r?.sppci_model);if(!model)return [];
  const row={id:'gpu'+i,source:'darwin-profiler',model,vendorId:null,deviceId:null,driverVersion:null,builtIn:r.sppci_bus==='spdisplays_builtin',gpuCores:integer(r.sppci_cores,4096,1)};
  return [{...row,...gpuIdentity(row)}];
 });
 const hw=raw?.SPHardwareDataType?.[0];
 return {disks,adapters,board:{productFamily:label(hw?.machine_name),bootRomVersion:label(hw?.boot_rom_version),osLoaderVersion:label(hw?.os_loader_version)},memory:null};
}
// diskutil's physical filter excludes synthesized APFS volumes and partitions.
// Retain profiler firmware only when BSD identifier AND size agree.
function physicalDarwinRows(listing){
 const whole=new Set((Array.isArray(listing?.WholeDisks)?listing.WholeDisks:[]).slice(0,128));
 return diskRows((Array.isArray(listing?.AllDisksAndPartitions)?listing.AllDisksAndPartitions:[]).slice(0,128).flatMap(r=>{
  if(typeof r?.DeviceIdentifier!=='string'||!/^disk\d{1,3}$/.test(r.DeviceIdentifier)||!whole.has(r.DeviceIdentifier))return [];
  const capacityBytes=integer(r.Size,1e15,1);
  return capacityBytes===null?[]:[{id:r.DeviceIdentifier,capacityBytes}];
 }));
}
export function mergeDarwinPhysicalDisks(profiler,listing,details){
 const physical=physicalDarwinRows(listing);
 if(!physical.length)return profiler;
 const prior=new Map(profiler.map(r=>[r.id,r]));
 const info=new Map((Array.isArray(details)?details:[]).slice(0,8).map(r=>[r?.DeviceIdentifier,r]));
 return physical.map(({id,capacityBytes})=>{
  const p=prior.get(id),old=p?.capacityBytes===capacityBytes?p:null;
  const candidate=info.get(id);
  const d=integer(candidate?.TotalSize,1e15,1)===capacityBytes?candidate:null;
  if(!d&&old)return old;
  return {id,source:'darwin-diskutil',model:label(d?.MediaName)??old?.model??null,firmware:old?.firmware??null,
   interface:label(d?.BusProtocol)??old?.interface??null,capacityBytes,rotational:d?.SolidState===true?false:null,
   logicalSectorBytes:sector(d?.DeviceBlockSize),physicalSectorBytes:null};
 });
}
async function darwinDiskutilJson(args){
 try{
  const {stdout}=await run('/usr/sbin/diskutil',args,{timeout:1800,maxBuffer:524288,killSignal:'SIGKILL'});
  const conversion=run('/usr/bin/plutil',['-convert','json','-o','-','-'],{timeout:1000,maxBuffer:524288,killSignal:'SIGKILL'});
  conversion.child.stdin.on('error',()=>{});
  conversion.child.stdin.end(stdout);
  return JSON.parse((await conversion).stdout);
 }catch{return null;}
}
export async function darwinPhysicalInventory(){
 if(process.platform!=='darwin')return {listing:null,details:[]};
 const listing=await darwinDiskutilJson(['list','-plist','physical']);
 const details=await Promise.all(physicalDarwinRows(listing).slice(0,8).map(r=>darwinDiskutilJson(['info','-plist',r.id])));
 return {listing,details};
}
let cached=null,pending=null;
async function staticPassport(){
 if(cached&&Date.now()-cached.at<300000)return cached;
 if(!pending)pending=(async()=>{
  let disks=[],adapters=[],board={};
  if(process.platform==='linux')[disks,adapters,board]=await Promise.all([linuxDisks(),linuxAdapters(),linuxBoard()]);
  cached={at:Date.now(),disks,adapters,board};return cached;
 })().finally(()=>{pending=null;});
 return pending;
}
export async function hardwarePassport(){
 if(!['linux','win32'].includes(process.platform))return null;
 const [stat,memory]=await Promise.all([staticPassport(),process.platform==='linux'?read('/proc/meminfo').then(parseLinuxMemorySummary):null]);
 return {...stat,...(process.platform==='win32'?{board:await windowsBoardInventory()}:{}),memory};
}
