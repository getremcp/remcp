// Cached SMART via the existing UDisks service. No SmartUpdate, self-test,
// authorization prompt, direct device access, or export of drive object paths.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readdir} from 'node:fs/promises';
const run=promisify(execFile),service='org.freedesktop.UDisks2',iface=service+'.NVMe.Controller';
const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max?v:null;
const typed=(v,t)=>v?.type===t?v.data:null;
const kelvin=v=>integer(v,233,423)===null?null:Math.round((v-273.15)*100)/100;
export function parseUdisksNvme(props,reply,now=Date.now()){
 if(!Array.isArray(props)||props.length!==4)return null;
 const epoch=integer(typed(props[0],'t'),1,Math.floor((now+60000)/1000));
 if(epoch===null)return null;
 const warnings=typed(props[1],'as'),hours=integer(typed(props[2],'t'),1,1e9),temp=kelvin(typed(props[3],'q'));
 const allowed=['spare','temperature','degraded','readonly','volatile_mem','pmr_readonly'];
 const warn=Array.isArray(warnings)&&warnings.length<=16&&warnings.every(v=>allowed.includes(v))?[...new Set(warnings)]:null;
 const raw=typed(reply,'a{sv}');
 const attrs=Array.isArray(raw)&&raw.length===1&&raw[0]&&typeof raw[0]==='object'?raw[0]:{};
 const n=(k,t,max=Number.MAX_SAFE_INTEGER,min=0)=>integer(typed(attrs[k],t),min,max);
 const temps=typed(attrs.temp_sensors,'aq');
 const nvmeDetails={
  readBytes:n('total_data_read','t',Number.MAX_SAFE_INTEGER,1),writtenBytes:n('total_data_written','t',Number.MAX_SAFE_INTEGER,1),powerCycles:n('power_cycles','t'),unsafeShutdowns:n('unsafe_shutdowns','t'),mediaErrors:n('media_errors','t'),errorLogEntries:n('num_err_log_entries','t'),controllerBusyMinutes:n('ctrl_busy_time','t'),availableSparePercent:n('avail_spare','y',100),spareThresholdPercent:n('spare_thresh','y',100),criticalWarning:null,
  ...(warn?{criticalWarningNames:warn}:{}),warningTemperatureCelsius:kelvin(typed(attrs.wctemp,'q')),criticalTemperatureCelsius:kelvin(typed(attrs.cctemp,'q')),warningTempMinutes:n('warning_temp_time','u',2**32-1),criticalTempMinutes:n('critical_temp_time','u',2**32-1),
  temperatureSensorsCelsius:Array.isArray(temps)?temps.slice(0,8).map(kelvin):[]};
 return {health:warn?warn.length?'failed':'passed':null,wearPercent:n('percent_used','y',255),temperatureCelsius:temp,powerOnHours:hours,smartStatus:'reported',smartObservedAt:epoch*1000,nvmeDetails,source:'udisks-nvme-cache'};
}
async function call(args){
 try{const {stdout}=await run('/usr/bin/busctl',['--system','--json=short','--allow-interactive-authorization=no','--auto-start=no',...args],{timeout:1400,maxBuffer:32768});return stdout.trim().split('\n').map(l=>JSON.parse(l));}catch{return null;}
}
async function drivePath(namespace){
 const paths=await call(['get-property',service,'/org/freedesktop/UDisks2/block_devices/'+namespace,service+'.Block','Drive']);
 const path=typed(paths?.[0],'o');
 return typeof path==='string'&&/^\/org\/freedesktop\/UDisks2\/drives\/[A-Za-z0-9_]{1,512}$/.test(path)?path:null;
}
export function parseUdisksAta(props,now=Date.now()){
 if(!Array.isArray(props)||props.length!==9||typed(props[0],'b')!==true||typed(props[1],'b')!==true)return null;
 const epoch=integer(typed(props[2],'t'),1,Math.floor((now+60000)/1000));
 if(epoch===null)return null;
 const failing=typed(props[3],'b'),seconds=integer(typed(props[4],'t'),1,Number.MAX_SAFE_INTEGER),k=typed(props[5],'d');
 const temp=typeof k==='number'&&Number.isFinite(k)&&k>=233&&k<=423?Math.round((k-273.15)*100)/100:null;
 return {source:'udisks-ata-cache',smartStatus:'reported',smartObservedAt:epoch*1000,health:typeof failing==='boolean'?(failing?'failed':'passed'):null,wearPercent:null,powerOnHours:seconds===null?null:seconds/3600,temperatureCelsius:temp,ataDetails:{badSectors:integer(typed(props[6],'x'),0,Number.MAX_SAFE_INTEGER),attributesFailing:integer(typed(props[7],'i'),0,255),attributesFailedPreviously:integer(typed(props[8],'i'),0,255)}};
}
export async function udisksAtaSmart(id){
 if(process.platform!=='linux'||!/^sd[a-z]{1,3}$/.test(id))return null;
 const path=await drivePath(id);if(!path)return null;
 const ata=service+'.Drive.Ata',keys=['SmartSupported','SmartEnabled','SmartUpdated','SmartFailing','SmartPowerOnSeconds','SmartTemperature','SmartNumBadSectors','SmartNumAttributesFailing','SmartNumAttributesFailedInThePast'];
 const props=await call(['get-property',service,path,ata,...keys]);
 return parseUdisksAta(props);
}
export async function udisksNvmeSmart(id){
 if(process.platform!=='linux'||!/^nvme\d{1,3}$/.test(id))return null;
 const namespace=(await readdir('/sys/class/nvme/'+id).catch(()=>[])).filter(n=>n.startsWith(id+'n')&&/^nvme\d{1,3}n\d{1,3}$/.test(n)).sort()[0];
 if(!namespace)return null;
 const path=await drivePath(namespace);if(!path)return null;
 const keys=['SmartUpdated','SmartCriticalWarning','SmartPowerOnHours','SmartTemperature'];
 const props=await call(['get-property',service,path,iface,...keys]);if(!props)return null;
 const attrs=await call(['call',service,path,iface,'SmartGetAttributes','a{sv}','0']);
 // Avoid combining a new cache update with an older property snapshot.
 const after=await call(['get-property',service,path,iface,'SmartUpdated']);
 if(typed(after?.[0],'t')!==typed(props[0],'t'))return null;
 return parseUdisksNvme(props,attrs?.[0]);
}
