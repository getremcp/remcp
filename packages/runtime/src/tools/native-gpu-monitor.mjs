import {gpuIdentity} from './gpu-identity.mjs';
// Fixed native read-only probes. Driver-specific values are never presented as
// dedicated VRAM, wall power or per-adapter readings when the scope is wider.
import {execFile} from 'node:child_process';
import {readFile,readdir,readlink} from 'node:fs/promises';
import {promisify} from 'node:util';
import {parsePdhCsv} from './windows-pdh-snapshot.mjs';
const run=promisify(execFile);
const bounded=(v,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=max?v:null;
function base(id,name,source){
  return {id,name,source,loadPercent:null,vramUsedBytes:null,vramTotalBytes:null,
    sharedAllocatedBytes:null,powerWatts:null,temperatureCelsius:null};
}
export function parseDarwinGpu(input,appleSilicon=false){
  const blocks=String(input).split(/\r?\n/).filter(s=>/^\s*\|\s*"PerformanceStatistics"\s*=|^\s*"PerformanceStatistics"\s*=/.test(s));
  // Multi-accelerator association is intentionally unavailable until a
  // verified registry-to-display mapping exists.
  if(blocks.length!==1)return [];
  const block=blocks[0];
  const metric=(key,max)=>{
    const escaped=key.replace(/[.*+?^\x24{}()|[\]\\]/g,'\\$&');
    const hits=[...block.matchAll(new RegExp('"'+escaped+'"\\s*=\\s*(\\d{1,16})(?=\\s*[,}])','g'))];
    return hits.length===1?bounded(Number(hits[0][1]),max):null;
  };
  const loadPercent=metric('Device Utilization %',100)??metric('GPU Activity(%)',100);
  if(loadPercent===null)return [];
  return [{...base('apple0',appleSilicon?'Apple GPU':'macOS graphics','darwin-ioreg'),loadPercent,
    sharedAllocatedBytes:appleSilicon?metric('Alloc system memory',1e15):null}];
}
export function parseWindowsGpu(input,{pdhIndexedInstances=false}={}){
  let raw;try{raw=JSON.parse(input);}catch{return [];}
  const rows=Array.isArray(raw)?raw:raw?[raw]:[];
  if(!rows.length||rows.length>1024)return [];
  const engines=new Map(),instances=new Set();
  for(const row of rows){
    if(row?.Name==='_Total')continue;
    // Real WDDM driver engine labels include bounded spaces, e.g.
    // "High Priority 3D" and "Video Codec 0". Match the physical engine
    // identity only; labels, PID and LUID stay internal to this parser.
    // PDH qualifies duplicate instance names as #1, #2, ...; the first has
    // no #0 suffix (Microsoft "Specifying a Counter Path"). These denote
    // distinct measured instances, not separate physical engines.
    const match=typeof row?.Name==='string'&&row.Name.match(/^pid_\d+_(luid_0x[0-9a-f]{1,16}_0x[0-9a-f]{1,16}_phys_\d+_eng_\d+)_engtype_([\w-]+(?: [\w-]+)*)(?:#([1-9]\d{0,3}))?$/i);
    const value=bounded(row?.UtilizationPercentage,100);
    if(!match||match[0]!==row.Name||match[2].length>64||value===null||
        (match[3]&&(!pdhIndexedInstances||Number(match[3])>1024)))return [];
    const key=row.Name.toLowerCase();
    if(instances.has(key))return [];
    instances.add(key);
    const engine=match[1].toLowerCase();
    const total=(engines.get(engine)??0)+value;
    if(total>100)return [];
    engines.set(engine,total);
  }
  if(!engines.size)return [];
  return [{...base('wddm0','Windows GPU engines · all adapters','windows-wddm'),loadPercent:Math.max(...engines.values())}];
}
// English PDH counter names are a fast path. Localized/unavailable counters
// fall back to bounded CIM; never synthesize zero on a failed query.
export function parseWindowsGpuTypeperf(input){
  const csv=parsePdhCsv(input);
  if(!csv)return [];
  const {headers,values}=csv;
  const engines=[],seen=new Set(),mem={Dedicated:new Map(),Shared:new Map()};
  const invalid=new Set();
  for(let i=1;i<headers.length;i++){
    const header=headers[i];
    const engine=header.match(/^\\\\[^\\]+\\GPU Engine\(([^)]+)\)\\Utilization Percentage$/i);
    const memory=header.match(/^\\\\[^\\]+\\GPU Adapter Memory\((luid_0x[0-9a-f]{1,16}_0x[0-9a-f]{1,16}_phys_\d+)\)\\(Dedicated|Shared) Usage$/i);
    if(!engine&&!memory)continue;
    const value=/^\d{1,16}(?:\.\d{1,9})?$/.test(values[i])?Number(values[i]):NaN;
    if(engine){
      if(seen.has(engine[1].toLowerCase())||bounded(value,100)===null)return [];
      seen.add(engine[1].toLowerCase());engines.push({Name:engine[1],UtilizationPercentage:value});
    }else{
      const kind=memory[2].toLowerCase()==='dedicated'?'Dedicated':'Shared';
      const id=memory[1].toLowerCase();
      if(mem[kind].has(id)||bounded(value,1e15)===null){invalid.add(kind);continue;}
      mem[kind].set(id,Math.round(value));
    }
  }
  const rows=parseWindowsGpu(JSON.stringify(engines),{pdhIndexedInstances:true});
  if(!rows.length)return [];
  const total=kind=>{
    if(invalid.has(kind)||!mem[kind].size)return null;
    return bounded([...mem[kind].values()].reduce((a,b)=>a+b,0),1e15);
  };
  return [{...rows[0],vramUsedBytes:total('Dedicated'),sharedUsedBytes:total('Shared')}];
}
const gpuCounters=['\\GPU Engine(*)\\Utilization Percentage','\\GPU Adapter Memory(*)\\Dedicated Usage','\\GPU Adapter Memory(*)\\Shared Usage'];
let pendingWindowsGpu=null;
async function windowsGpuMetrics(){
  let timedOut=false;
  try{
    const {stdout}=await run('typeperf.exe',[...gpuCounters,'-sc','1'],{windowsHide:true,timeout:5500,maxBuffer:512*1024});
    const rows=parseWindowsGpuTypeperf(stdout);
    if(rows.length)return rows;
  }catch(e){timedOut=e?.killed===true;}
  if(timedOut)return [];
  try{
    const {stdout}=await run('typeperf.exe',[gpuCounters[0],'-sc','1'],{windowsHide:true,timeout:4000,maxBuffer:512*1024});
    const rows=parseWindowsGpuTypeperf(stdout);
    if(rows.length)return rows;
  }catch(e){if(e?.killed===true)return [];}
  try{
    const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command','Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Select-Object Name,UtilizationPercentage | ConvertTo-Json -Compress'],{windowsHide:true,timeout:3500,maxBuffer:262144});
    return parseWindowsGpu(stdout);
  }catch{return [];}
}
export async function nativeGpuMetrics(platform=process.platform,pdh=null){
  try{
    if(platform==='darwin'){
      const {stdout}=await run('/usr/sbin/ioreg',['-r','-d','1','-c','IOAccelerator','-w0'],{timeout:1800,maxBuffer:512*1024});
      return parseDarwinGpu(stdout,process.arch==='arm64');
    }
    if(platform==='win32'){
      if(pdh){
        const rows=parseWindowsGpuTypeperf(pdh.stdout);
        if(rows.length)return rows;
        if(pdh.timedOut||pdh.elapsedMs>3000)return [];
      }
      if(!pendingWindowsGpu)pendingWindowsGpu=windowsGpuMetrics().finally(()=>{pendingWindowsGpu=null;});
      return pendingWindowsGpu;
    }
  }catch{ /* Absent or unsupported driver. */ }
  return [];
}

const readSysfs=p=>readFile(p,'utf8').then(v=>v.trim()).catch(()=>null);
const listSysfs=p=>readdir(p).catch(()=>[]);
export async function intelGpuMetrics({list=listSysfs,read=readSysfs,driver=p=>readlink(p).catch(()=>null)}={}){
  const cards=(await list('/sys/class/drm')).filter(n=>/^card\d{1,3}$/.test(n)).slice(0,8);
  return (await Promise.all(cards.map(async id=>{
    const root='/sys/class/drm/'+id;
    const link=await driver(root+'/device/driver');
    let frequency;
    if(link?.endsWith('/i915')){
      const gts=(await list(root+'/gt')).filter(n=>/^gt\d{1,3}$/.test(n));
      if(gts.length>1)return null;
      frequency=gts.length===1?await read(root+'/gt/'+gts[0]+'/rps_act_freq_mhz'):null;
      if(frequency===null)frequency=await read(root+'/gt_act_freq_mhz');
    }else if(link?.endsWith('/xe')){
      const tiles=(await list(root+'/device')).filter(n=>/^tile\d{1,3}$/.test(n));
      if(tiles.length!==1)return null;
      const tile=root+'/device/'+tiles[0];
      const gts=(await list(tile)).filter(n=>/^gt\d{1,3}$/.test(n));
      if(gts.length!==1)return null;
      frequency=await read(tile+'/'+gts[0]+'/freq0/act_freq');
    }else return null;
    const frequencyMHz=typeof frequency==='string'&&/^\d{1,5}$/.test(frequency)?bounded(Number(frequency),10000):null;
    if(frequencyMHz===null)return null;
    const [vendor,device]=await Promise.all([read(root+'/device/vendor'),read(root+'/device/device')]);
    const vendorId=typeof vendor==='string'&&/^0x[0-9a-f]{4}$/.test(vendor)?vendor.slice(2):null;
    const deviceId=typeof device==='string'&&/^0x[0-9a-f]{4}$/.test(device)?device.slice(2):null;
    const identity=gpuIdentity({source:'linux-pci',vendorId,deviceId});
    return {...base(id,'Intel graphics '+id,'intel-sysfs'),frequencyMHz,...(identity.kind!=='unknown'?{vendorId,deviceId,...identity}:{})};
  }))).filter(Boolean);
}
