// One bounded read-only native process for disk and GPU counters.
// Raw process-instance names never leave the runtime.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
const counters=[
  '\\PhysicalDisk(*)\\Disk Read Bytes/sec',
  '\\PhysicalDisk(*)\\Disk Write Bytes/sec',
  '\\PhysicalDisk(*)\\Disk Reads/sec',
  '\\PhysicalDisk(*)\\Disk Writes/sec',
  '\\PhysicalDisk(*)\\% Idle Time',
  '\\GPU Engine(*)\\Utilization Percentage',
  '\\GPU Adapter Memory(*)\\Dedicated Usage',
  '\\GPU Adapter Memory(*)\\Shared Usage',
];
export function parsePdhCsv(input){
  if(typeof input!=='string'||input.length>512*1024)return null;
  const lines=input.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).slice(0,20);
  const csv=line=>typeof line==='string'&&/^"[^"]*"(?:,"[^"]*")*$/.test(line)?line.slice(1,-1).split('","'):null;
  const index=lines.findIndex(line=>line.startsWith('"(PDH-CSV 4.0)"'));
  if(index<0)return null;
  const headers=csv(lines[index]),values=csv(lines[index+1]);
  if(!headers||!values||headers.length!==values.length||headers.length<2||headers.length>2049)return null;
  return {headers,values};
}
export function createWindowsPdhSampler({run=exec}={}){
  let pending=null;
  return function sample(){
    if(!pending){
      const start=performance.now();
      pending=(async()=>{
        try{
          const {stdout}=await run('typeperf.exe',[...counters,'-sc','1'],{windowsHide:true,timeout:8500,maxBuffer:512*1024});
          return {stdout:parsePdhCsv(stdout)?stdout:null,timedOut:false,elapsedMs:performance.now()-start};
        }catch(e){return {stdout:null,timedOut:e?.killed===true,elapsedMs:performance.now()-start};}
      })().finally(()=>{pending=null;});
    }
    return pending;
  };
}
export const collectWindowsPdhSnapshot=createWindowsPdhSampler();
