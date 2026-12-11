// Optional readings must never make the baseline GPU provider fail.
// PCIe generations/widths, fan duty and memory controller utilization are
// reported values; do not infer physical VRAM or total system power from them.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
const run=promisify(execFile);
const n=(v,min,max)=>typeof v==='string'&&/^\d{1,12}(?:\.\d{1,6})?$/.test(v)&&Number(v)>=min&&Number(v)<=max?Number(v):null;
export function parseNvidiaExtra(raw){
 return String(raw??'').slice(0,16384).split(/\r?\n/).slice(0,16).flatMap(l=>{
  const f=l.split(',').map(s=>s.trim());if(f.length!==11||!/^\d{1,2}$/.test(f[0]))return [];
  const details={source:'nvidia-smi',fanPercent:n(f[1],0,100),pstate:/^P(?:[0-9]|1[0-5])$/.test(f[2])?f[2]:null,memoryLoadPercent:n(f[3],0,100),powerLimitWatts:n(f[4],1,2000),maxGraphicsMHz:n(f[5],1,10000),maxMemoryMHz:n(f[6],1,20000),pcieGeneration:n(f[7],1,7),pcieWidth:n(f[8],1,64),pcieMaxGeneration:n(f[9],1,7),pcieMaxWidth:n(f[10],1,64)};
  return [{id:'nvidia'+f[0],details}];
 });
}
export function mergeNvidiaExtra(base,extra){
 return base.map(r=>{
  const matches=extra.filter(x=>x.id===r.id);
  return matches.length===1?{...r,extraGpuDetails:matches[0].details}:r;
 });
}
export async function nvidiaExtraMetrics(base){
 if(!base.length)return base;
 try{
  const {stdout}=await run('nvidia-smi',['--query-gpu=index,fan.speed,pstate,utilization.memory,power.limit,clocks.max.gr,clocks.max.mem,pcie.link.gen.current,pcie.link.width.current,pcie.link.gen.max,pcie.link.width.max','--format=csv,noheader,nounits'],{timeout:1800,maxBuffer:16384,windowsHide:true});
  return mergeNvidiaExtra(base,parseNvidiaExtra(stdout));
 }catch{return base;}
}
export function parseAmdExtra({fan,cap}){
 const fanRpm=n(fan,0,100000),raw=n(cap,1,2e9);
 const powerLimitWatts=raw===null?null:raw/1e6;
 return fanRpm!==null||powerLimitWatts!==null?{source:'amdgpu-sysfs',fanRpm,powerLimitWatts}:null;
}
export async function amdExtraMetrics(chip){
 if(typeof chip!=='string'||!/^\/sys\/class\/drm\/card\d{1,3}\/device\/hwmon\/hwmon\d{1,3}$/.test(chip))return null;
 const read=p=>readFile(chip+'/'+p,'utf8').then(s=>s.trim()).catch(()=>null);
 if(await read('name')!=='amdgpu')return null;
 const [fan,cap]=await Promise.all([read('fan1_input'),read('power1_cap')]);
 return parseAmdExtra({fan,cap});
}
