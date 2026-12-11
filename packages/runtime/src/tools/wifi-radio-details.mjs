// nl80211 station counters are association-scoped MPDU counts, not IP loss.
// Match the current peer locally, never export its address or raw command text.
const num=(v,min,max)=>typeof v==='string'&&/^\d{1,16}$/.test(v)&&Number.isSafeInteger(Number(v))&&Number(v)>=min&&Number(v)<=max?Number(v):null;
function bitrate(s){
 const m=s.match(/\b(?:(HE|EHT|VHT)-)?MCS (\d+)\b/);
 const standard=m?({HE:'802.11ax',EHT:'802.11be',VHT:'802.11ac'}[m[1]]??'802.11n'):null;
 const mcs=num(m?.[2],0,standard==='802.11n'?76:standard==='802.11ac'?9:standard==='802.11ax'?11:15);
 const nss=num(s.match(/\b(?:HE|EHT|VHT)-NSS (\d+)\b/)?.[1],1,16);
 const widthMHz=num(s.match(/\b(\d+)MHz\b/)?.[1],5,320);
 const giCode=num(s.match(/\b(?:HE|EHT)-GI (\d+)\b/)?.[1],0,2);
 return standard||widthMHz!==null?{standard,mcs,nss,widthMHz,guardIntervalNs:giCode===null?null:[800,1600,3200][giCode]}:null;
}
export function parseIwRadioDetails(link,station){
 const text=String(link??'').slice(0,16384),peer=text.match(/^Connected to ([0-9a-f]{2}(?::[0-9a-f]{2}){5}) /im)?.[1]?.toLowerCase();
 if(!peer)return null;
 const tx=bitrate(text.match(/^\s*tx bitrate:\s*([^\r\n]+)/m)?.[1]??''),rx=bitrate(text.match(/^\s*rx bitrate:\s*([^\r\n]+)/m)?.[1]??'');
 const blocks=String(station??'').slice(0,65536).split(/^Station /m).slice(1);
 const current=blocks.filter(b=>b.split(/\s+/)[0].toLowerCase()===peer);
 let counters=null;
 if(current.length===1){
  const keys={txRetries:'tx retries',txFailed:'tx failed',rxDropMisc:'rx drop misc'};
  const r=Object.fromEntries(Object.entries(keys).map(([k,label])=>{
   const hits=[...current[0].matchAll(new RegExp('^\\s*'+label+':\\s*(\\d{1,16})\\s*$','gm'))];
   return [k,hits.length===1?num(hits[0][1],0,Number.MAX_SAFE_INTEGER):null];
  }));
  if(Object.values(r).some(v=>v!==null))counters=r;
 }
 return tx||rx||counters?{source:'linux-iw-station',tx,rx,counters}:null;
}
// The generation marker and association address never leave this closure.
export function createRadioTracker(){
 const previous=new Map();
 return function observe(iface,link,station,at=performance.now()){
  const details=parseIwRadioDetails(link,station);
  if(!details){previous.delete(iface);return null;}
  const peer=String(link??'').match(/^Connected to ([0-9a-f]{2}(?::[0-9a-f]{2}){5}) /im)?.[1]?.toLowerCase();
  const blocks=String(station??'').slice(0,65536).split(/^Station /m).slice(1).filter(b=>b.split(/\s+/)[0].toLowerCase()===peer);
  const marker=blocks.length===1?blocks[0].match(/^\s*associated at \[boottime\]:\s*(\d{1,12}(?:\.\d{1,9})?)s\s*$/m)?.[1]:null;
  if(!marker||!peer||!details.counters||!Number.isFinite(at)){
   previous.delete(iface);return {...details,rates:null};
  }
  const old=previous.get(iface),seconds=old?(at-old.at)/1000:0;
  const same=old?.peer===peer&&old?.marker===marker;
  let rates=null;
  if(same&&seconds>=1&&seconds<=300)rates=Object.fromEntries(Object.entries(details.counters).map(([k,v])=>{
   const prev=old.counters[k];return [k,v!==null&&prev!==null&&v>=prev?(v-prev)/seconds:null];
  }));
  if(!same||seconds>=1)previous.set(iface,{peer,marker,at,counters:details.counters});
  for(const [k,v] of previous)if(at-v.at>300000)previous.delete(k);
  while(previous.size>24)previous.delete(previous.keys().next().value);
  return {...details,rates};
 };
}
export const observeIwRadioDetails=createRadioTracker();
