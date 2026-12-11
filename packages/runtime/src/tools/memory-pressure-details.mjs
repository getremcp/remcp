// Fixed, read-only kernel counters. Page counts are not converted to bytes
// using an assumed page size. PSI is a time fraction, not memory utilization.
import {readFile} from 'node:fs/promises';
const read=p=>readFile(p,'utf8').catch(()=>null);
const fields={Active:'activeBytes',Inactive:'inactiveBytes',AnonPages:'anonymousBytes',Mapped:'mappedBytes',Shmem:'sharedBytes',Slab:'slabBytes',SReclaimable:'reclaimableSlabBytes',SUnreclaim:'unreclaimableSlabBytes',Dirty:'dirtyBytes',Writeback:'writebackBytes',PageTables:'pageTableBytes',KernelStack:'kernelStackBytes',Mlocked:'lockedBytes',Committed_AS:'committedBytes',CommitLimit:'commitLimitBytes'};
const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
function uniqueFields(input,pattern){
 const map=new Map(),bad=new Set();
 for(const line of String(input??'').slice(0,65536).split('\n').slice(0,4096)){
  const m=line.match(pattern);if(!m)continue;
  if(map.has(m[1]))bad.add(m[1]);
  map.set(m[1],count(Number(m[2])));
 }
 for(const k of bad)map.delete(k);
 return map;
}
export function parseMemoryBreakdown(input){
 const map=uniqueFields(input,/^(\w+):\s+(\d{1,13}) kB$/);
 const total=map.get('MemTotal')*1024;if(!Number.isSafeInteger(total)||total<=0)return null;
 return Object.fromEntries(Object.entries(fields).map(([k,key])=>{
  const value=count(map.get(k)*1024);
  return [key,value!==null&&(['Committed_AS','CommitLimit'].includes(k)||value<=total)?value:null];
 }));
}
export function parseMemoryPressure(input){
 const result={some:null,full:null},seen=new Set();
 for(const line of String(input??'').slice(0,4096).split('\n')){
  const m=line.match(/^(some|full) avg10=(\d{1,3}(?:\.\d{1,6})?) avg60=(\d{1,3}(?:\.\d{1,6})?) avg300=(\d{1,3}(?:\.\d{1,6})?) total=\d{1,20}$/);
  if(!m)continue;
  if(seen.has(m[1])){result[m[1]]=null;continue;}
  seen.add(m[1]);const [avg10,avg60,avg300]=m.slice(2).map(Number);
  if([avg10,avg60,avg300].every(v=>v>=0&&v<=100))result[m[1]]={avg10,avg60,avg300};
 }
 return result.some||result.full?result:null;
}
export function parseVmCounters(input){
 const map=uniqueFields(input,/^(\w+) (\d{1,16})$/);
 return Object.fromEntries(['pgfault','pgmajfault','pswpin','pswpout'].map(k=>[k,map.get(k)??null]));
}
export function vmCounterRates(now,old,seconds){
 if(!old||!Number.isFinite(seconds)||seconds<.25||seconds>300)return null;
 const rate=k=>count(now[k])!==null&&count(old[k])!==null&&now[k]>=old[k]?(now[k]-old[k])/seconds:null;
 return {faultsPerSecond:rate('pgfault'),majorFaultsPerSecond:rate('pgmajfault'),swapInPagesPerSecond:rate('pswpin'),swapOutPagesPerSecond:rate('pswpout')};
}
let previous=null,pending=null;
export async function linuxMemoryPressureDetails(){
 if(process.platform!=='linux')return null;
 if(!pending)pending=(async()=>{
  const [mem,pressure,vm]=await Promise.all([read('/proc/meminfo'),read('/proc/pressure/memory'),read('/proc/vmstat')]);
  const breakdown=parseMemoryBreakdown(mem),psi=parseMemoryPressure(pressure),at=performance.now(),current=parseVmCounters(vm);
  const old=previous;
  // Retain a baseline across rapid concurrent requests; no manufactured rate.
  if(!old||at-old.at>=250)previous={at,current};
  const rates=vmCounterRates(current,old?.current,(at-(old?.at??at))/1000);
  return breakdown||psi?{source:'linux-proc-memory',breakdown,psi,rates}:null;
 })().finally(()=>{pending=null;});
 return pending;
}
