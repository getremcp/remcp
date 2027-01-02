import {observeIwRadioDetails} from './wifi-radio-details.mjs';
import {parseLinuxLinkQuality,parseDarwinLinkQuality,selectWindowsLinkQuality,attachLinkQuality} from './network-link-quality.mjs';
// Fixed local read-only probes. Never emit SSID, BSSID, MAC, IP, registry IDs,
// scan lists or PCI instance paths. No active Wi-Fi scan or external traffic.
import {readFile,readdir,readlink,realpath} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {dirname} from 'node:path';
const run=promisify(execFile);
const read=p=>readFile(p,'utf8').then(s=>s.trim()).catch(()=>null);
const list=p=>readdir(p).catch(()=>[]);
const label=v=>typeof v==='string'&&/^[\p{L}\p{N} _.,+()[\]#&/-]{1,160}$/u.test(v.trim())?v.trim():null;
const num=(v,min,max)=>typeof v==='string'&&/^-?\d{1,12}(?:\.\d{1,6})?$/.test(v)?num(Number(v),min,max):typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:null;
const windowsDriver=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.sys(?![\s\S])/i.test(v)?v:null;
const id=v=>typeof v==='string'&&/^0x[0-9a-f]{4}$/i.test(v)?v.slice(2).toLowerCase():null;
const name=v=>typeof v==='string'&&/^[\p{L}\p{N} _().:#-]{1,64}$/u.test(v)?v:null;
const standard=v=>typeof v==='string'?v.match(/\b802\.11(?:be|ax|ac|n|g|b|a)\b/i)?.[0].toLowerCase()??null:null;
const command=async(file,args,timeout=1400)=>{try{return (await run(file,args,{timeout,maxBuffer:file==='/usr/sbin/system_profiler'?524288:65536,windowsHide:true,env:{...process.env,LC_ALL:'C'}})).stdout.trim();}catch{return null;}};
export function parsePciNetwork(raw){
 const map={};
 for(const line of String(raw??'').slice(0,8192).split('\n')){
  const m=line.match(/^(Vendor|Device|SVendor):\s+(.+?) \[([0-9a-f]{4})\]$/i);
  if(m)map[m[1]]=label(m[2]);
 }
 return {vendor:map.Vendor??null,model:map.Device??null,boardVendor:map.SVendor??null,capabilityStandard:standard(map.Device)};
}
export function parseNmWifi(raw){
 const rows=String(raw??'').split('\n').filter(l=>l.startsWith('*:'));
 if(rows.length!==1)return null;
 const m=rows[0].match(/^\*:(\d{1,3}):(\d{4,5}) MHz:(\d{1,6}(?:\.\d+)?) Mbit\/s:(\d{1,3})$/);
 if(!m)return null;
 return {frequencyMHz:num(m[2],2000,72000),channel:num(m[1],1,233),apAdvertisedMbps:num(m[3],0,1000000),signalPercent:num(m[4],0,100)};
}
export function parseWirelessSignal(raw,iface){
 for(const l of String(raw??'').slice(0,16384).split('\n')){
  const m=l.match(/^\s*([^:\s]+):\s+[0-9a-f]+\s+[-\d.]+\s+(-?\d+)\.?\s+/i);
  if(m&&m[1]===iface)return num(m[2],-127,-1);
 }
 return null;
}
export function parseIwLink(raw){
 const s=String(raw??'').slice(0,16384);
 if(!/^Connected to /m.test(s))return null;
 const frequencyMHz=num(s.match(/^\s*freq:\s*(\d+(?:\.\d+)?)\s*$/m)?.[1],2000,72000);
 const signalDbm=num(s.match(/^\s*signal:\s*(-?\d+)\s*dBm/m)?.[1],-127,-1);
 const tx=s.match(/^\s*tx bitrate:\s*([^\r\n]+)/m)?.[1]??'',rx=s.match(/^\s*rx bitrate:\s*([^\r\n]+)/m)?.[1]??'';
 const bitrate=v=>num(v.match(/^(\d+(?:\.\d+)?) MBit\/s/)?.[1],0,1000000);
 const standard=tx.includes('EHT-MCS')?'802.11be':tx.includes('HE-MCS')?'802.11ax':tx.includes('VHT-MCS')?'802.11ac':/\bMCS \d+/.test(tx)?'802.11n':null;
 return {frequencyMHz,signalDbm,txMbps:bitrate(tx),rxMbps:bitrate(rx),standard,widthMHz:num(tx.match(/\b(\d+)MHz\b/)?.[1],5,320),spatialStreams:num(tx.match(/\b(?:HE|EHT|VHT)-NSS (\d+)/)?.[1],1,16)};
}
// Windows PowerShell may encode redirected stdout using an OEM code page. Node
// reads UTF-8. Keep non-ASCII interface aliases intact in both cooperating probes.
export const windowsJsonArgs=script=>['-NoProfile','-NonInteractive','-Command',
 "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); "+script];
export function parseWindowsAdapters(raw){
 const rows=Array.isArray(raw)?raw:raw?[raw]:[];
 return rows.slice(0,24).flatMap(r=>{
  const iface=name(r?.Name);if(!iface)return [];
  const kind=r.NdisPhysicalMedium===9||r.NdisPhysicalMedium===1?'wifi':r.NdisPhysicalMedium===14?'ethernet':'other';
  const op=num(r.InterfaceOperationalStatus,1,7);
  const state=op===1?'up':op===2?'down':op===null?(r.Status==='Up'?'up':r.Status==='Disconnected'?'down':null):null;
  const mbps=v=>{const n=num(v,0,1e12);return n===null?null:n/1e6;};
  return [{name:iface,source:'windows-netadapter',kind,model:label(r.InterfaceDescription),vendor:typeof r.InterfaceDescription==='string'?r.InterfaceDescription.match(/^(Intel|Realtek|Broadcom|MediaTek|Qualcomm|Marvell|NVIDIA|Mellanox)(?:\b|\()/i)?.[1]??null:null,driver:windowsDriver(r.DriverFileName),driverVersion:label(r.DriverVersion),state,rxMbps:mbps(r.ReceiveLinkSpeed),txMbps:mbps(r.TransmitLinkSpeed)}];
 });
}
export function parseEthtoolModes(input){
 const lines=String(input??'').slice(0,32768).split(/\r?\n/);
 const start=lines.findIndex(l=>/^\s*Supported link modes:/.test(l));
 if(start<0)return {supportedMaxMbps:null};
 const section=[lines[start]];
 for(let i=start+1;i<Math.min(lines.length,start+32)&&/^\s+\d+base/i.test(lines[i]);i++)section.push(lines[i]);
 const speeds=[...section.join(' ').matchAll(/\b(\d{1,6})base[A-Za-z0-9-]+\/(?:Full|Half)\b/g)].map(m=>num(m[1],1,1000000)).filter(v=>v!==null);
 return {supportedMaxMbps:speeds.length?Math.max(...speeds):null};
}
async function linuxHardware(){
 const names=(await list('/sys/class/net')).filter(n=>/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,31}$/.test(n)&&n!=='lo').slice(0,64);
 const wireless=await read('/proc/net/wireless');
 const rows=await Promise.all(names.map(async iface=>{
  const base='/sys/class/net/'+iface,device=await realpath(base+'/device').catch(()=>null);
  if(!device?.startsWith('/sys/devices/')||device.startsWith('/sys/devices/virtual/'))return null;
  const [type,state,carrier,mtu,speed,duplex,vendor,product,driver,wirelessDir]=await Promise.all([read(base+'/type'),read(base+'/operstate'),read(base+'/carrier'),read(base+'/mtu'),read(base+'/speed'),read(base+'/duplex'),read(base+'/device/vendor'),read(base+'/device/device'),readlink(base+'/device/driver').catch(()=>null),realpath(base+'/phy80211').catch(()=>null)]);
  const kind=wirelessDir||await realpath(base+'/wireless').catch(()=>null)?'wifi':type==='1'?'ethernet':'other';
  const pci=device.split('/').at(-1);
  let identity=/^[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]$/i.test(pci??'')?parsePciNetwork(await command('lspci',['-vmm','-nn','-s',pci])):{};
  // USB adapter's nearest parent exposes vendor/product names and IDs.
  if(!identity.model){
   let p=device;
   for(let i=0;i<8&&p.startsWith('/sys/devices/');i++,p=dirname(p)){
    const usb=await read(p+'/idVendor');
    if(/^[0-9a-f]{4}$/i.test(usb??'')){
     identity={vendor:label(await read(p+'/manufacturer')),model:label(await read(p+'/product')),usbVendorId:usb.toLowerCase(),usbProductId:label(await read(p+'/idProduct'))};break;
    }
   }
  }
  const link=carrier==='1';
  const row={name:iface,source:'linux-net-sysfs',kind,state:['up','down','dormant','unknown','lowerlayerdown'].includes(state)?state:null,connected:carrier==='1'?true:carrier==='0'?false:null,mtu:num(mtu,68,1000000),vendorId:id(vendor),deviceId:id(product),driver:label(driver?.split('/').at(-1)),...identity,linkMbps:kind==='ethernet'&&link?num(speed,1,1000000):null,duplex:kind==='ethernet'&&link&&['full','half'].includes(duplex)?duplex:null};
  if(kind==='ethernet')Object.assign(row,parseEthtoolModes(await command('ethtool',[iface])));
  if(kind==='wifi'&&!link)observeIwRadioDetails(iface,null,null);
  if(kind==='wifi'&&link){
   const [ap,iw,station,dbus,details]=await Promise.all([
    command('nmcli',['-t','-f','IN-USE,CHAN,FREQ,RATE,SIGNAL','device','wifi','list','--rescan','no','ifname',iface]),
    command('/usr/sbin/iw',['dev',iface,'link']),
    command('/usr/sbin/iw',['dev',iface,'station','dump']),
    command('nmcli',['-g','GENERAL.DBUS-PATH','device','show',iface]),
    command('nmcli',['-t','-f','GENERAL.DRIVER-VERSION,GENERAL.FIRMWARE-VERSION','device','show',iface])
   ]);
   const wifi=parseNmWifi(ap)??{},live=parseIwLink(iw),radioDetails=observeIwRadioDetails(iface,iw,station);
   if(radioDetails)row.radioDetails=radioDetails;
   const bitrate=/^\/org\/freedesktop\/NetworkManager\/Devices\/\d{1,10}$/.test(dbus??'')?await command('busctl',['--system','get-property','org.freedesktop.NetworkManager',dbus,'org.freedesktop.NetworkManager.Device.Wireless','Bitrate']):null;
   const kbps=num(bitrate?.match(/^u (\d+)$/)?.[1],1,1e9);
   const versions=Object.fromEntries(String(details??'').split('\n').map(l=>{const i=l.indexOf(':');return [l.slice(0,i),label(l.slice(i+1))];}));
   Object.assign(row,wifi,live??{}, {frequencyMHz:live?.frequencyMHz??wifi.frequencyMHz??null,signalDbm:live?.signalDbm??parseWirelessSignal(wireless,iface),phyMbps:kbps===null?null:kbps/1000,driverVersion:versions['GENERAL.DRIVER-VERSION']??null,firmwareVersion:versions['GENERAL.FIRMWARE-VERSION']??null});
  }
  return row;
 }));
 return rows.filter(Boolean).slice(0,24);
}
export function parseDarwinPorts(raw){
 const rows=[];let port=null;
 for(const line of String(raw??'').slice(0,32768).split(/\r?\n/)){
  const p=line.match(/^Hardware Port: (.+)$/);if(p){port=p[1];continue;}
  const d=line.match(/^Device: (en\d{1,3})$/);
  if(!d||!port)continue;
  const kind=port==='Wi-Fi'?'wifi':/Ethernet/.test(port)?'ethernet':null;
  if(kind)rows.push({name:d[1],kind,model:label(port)});port=null;
 }
 return rows.slice(0,16);
}
export function parseDarwinMedia(raw){
 const s=String(raw??'').slice(0,16384),status=s.match(/^\s*status:\s*(active|inactive)\s*$/m)?.[1];
 const speed=s.match(/^\s*media:.*\((\d{2,6})base[A-Za-z0-9-]+(?:\s|>|\))/m)?.[1];
 return {connected:status==='active'?true:status==='inactive'?false:null,state:status==='active'?'up':status==='inactive'?'down':null,mtu:num(s.match(/^\w+:.*\bmtu (\d+)/m)?.[1],68,1000000),linkMbps:status==='active'?num(speed,1,1000000):null,duplex:status==='active'&&/media:.*full-duplex/.test(s)?'full':status==='active'&&/media:.*half-duplex/.test(s)?'half':null};
}
export function parseDarwinWifi(raw){
 const rows=(Array.isArray(raw?.SPAirPortDataType)?raw.SPAirPortDataType:[]).slice(0,4).flatMap(r=>Array.isArray(r.spairport_airport_interfaces)?r.spairport_airport_interfaces.slice(0,16):[]);
 return rows.flatMap(r=>{
  if(!/^en\d{1,3}$/.test(r?._name??''))return [];
  const card=typeof r.spairport_wireless_card_type==='string'?r.spairport_wireless_card_type.match(/\(0x([0-9A-Fa-f]{4}), 0x([0-9A-Fa-f]{4})\)/):null;
  const supported=typeof r.spairport_supported_phymodes==='string'?r.spairport_supported_phymodes.split(/\s+/).at(-1).split('/'):[];
  const cap=['be','ax','ac','n','g','b','a'].find(s=>supported.includes(s));
  const connected=r.spairport_status_information==='spairport_status_connected';
  const n=connected?r.spairport_current_network_information??{}:{};
  const chan=typeof n.spairport_network_channel==='string'?n.spairport_network_channel.match(/^(\d{1,3}) \((2|5|6)GHz(?:, (\d{1,3})MHz)?\)$/):null;
  const channel=chan?num(chan[1],1,233):null;
  const frequencyMHz=channel===null?null:chan[2]==='2'?channel===14?2484:channel<=13?2407+channel*5:null:chan[2]==='5'?5000+channel*5:5950+channel*5;
  const signal=typeof n.spairport_signal_noise==='string'?n.spairport_signal_noise.match(/^(-?\d+) dBm \/ (-?\d+) dBm$/):null;
  const vendorId=card?.[1].toLowerCase()??null;
  return [{name:r._name,source:'darwin-networksetup',kind:'wifi',connected,state:connected?'up':null,model:card?'Wi-Fi controller '+card[1]+':'+card[2]:'Wi-Fi controller',vendor:vendorId==='14e4'?'Broadcom':null,vendorId,deviceId:card?.[2].toLowerCase()??null,capabilityStandard:cap?'802.11'+cap:null,standard:standard(n.spairport_network_phymode),channel,frequencyMHz,widthMHz:num(chan?.[3],5,320),signalDbm:num(signal?.[1],-127,-1),noiseDbm:num(signal?.[2],-127,-1),txMbps:num(n.spairport_network_rate,0,1000000),firmwareVersion:typeof r.spairport_wireless_firmware_version==='string'?label(r.spairport_wireless_firmware_version.match(/\bversion ([\d.]{1,80})\b/)?.[1]):null}];
 });
}
async function darwinHardware(){
 const ports=parseDarwinPorts(await command('/usr/sbin/networksetup',['-listallhardwareports'],1800));
 const raw=await command('/usr/sbin/system_profiler',['-json','SPAirPortDataType'],6500);
 let wifi=[];try{wifi=parseDarwinWifi(JSON.parse(raw));}catch{}
 return Promise.all(ports.map(async p=>{
  const media=parseDarwinMedia(await command('/sbin/ifconfig',[p.name]));
  const wireless=wifi.find(r=>r.name===p.name);
  return {...p,...media,source:'darwin-networksetup',...(wireless??{}),...(p.kind==='wifi'?{linkMbps:null}:{})};
 }));
}
let pending=null,macCache=null,windowsCache=null;
export async function networkHardware(){
 if(!pending)pending=(async()=>{
  if(process.platform==='linux'){const [rows,raw]=await Promise.all([linuxHardware(),read('/proc/net/dev')]);return attachLinkQuality(rows,parseLinuxLinkQuality(raw));}
  if(process.platform==='darwin'){
   if(macCache&&Date.now()-macCache.at<30000)return macCache.rows;
   const [rows,raw]=await Promise.all([darwinHardware(),command('/usr/sbin/netstat',['-ibdn'],2500)]);await attachLinkQuality(rows,parseDarwinLinkQuality(raw));const at=Date.now();macCache={at,rows:rows.map(r=>({...r,observedAt:at}))};return macCache.rows;
  }
  if(process.platform==='win32'){
   if(windowsCache&&Date.now()-windowsCache.at<30000)return windowsCache.rows;
   // Keep the fallback within the existing bounded adapter subprocess.
   // Collect only allowlisted counters; no addresses or interface GUIDs.
   const adapterScript="$ErrorActionPreference='Stop'; $a=@(Get-NetAdapter -Physical | Select-Object -First 24 Name,InterfaceDescription,NdisPhysicalMedium,Status,InterfaceOperationalStatus,ReceiveLinkSpeed,TransmitLinkSpeed,DriverFileName,DriverVersion); $f=@(); try {$f=@(foreach($n in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()){if($a.Name -cnotcontains $n.Name){continue};try{$s=$n.GetIPStatistics(); [pscustomobject]@{Name=$n.Name;Description=$n.Description;Id=$n.Id;UnicastPacketsReceived=$s.UnicastPacketsReceived;NonUnicastPacketsReceived=$s.NonUnicastPacketsReceived;UnicastPacketsSent=$s.UnicastPacketsSent;NonUnicastPacketsSent=$s.NonUnicastPacketsSent;IncomingPacketsWithErrors=$s.IncomingPacketsWithErrors;OutgoingPacketsWithErrors=$s.OutgoingPacketsWithErrors;IncomingPacketsDiscarded=$s.IncomingPacketsDiscarded;OutgoingPacketsDiscarded=$s.OutgoingPacketsDiscarded}}catch{}})}catch{}; @{adapters=$a;ipStats=$f} | ConvertTo-Json -Compress -Depth 4";
   const statsScript='Get-NetAdapterStatistics -ErrorAction SilentlyContinue | Select-Object Name,ReceivedUnicastPackets,ReceivedMulticastPackets,ReceivedBroadcastPackets,SentUnicastPackets,SentMulticastPackets,SentBroadcastPackets,ReceivedPacketErrors,OutboundPacketErrors,ReceivedDiscardedPackets,OutboundDiscardedPackets | ConvertTo-Json -Compress';
   const [raw,stats]=await Promise.all([command('powershell.exe',windowsJsonArgs(adapterScript),8500),command('powershell.exe',windowsJsonArgs(statsScript),8500)]);
   try{
    const snapshot=JSON.parse(raw);
    const rows=parseWindowsAdapters(snapshot?.adapters);let primary=[];
    try{primary=JSON.parse(stats);}catch{}
    await attachLinkQuality(rows,selectWindowsLinkQuality(rows,primary,snapshot?.ipStats));
    const at=Date.now();windowsCache={at,rows:rows.map(r=>({...r,observedAt:at}))};return windowsCache.rows;
   }catch{return [];}
  }
  return [];
 })().finally(()=>{pending=null;});
 return pending;
}
