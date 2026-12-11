// Fixed IORegistry text shape, only immediate whole-media child of a storage driver.
// Registry IDs remain local process state, never leave this module as telemetry.
const count=v=>Number.isSafeInteger(v)&&v>=0;
const rate=v=>Number.isFinite(v)&&v>=0&&v<=1e12?Math.round(v):null;
export function parseDarwinDiskCounters(input){
 const rows=new Map(),duplicates=new Set();
 let driver=null,media=null;
 function flushMedia(){
  if(driver&&media?.whole===true&&/^disk\d{1,3}$/.test(media.name??'')){
   driver.media.push(media.name);
  }
  media=null;
 }
 function flush(){
  flushMedia();
  if(!driver)return;
  const {name,read,write,readOps,writeOps,media:children}=driver;
  if(count(read)&&count(write)){
   if(rows.has(name))duplicates.add(name);
   rows.set(name,{name,read,write,...(count(readOps)?{readOps}:{}),...(count(writeOps)?{writeOps}:{}),...(children.length===1?{disk:children[0]}:{})});
  }
  driver=null;
 }
 for(const line of String(input??'').slice(0,512*1024).split(/\r?\n/).slice(0,20000)){
  const header=line.match(/^(\s*)\+-o IOBlockStorageDriver\s+<class IOBlockStorageDriver, id (0x[0-9a-f]{1,16}),/i);
  if(header&&header[1].length===0){flush();driver={name:header[2],media:[]};continue;}
  if(!driver)continue;
  if(line.includes('+-o')){
   flushMedia();
   if(/^  \+-o .+<class IOMedia, id 0x[0-9a-f]+,/i.test(line))media={};
   continue;
  }
  if(media){
   const bsd=line.match(/^\s*(?:\|\s*)?"BSD Name" = "(disk\d{1,3})"\s*$/);
   const whole=line.match(/^\s*(?:\|\s*)?"Whole" = (Yes|No)\s*$/);
   if(bsd)media.name=bsd[1];if(whole)media.whole=whole[1]==='Yes';
   continue;
  }
  if(!/^\s*\|\s+"Statistics" = \{/.test(line))continue;
  for(const [key,field] of [['Bytes (Read)','read'],['Bytes (Write)','write'],['Operations (Read)','readOps'],['Operations (Write)','writeOps']]){
   const token='"'+key+'"=';
   const i=line.indexOf(token);if(i<0)continue;
   const m=line.slice(i+token.length).match(/^(\d{1,16})(?:,|})/);
   if(m&&line.indexOf(token,i+1)<0&&count(Number(m[1])))driver[field]=Number(m[1]);
  }
 }
 flush();
 return [...rows.values()].filter(r=>!duplicates.has(r.name)).slice(0,64);
}
export function darwinDeviceRates(current,previous,seconds){
 if(!Number.isFinite(seconds)||seconds<.25||seconds>300)return [];
 const unique=(rows,id)=>rows.filter(r=>r.disk===id).length===1;
 const old=new Map(previous.map(r=>[r.name,r]));
 return current.flatMap(r=>{
  if(!/^disk\d{1,3}$/.test(r.disk??'')||!unique(current,r.disk)||!unique(previous,r.disk))return [];
  const p=old.get(r.name);if(!p||p.disk!==r.disk||!['read','write'].every(k=>count(p[k])&&count(r[k])&&r[k]>=p[k]))return [];
  const delta=k=>count(r[k])&&count(p[k])&&r[k]>=p[k]?rate((r[k]-p[k])/seconds):null;
  return [{id:r.disk,source:'darwin-ioreg',readBytesPerSecond:delta('read'),writeBytesPerSecond:delta('write'),readIops:delta('readOps'),writeIops:delta('writeOps'),busyRatio:null}];
 }).slice(0,32);
}
