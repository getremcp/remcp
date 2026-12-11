import {readFile} from 'node:fs/promises';
const diskId=/^(?:sd[a-z]{1,3}|hd[a-z]{1,3}|vd[a-z]{1,3}|xvd[a-z]{1,3}|nvme\d{1,3}n\d{1,3}|mmcblk\d{1,3})$/;
const read=p=>readFile(p,'utf8').then(s=>s.trim()).catch(()=>null);
const int=(v,max=Number.MAX_SAFE_INTEGER)=>{
 const n=typeof v==='string'&&/^\d{1,16}$/.test(v)?Number(v):null;
 return Number.isSafeInteger(n)&&n>=0&&n<=max?n:null;
};
const kb=v=>{const n=int(v,Math.floor(Number.MAX_SAFE_INTEGER/1024));return n===null?null:n*1024;};
const allowed=(v,values)=>values.includes(v)?v:null;
export function parseDiskQueueDetails(r){
 const active=typeof r.scheduler==='string'?[...r.scheduler.matchAll(/\[([a-z0-9_-]{1,32})\]/g)]:[];
 const out={source:'linux-block-queue',scheduler:active.length===1?active[0][1]:null,requestLimit:int(r.nr_requests,1e7),queueDepth:int(r.queue_depth,1e7),
 readAheadBytes:kb(r.read_ahead_kb),maxHardwareIoBytes:kb(r.max_hw_sectors_kb),maxIoBytes:kb(r.max_sectors_kb),discardMaxBytes:int(r.discard_max_bytes),discardGranularityBytes:int(r.discard_granularity),
 minimumIoBytes:int(r.minimum_io_size),optimalIoBytes:int(r.optimal_io_size),writeCache:allowed(r.write_cache,['write back','write through']),state:allowed(r.state,['running','live','offline','blocked','quiesce','suspended','dead','deleting','resetting','connecting','new']),zoned:allowed(r.zoned,['none','host-managed','host-aware'])};
 return Object.entries(out).some(([k,v])=>k!=='source'&&v!==null)?out:null;
}
export async function linuxDiskQueueDetails(id){
 if(!diskId.test(id))return null;
 const fields=['scheduler','nr_requests','read_ahead_kb','max_hw_sectors_kb','max_sectors_kb','discard_max_bytes','discard_granularity','minimum_io_size','optimal_io_size','write_cache','zoned'];
 const base='/sys/block/'+id;
 const entries=await Promise.all([...fields.map(async k=>[k,await read(base+'/queue/'+k)]),...['queue_depth','state'].map(async k=>[k,await read(base+'/device/'+k)])]);
 return parseDiskQueueDetails(Object.fromEntries(entries));
}
