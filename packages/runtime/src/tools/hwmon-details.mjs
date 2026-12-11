// Fixed sysfs reads; no arbitrary paths or writes. Only known temperature
// drivers are interpreted as degrees (some hwmon chips expose raw voltage).
import {readFile,readdir} from 'node:fs/promises';
const root='/sys/class/hwmon';
const read=p=>readFile(p,'utf8').then(s=>s.trim()).catch(()=>null);
const list=p=>readdir(p).catch(()=>[]);
const thermal=/^(?:acpitz|k10temp|coretemp|zenpower|amdgpu|nouveau|nvme|drivetemp|mt\d{4}_phy\d{1,2}|iwlwifi|pch_[a-z0-9_]+)$/;
const chipName=/^[a-zA-Z0-9_.-]{1,32}$/;
const channel=/^(in|temp|fan|freq)(\d{1,2})$/;
const bound=(s,min,max,scale)=>typeof s==='string'&&/^-?\d{1,12}$/.test(s)&&Number(s)>=min&&Number(s)<=max?Number(s)/scale:null;
export function parseHwmonReading(chip,name,id,raw,label,high,critical){
 const m=id.match(channel);
 if(!/^hwmon\d{1,3}$/.test(chip)||!chipName.test(name)||!m)return null;
 const kind=m[1],safeLabel=typeof label==='string'&&/^[a-zA-Z0-9 _().+#-]{1,64}$/.test(label)?label:null;
 if(kind==='temp'&&!thermal.test(name))return null;
 const settings={in:['voltage',-100000,100000,1000],temp:['temperature',-40000,150000,1000],fan:['fan',0,100000,1],freq:['frequency',0,1e10,1e6]}[kind];
 const [metric,min,max,scale]=settings;
 const value=bound(raw,min,max,scale);
 if(value===null)return null;
 return {id:chip+':'+id,driver:name,channel:id,label:safeLabel,metric,value,max:bound(high,min,max,scale),critical:kind==='temp'?bound(critical,min,max,scale):null,source:'linux-hwmon'};
}
export async function linuxHwmonDetails(){
 if(process.platform!=='linux')return [];
 const chips=(await list(root)).filter(n=>/^hwmon\d{1,3}$/.test(n)).slice(0,24);
 const channels=(await Promise.all(chips.map(async chip=>{
  const base=root+'/'+chip,name=await read(base+'/name');
  if(!name||!chipName.test(name))return [];
  return (await list(base)).filter(n=>/^(?:in|temp|fan|freq)\d{1,2}_input$/.test(n)).slice(0,16).map(n=>({chip,name,base,id:n.slice(0,-6)}));
 }))).flat().slice(0,96);
 const rows=await Promise.all(channels.map(async({chip,name,base,id})=>{
  const [input,label,max,critical]=await Promise.all(['input','label','max','crit'].map(k=>read(base+'/'+id+'_'+k)));
  return parseHwmonReading(chip,name,id,input,label,max,critical);
 }));
 return rows.filter(Boolean);
}
