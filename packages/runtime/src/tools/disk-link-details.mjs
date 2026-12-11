// Fixed sysfs paths for whole disks. Never return physical paths, serial or bus addresses.
import {readFile,readlink,realpath} from 'node:fs/promises';
import {dirname} from 'node:path';
const read=p=>readFile(p,'utf8').then(s=>s.trim()).catch(()=>null);
const diskId=/^(?:sd[a-z]{1,3}|hd[a-z]{1,3}|vd[a-z]{1,3}|xvd[a-z]{1,3}|nvme\d{1,3}n\d{1,3}|mmcblk\d{1,3})$/;
const decimal=(v,max)=>typeof v==='string'&&/^\d{1,6}(?:\.\d{1,3})?$/.test(v)&&Number(v)>0&&Number(v)<=max?Number(v):null;
const width=v=>typeof v==='string'&&/^\d{1,2}$/.test(v)&&Number(v)>0&&Number(v)<=64?Number(v):null;
const gt=v=>typeof v==='string'?decimal(v.match(/^(\d{1,3}(?:\.\d{1,3})?) GT\/s PCIe$/)?.[1],128):null;
export function parseDiskLinkDetails(transport,rows){
 const base={usbSpeedMbps:null,usbVersion:null,protocol:null,currentLinkGTs:null,currentLinkWidth:null,maxLinkGTs:null,maxLinkWidth:null};
 if(transport==='usb'){
  const device=rows.find(r=>r.usbDevice===true);
  if(!device)return null;
  const protocol=rows.slice(0,rows.indexOf(device)+1).find(r=>['uas','usb-storage'].includes(r.driver))?.driver;
  return {...base,source:'linux-usb-sysfs',usbSpeedMbps:decimal(device.speed,1000000),usbVersion:typeof device.version==='string'&&/^\d{1,2}\.\d{1,2}$/.test(device.version)?device.version:null,protocol:protocol==='uas'?'UAS':protocol==='usb-storage'?'USB mass storage':null};
 }
 if(transport==='nvme'){
  const endpoint=rows.find(r=>r.driver==='nvme');
  if(!endpoint)return null;
  return {...base,source:'linux-nvme-pci',protocol:'NVMe',currentLinkGTs:gt(endpoint.current),currentLinkWidth:width(endpoint.width),maxLinkGTs:gt(endpoint.max),maxLinkWidth:width(endpoint.maxWidth)};
 }
 return null;
}
export async function linuxDiskLinkDetails(id,transport){
 if(!diskId.test(id)||!['usb','nvme'].includes(transport))return null;
 let path=await realpath('/sys/block/'+id+'/device').catch(()=>null);
 const rows=[];
 for(let i=0;i<16&&path?.startsWith('/sys/devices/');i++,path=dirname(path)){
  const driver=(await readlink(path+'/driver').catch(()=>null))?.split('/').at(-1);
  if(transport==='nvme'&&driver==='nvme'){
   const [current,width,max,maxWidth]=await Promise.all(['current_link_speed','current_link_width','max_link_speed','max_link_width'].map(k=>read(path+'/'+k)));
   rows.push({driver,current,width,max,maxWidth});break;
  }
  if(transport==='usb'){
   const vendor=await read(path+'/idVendor');
   if(typeof vendor==='string'&&/^[0-9a-f]{4}$/i.test(vendor)){
    const [speed,version]=await Promise.all([read(path+'/speed'),read(path+'/version')]);
    rows.push({driver,usbDevice:true,speed,version});break;
   }
   rows.push({driver});
  }
 }
 return parseDiskLinkDetails(transport,rows);
}
