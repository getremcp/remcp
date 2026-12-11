// Fixed per-adapter hwmon channels, never merge readings from another GPU.
import {readFile,readdir} from 'node:fs/promises';
const read=p=>readFile(p,'utf8').then(s=>s.trim()).catch(()=>null);
const degrees=v=>typeof v==='string'&&/^-?\d{1,6}$/.test(v)&&Number(v)>=-40000&&Number(v)<=150000?Number(v)/1000:null;
const labels={edge:'edge',junction:'junction',mem:'memory'};
export function parseGpuThermals(rows){
 const out={},seen=new Set(),duplicates=new Set();
 for(const r of rows.slice(0,16)){
  if(typeof r?.label!=='string'||!Object.hasOwn(labels,r.label))continue;
  const name=labels[r.label];
  if(seen.has(name))duplicates.add(name);
  seen.add(name);
  const celsius=degrees(r.input);
  if(celsius!==null)out[name]={celsius,criticalCelsius:degrees(r.crit)};
 }
 for(const name of duplicates)delete out[name];
 return Object.keys(out).length?out:null;
}
export async function amdGpuThermals(chip){
 if(typeof chip!=='string'||!/^\/sys\/class\/drm\/card\d{1,3}\/device\/hwmon\/hwmon\d{1,3}$/.test(chip))return null;
 if(await read(chip+'/name')!=='amdgpu')return null;
 const names=(await readdir(chip).catch(()=>[])).filter(n=>/^temp\d{1,2}_label$/.test(n)).slice(0,16);
 return parseGpuThermals(await Promise.all(names.map(async n=>{
  const stem=chip+'/'+n.slice(0,-6);
  const [label,input,crit]=await Promise.all(['label','input','crit'].map(k=>read(stem+'_'+k)));
  return {label,input,crit};
 })));
}
