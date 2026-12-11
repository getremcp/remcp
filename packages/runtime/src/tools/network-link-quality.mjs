// Fixed interface counters only, not end-to-end packet loss.
// The driver/interface generation stays local and is never exported.
import {readFile} from 'node:fs/promises';
const count=v=>{if(typeof v==='string'&&/^\d{1,16}$/.test(v))v=Number(v);return Number.isSafeInteger(v)&&v>=0?v:null;};
const keys=['rxPackets','txPackets','rxErrors','txErrors','rxDrops','txDrops','outputDrops','collisions'];
const safeName=v=>typeof v==='string'&&/^[\p{L}\p{N} _().:#-]{1,64}$/u.test(v);
const row=(name,source,values)=>({name,source,counters:Object.fromEntries(keys.map(k=>[k,count(values[k])]))});
export function parseLinuxLinkQuality(input){
 return String(input??'').slice(0,65536).split('\n').slice(2,130).flatMap(l=>{
  const m=l.match(/^\s*([^:\s]+):\s*(.+)$/);if(!m||!safeName(m[1]))return [];
  const c=m[2].trim().split(/\s+/);if(c.length<16)return [];
  return [row(m[1],'linux-netdev',{rxPackets:c[1],txPackets:c[9],rxErrors:c[2],txErrors:c[10],rxDrops:c[3],txDrops:c[11],collisions:c[13]})];
 });
}
export function parseDarwinLinkQuality(input){
 const lines=String(input??'').slice(0,131072).split(/\r?\n/),header=lines[0]?.trim().split(/\s+/)??[];
 if(!header.includes('Ipkts')||!header.includes('Opkts'))return [];
 return lines.slice(1,160).flatMap(l=>{
  const c=l.trim().split(/\s+/);if(!safeName(c[0])||!/^<Link#\d+>$/.test(c[2]))return [];
  const get=k=>c[header.indexOf(k)];
  return [row(c[0],'darwin-netstat',{rxPackets:get('Ipkts'),txPackets:get('Opkts'),rxErrors:get('Ierrs'),txErrors:get('Oerrs'),outputDrops:get('Drop'),collisions:get('Coll')})];
 });
}
export function parseWindowsLinkQuality(raw){
 const rows=Array.isArray(raw)?raw:raw?[raw]:[];
 const total=(r,ks)=>{const a=ks.map(k=>count(r[k]));return a.every(v=>v!==null)?count(a.reduce((s,v)=>s+v,0)):null;};
 return rows.slice(0,128).flatMap(r=>safeName(r?.Name)?[row(r.Name,'windows-adapter-statistics',{rxPackets:total(r,['ReceivedUnicastPackets','ReceivedMulticastPackets','ReceivedBroadcastPackets']),txPackets:total(r,['SentUnicastPackets','SentMulticastPackets','SentBroadcastPackets']),rxErrors:r.ReceivedPacketErrors,txErrors:r.OutboundPacketErrors,rxDrops:r.ReceivedDiscardedPackets,txDrops:r.OutboundDiscardedPackets})]:[]);
}
// .NET uses the system network-interface API, without a WMI provider.
const interfaceGeneration=v=>typeof v==='string'&&/^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i.test(v)?v.toLowerCase():null;
export function parseWindowsDotnetQuality(raw,adapters){
 const rows=(Array.isArray(raw)?raw:raw?[raw]:[]).slice(0,128);
 const sum=(a,b)=>count(a)!==null&&count(b)!==null?count(count(a)+count(b)):null;
 return adapters.flatMap(a=>{
  const matches=rows.filter(r=>r?.Name===a.name&&r.Description===a.model);
  if(matches.length!==1||!safeName(a.name))return [];
  const r=matches[0];
  return [{...row(a.name,'windows-dotnet-ipstats',{rxPackets:sum(r.RxUnicast,r.RxNonUnicast),txPackets:sum(r.TxUnicast,r.TxNonUnicast),rxErrors:r.RxErrors,txErrors:r.TxErrors,rxDrops:r.RxDrops,txDrops:r.TxDrops}),generation:interfaceGeneration(r.Id)}];
 });
}
export function selectWindowsLinkQuality(adapters,primary,fallback){
 const reported=parseWindowsLinkQuality(primary);
 const candidates=(Array.isArray(fallback)?fallback:fallback?[fallback]:[]).slice(0,128);
 const total=(a,b)=>{a=count(a);b=count(b);return a===null||b===null?null:count(a+b);};
 const usable=r=>r&&Object.values(r.counters).some(v=>v!==null);
 const complete=r=>r&&r.counters.rxPackets!==null&&r.counters.txPackets!==null;
 const rows=adapters.slice(0,24);
 return rows.flatMap(a=>{
  if(!safeName(a?.name)||rows.filter(r=>r?.name===a.name).length!==1)return [];
  const matches=reported.filter(r=>r.name===a.name),p=matches.length===1&&usable(matches[0])?matches[0]:null;
  if(complete(p))return [p];
  const alternatives=candidates.filter(r=>r?.Name===a.name);
  let f=null;
  if(alternatives.length===1&&typeof a.model==='string'&&a.model&&alternatives[0].Description===a.model){
   const r=alternatives[0];
   f=row(a.name,'windows-ipinterface-statistics',{rxPackets:total(r.UnicastPacketsReceived,r.NonUnicastPacketsReceived),txPackets:total(r.UnicastPacketsSent,r.NonUnicastPacketsSent),rxErrors:r.IncomingPacketsWithErrors,txErrors:r.OutgoingPacketsWithErrors,rxDrops:r.IncomingPacketsDiscarded,txDrops:r.OutgoingPacketsDiscarded});
   if(!usable(f))f=null;else f.generation=interfaceGeneration(r.Id);
  }
  const selected=f&&(!p||complete(f))?f:p;
  return selected?[selected]:[];
 });
}
export function linkQualityRates(current,previous,seconds){
 if(!previous||current.source!==previous.source||current.name!==previous.name||!Number.isFinite(seconds)||seconds<1||seconds>300)return null;
 return Object.fromEntries(keys.map(k=>{const a=count(current.counters[k]),b=count(previous.counters[k]);return [k,a!==null&&b!==null&&a>=b?(a-b)/seconds:null];}));
}
const previous=new Map();
export async function attachLinkQuality(rows,raw){
 const at=performance.now(),seen=new Set(),counts=new Map();
 for(const r of raw)counts.set(r.name,(counts.get(r.name)??0)+1);
 for(const r of rows){
  const c=raw.find(x=>x.name===r.name&&counts.get(x.name)===1);
  if(!c)continue;
  const generation=process.platform==='linux'?await readFile('/sys/class/net/'+r.name+'/ifindex','utf8').then(s=>/^\d+\s*$/.test(s)?s.trim():null).catch(()=>null):['windows-dotnet-ipstats','windows-ipinterface-statistics'].includes(c.source)?c.generation:r.name;
  if(generation===null){r.quality={source:c.source,counters:c.counters,rates:null};continue;}
  seen.add(r.name);
  const old=previous.get(r.name),elapsed=old?(at-old.at)/1000:0;
  const stable=old?.generation===generation;
  r.quality={source:c.source,counters:c.counters,rates:stable?linkQualityRates(c,old.row,elapsed):null};
  if(!stable||elapsed>=1)previous.set(r.name,{at,generation,row:c});
 }
 for(const name of previous.keys())if(!seen.has(name))previous.delete(name);
 return rows;
}
