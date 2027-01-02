import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
const bounded=(v,max=1e15,min=0)=>{
 const n=typeof v==='string'&&/^\d{1,16}(?:\.\d{1,6})?$/.test(v)?Number(v):v;
 return typeof n==='number'&&Number.isFinite(n)&&n>=min&&n<=max?n:null;
};
const integer=(v,max,min=1)=>{const n=bounded(v,max,min);return Number.isSafeInteger(n)?n:null;};
const label=v=>typeof v==='string'?v.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,120)||null:null;
const features=['aes','avx','avx2','avx512f','bmi1','bmi2','fma','mmx','neon','sha_ni','sse','sse2','sse3','ssse3','sse4_1','sse4_2','svm','vmx'];
const cacheNames=['L1d','L1i','L2','L3','L4'];
export function parseLinuxCpuPassport(raw,cacheRaw){
 const fields=new Map();
 for(const row of (Array.isArray(raw?.lscpu)?raw.lscpu:[]).slice(0,256)){
  const key=typeof row?.field==='string'?row.field.replace(/:$/,'').trim():null;
  if(key&&!fields.has(key))fields.set(key,row.data);
 }
 const get=k=>fields.get(k);
 const logicalCpus=integer(get('CPU(s)'),65536),coresPerSocket=integer(get('Core(s) per socket'),65536),sockets=integer(get('Socket(s)'),1024),threadsPerCore=integer(get('Thread(s) per core'),1024);
 const caches=(Array.isArray(cacheRaw?.caches)?cacheRaw.caches:[]).slice(0,16).flatMap(r=>{
  if(!cacheNames.includes(r?.name))return [];
  const totalBytes=integer(r['all-size'],1e12),instanceBytes=integer(r['one-size'],1e12);
  if(totalBytes===null&&instanceBytes===null)return [];
  return [{name:r.name,totalBytes,instanceBytes,reportedBytes:null,ways:integer(r.ways,1024),lineBytes:integer(r['coherency-size'],65536)}];
 });
 const flags=new Set(String(get('Flags')??get('Features')??'').toLowerCase().split(/\s+/).slice(0,512));
 if(flags.has('pni'))flags.add('sse3');
 if(flags.has('asimd'))flags.add('neon');
 if(!logicalCpus&&!get('Model name'))return null;
 return {source:'linux-lscpu',model:label(get('Model name')),vendor:label(get('Vendor ID')),architecture:label(get('Architecture')),logicalCpus,coresPerSocket,sockets,threadsPerCore,physicalCores:null,numaNodes:integer(get('NUMA node(s)'),1024),family:label(get('CPU family')),modelNumber:label(get('Model')),stepping:label(get('Stepping')),minMHz:bounded(get('CPU min MHz'),100000,1),maxMHz:bounded(get('CPU max MHz'),100000,1),virtualization:label(get('Virtualization')),features:features.filter(f=>flags.has(f)),caches};
}
const clusterKeys=Array.from({length:4},(_,i)=>['name','physicalcpu','logicalcpu','l1dcachesize','l1icachesize','l2cachesize'].map(k=>'hw.perflevel'+i+'.'+k)).flat();
const macKeys=[...clusterKeys,'hw.physicalcpu','hw.logicalcpu','hw.l1dcachesize','hw.l1icachesize','hw.l2cachesize','hw.l3cachesize','hw.cachelinesize','hw.cpufrequency_min','hw.cpufrequency_max','machdep.cpu.brand_string','machdep.cpu.vendor','hw.optional.arm.FEAT_AES','hw.optional.arm.FEAT_SHA256','hw.optional.neon','hw.optional.avx1_0','hw.optional.avx2_0'];
export function parseDarwinCpuPassport(input){
 const values=new Map();
 for(const line of String(input??'').slice(0,16384).split('\n')){
  const m=line.match(/^([\w.]+):\s*(.+)$/);
  if(m&&macKeys.includes(m[1]))values.set(m[1],m[2]);
 }
 const get=k=>values.get(k),logicalCpus=integer(get('hw.logicalcpu'),65536),physicalCores=integer(get('hw.physicalcpu'),65536);
 if(!logicalCpus&&!physicalCores)return null;
 const caches=[['L1d','hw.l1dcachesize'],['L1i','hw.l1icachesize'],['L2','hw.l2cachesize'],['L3','hw.l3cachesize']].flatMap(([name,k])=>{
  const reportedBytes=integer(get(k),1e12);return reportedBytes===null?[]:[{name,reportedBytes,totalBytes:null,instanceBytes:null,ways:null,lineBytes:integer(get('hw.cachelinesize'),65536)}];
 });
 const flags=[['aes','hw.optional.arm.FEAT_AES'],['neon','hw.optional.neon'],['avx','hw.optional.avx1_0'],['avx2','hw.optional.avx2_0']].filter(([,k])=>get(k)==='1').map(([f])=>f);
 const mhz=k=>{const v=bounded(get(k),1e11,1);return v===null?null:v/1e6;};
 const clusters=Array.from({length:4},(_,i)=>{
 const prefix='hw.perflevel'+i+'.',name=get(prefix+'name'),cores=integer(get(prefix+'physicalcpu'),65536);
 return ['Performance','Efficiency'].includes(name)&&cores!==null?{name,cores,logicalCpus:integer(get(prefix+'logicalcpu'),65536),l1dBytes:integer(get(prefix+'l1dcachesize'),1e12),l1iBytes:integer(get(prefix+'l1icachesize'),1e12),l2Bytes:integer(get(prefix+'l2cachesize'),1e12)}:null;
 }).filter(Boolean);
 return {source:'darwin-sysctl',clusters,model:label(get('machdep.cpu.brand_string')),vendor:label(get('machdep.cpu.vendor')),architecture:process.arch,logicalCpus,physicalCores,sockets:null,coresPerSocket:null,threadsPerCore:null,numaNodes:null,family:null,modelNumber:null,stepping:null,minMHz:mhz('hw.cpufrequency_min'),maxMHz:mhz('hw.cpufrequency_max'),virtualization:null,features:flags,caches};
}
export function parseWindowsCpuPassport(raw){
 const rows=(Array.isArray(raw)?raw:raw?[raw]:[]).slice(0,64).filter(r=>r&&typeof r==='object'&&label(r.Name));
 if(!rows.length)return null;
 const sum=k=>{const values=rows.map(r=>integer(r[k],65536));return values.every(v=>v!==null)?integer(values.reduce((a,b)=>a+b,0),65536):null;};
 const same=k=>rows.every(r=>r[k]===rows[0][k])?rows[0][k]:null;
 const logicalCpus=sum('NumberOfLogicalProcessors'),physicalCores=sum('NumberOfCores');
 const caches=rows.length===1?[['L2','L2CacheSize'],['L3','L3CacheSize']].flatMap(([name,k])=>{
  const kb=integer(rows[0][k],1e9);return kb===null?[]:[{name,reportedBytes:kb*1024,totalBytes:null,instanceBytes:null,ways:null,lineBytes:null}];
 }):[];
 const architecture=({0:'x86',5:'arm',6:'ia64',9:'x86_64',12:'arm64'})[same('Architecture')]??null;
 return {source:'windows-cim',model:label(same('Name')),vendor:label(same('Manufacturer')),architecture,logicalCpus,physicalCores,sockets:rows.length,coresPerSocket:integer(same('NumberOfCores'),65536),threadsPerCore:null,numaNodes:null,family:null,modelNumber:null,stepping:null,minMHz:null,maxMHz:bounded(same('MaxClockSpeed'),100000,1),virtualization:null,features:[],caches};
}
// Reuse a directly reported Windows package/core count only when this
// observation's logical CPU count agrees; never infer physical cores from SMT.
export function measuredWindowsPhysicalCores(details,logicalCpus){
 return details?.source==='windows-cim'&&Number.isSafeInteger(logicalCpus)&&logicalCpus>=1&&logicalCpus<=4096&&details.logicalCpus===logicalCpus&&
  Number.isSafeInteger(details.physicalCores)&&details.physicalCores>=1&&details.physicalCores<=logicalCpus?details.physicalCores:null;
}
let cached=null,pending=null;
export async function cpuPassport(){
 if(cached&&Date.now()-cached.at<300000)return cached.value;
 if(!pending)pending=(async()=>{
  let value=null;
  try{
   if(process.platform==='linux'){
    const opts={timeout:2000,maxBuffer:65536,env:{...process.env,LC_ALL:'C'}};
    const [main,cache]=await Promise.all([run('lscpu',['-J'],opts),run('lscpu',['-J','-B','-C=NAME,ONE-SIZE,ALL-SIZE,WAYS,COHERENCY-SIZE,LEVEL,TYPE'],opts).catch(()=>({stdout:'{}'}))]);
    value=parseLinuxCpuPassport(JSON.parse(main.stdout),JSON.parse(cache.stdout));
   }else if(process.platform==='darwin'){
    let stdout;
    try{({stdout}=await run('/usr/sbin/sysctl',macKeys,{timeout:2000,maxBuffer:32768}));}catch(e){stdout=e.stdout;}
    value=parseDarwinCpuPassport(stdout);
   }
  }catch{}
  cached={at:Date.now(),value};return value;
 })().finally(()=>{pending=null;});
 return pending;
}
