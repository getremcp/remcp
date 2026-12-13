// Read-only Linux software inventory. Every command name and argument is fixed
// here; callers cannot inject a package, path, shell command or option.
import {existsSync,readFileSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readAptUpdates} from './maintenance-updates.mjs';
import {enrichCveReport} from './software-cvss.mjs';

const exec=promisify(execFile);
const APT='/usr/bin/apt',DPKG='/usr/bin/dpkg-query',DEBSECAN='/usr/bin/debsecan',FWUPD='/usr/bin/fwupdmgr',PRO='/usr/bin/pro';
const MAX_ROWS=200,MAX_OUTPUT=1024*1024,MAX_DPKG=8*1024*1024;
const categories=new Set(['apps','os','drivers','security']);
const WINDOWS=/\r?\n/;
const OS_SECTIONS=new Set(['admin','base','kernel','libs','devel','doc','metapackages','oldlibs','introspection','localization','utils','net','security','shells','comm','perl','python','ruby','php','javascript','database','httpd','mail','news','gnu-r','ocaml','haskell','java','rust','golang','tex','vcs','fonts','embedded','electronics','hamradio','science','education']);
const OS_PRIORITIES=new Set(['required','important','standard']);
const LIMITATIONS=new Set([
 'package_classification_by_section_priority','package_metadata_missing_for_some_updates',
 'apt_lists_not_refreshed','package_level_only','no_cve_advisory_data',
 'ubuntu_pro_attachment_may_be_required','firmware_catalog_only','debsecan_local_tracker',
]);
export const LINUX_SOFTWARE_LIMITS=Object.freeze({maxRows:MAX_ROWS,maxOutput:MAX_OUTPUT,maxDpkg:MAX_DPKG});

const bounded=(value,max=220)=>typeof value==='string'&&value.trim()&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value)?value.trim():null;
const required=(value,max)=>{const text=bounded(value,max);if(!text)throw Error('invalid_software_update_record');return text};
const parseJson=stdout=>{
 if(typeof stdout!=='string'||Buffer.byteLength(stdout)>MAX_OUTPUT)throw Error('invalid_software_update_response');
 return JSON.parse(stdout);
};
const array=value=>{if(!Array.isArray(value)||value.length>10000)throw Error('invalid_software_update_response');return value};
const text=(value,max=MAX_OUTPUT)=>{if(typeof value!=='string'||Buffer.byteLength(value)>max)throw Error('invalid_software_update_response');return value};

async function runFile(run,file,args,{allowFailure=false,signal,timeout,maxBuffer,env}={}){
 try{const output=await run(file,args,{signal,timeout,maxBuffer,encoding:'utf8',shell:false,windowsHide:true,allowFailure,...(env?{env}:{})});return {code:Number.isInteger(output?.code)?output.code:0,stdout:String(output?.stdout||''),stderr:String(output?.stderr||'')};}
 catch(error){
  if(allowFailure&&Number.isInteger(error?.code)&&error.killed!==true)return {code:error.code,stdout:String(error.stdout||''),stderr:String(error.stderr||'')};
  if(signal?.aborted)throw error;
  throw Error('software_update_inventory_unavailable');
 }
}

const result=(category,source,rows,{freshness='not_verified',coverage='provider_only',limitations=[],available=true,unavailableReason=null,devicesAssessed=null}={})=>{
 const count=rows.length,boundedLimitations=limitations.filter(x=>LIMITATIONS.has(x)).slice(0,8);
 const report={category,source,freshness,coverage,mutated:false,count,truncated:count>MAX_ROWS,items:rows.slice(0,MAX_ROWS)};
 if(boundedLimitations.length)report.limitations=boundedLimitations;
 if(available===false){report.available=false;report.unavailableReason=unavailableReason;report.freshness='not_verified';}
 if(Number.isInteger(devicesAssessed))report.devicesAssessed=devicesAssessed;
 return report;
};
export function unavailableReport(category,reason){
 if(!categories.has(category)||typeof reason!=='string'||!/^[a-z0-9_]{1,80}$/.test(reason))throw Error('invalid_software_update_response');
 return result(category,'unavailable',[],{coverage:'provider_unavailable',available:false,unavailableReason:reason});
}

export function parseDpkgMetadata(stdout){
 text(stdout,MAX_DPKG);
 const map=new Map();
 for(const line of stdout.split(WINDOWS)){
  if(!line.trim())continue;
  const [full,version,section,priority,essential,status]=line.split('\t');
  if(status!=='installed'||!full)continue;
  const name=full.split(':')[0],record={name,version:bounded(version,160),section:bounded(section,80),priority:bounded(priority,32),essential:essential==='yes'};
  if(!name)continue;
  if(!map.has(name))map.set(name,record);
  if(!map.has(full))map.set(full,record);
 }
 return map;
}
let dpkgCache=null;
export async function readDpkgMetadata({run=exec,exists=existsSync,signal,now=Date.now(),cacheTtlMs=60000}={}){
 if(dpkgCache&&now-dpkgCache.at<cacheTtlMs)return dpkgCache.map;
 if(!exists(DPKG))throw Error('software_update_inventory_unavailable');
 signal?.throwIfAborted();
 const output=await runFile(run,DPKG,['-W','-f=${binary:Package}\t${Version}\t${Section}\t${Priority}\t${Essential}\t${db:Status-Status}\n'],{signal,timeout:8000,maxBuffer:MAX_DPKG});
 signal?.throwIfAborted();
 const map=parseDpkgMetadata(output.stdout);
 if(cacheTtlMs>0)dpkgCache={at:now,map};
 return map;
}
export function classifyAptPackage({section,priority,essential}={}){
 return essential===true||OS_PRIORITIES.has(priority)||OS_SECTIONS.has(section)?'os':'apps';
}
export function aptCategoryReport(category,updates,metadata){
 if(!['apps','os'].includes(category)||!Array.isArray(updates))throw Error('invalid_software_update_response');
 let unknown=0;
 const all=updates.map(update=>{
  const meta=metadata?.get(update.name)??metadata?.get(String(update.name).split(':')[0]);
  if(!meta)unknown++;
  const classification=meta?classifyAptPackage(meta):'os';
  return {update,classification,kind:'apt-package',meta};
 }).filter(row=>row.classification===category).map(({update,kind,meta})=>({
  name:required(update.name,200),installed:bounded(update.installed,160),available:bounded(update.available,160),kind,
  identifier:null,advisoryIds:[],suites:Array.isArray(update.suites)?update.suites.slice(0,8):[],security:update.security===true,
  severity:update.security===true?'security':null,section:meta?.section??null,priority:meta?.priority??null,cached:update.cached===true,
 }));
 return result(category,'apt-local-cache',all,{freshness:'not_verified',
  coverage:unknown?'apt_local_cache_partial_classification':'apt_local_cache_classified',
  limitations:['package_classification_by_section_priority','apt_lists_not_refreshed',...(unknown?['package_metadata_missing_for_some_updates']:[])]});
}
export function aptSecurityReport(updates,metadata){
 if(!Array.isArray(updates))throw Error('invalid_software_update_response');
 const rows=updates.filter(update=>update.security===true).map(update=>({
  name:required(update.name,200),installed:bounded(update.installed,160),available:bounded(update.available,160),
  kind:'security-update',identifier:null,advisoryIds:[],suites:Array.isArray(update.suites)?update.suites.slice(0,8):[],
  severity:null,fixStatus:'reported_by_apt_security_suite',section:metadata?.get(update.name)?.section??metadata?.get(String(update.name).split(':')[0])?.section??null,
 }));
 return result('security','apt-security-suite',rows,{freshness:'not_verified',coverage:'apt_security_suite_package_level',
  limitations:['package_level_only','no_cve_advisory_data','apt_lists_not_refreshed']});
}
export function parseUbuntuProSecurity(stdout,{metadata=null}={}){
 const raw=parseJson(stdout);
 if(!raw||typeof raw!=='object'||!Array.isArray(raw.packages))throw Error('invalid_software_update_response');
 const rows=[],seen=new Set();
 for(const entry of array(raw.packages)){
  const name=required(entry?.package,200),version=bounded(entry?.version,160),status=bounded(entry?.status,40);
  if(!status||!status.startsWith('pending'))continue;
  const key=name+'\0'+(version||'')+'\0'+status;
  if(seen.has(key))continue;
  seen.add(key);
  const installed=metadata?.get(name)?.version??metadata?.get(name.split(':')[0])?.version??null;
  rows.push({name,installed,available:version,kind:'security-update',identifier:bounded(entry?.service_name,60),
   advisoryIds:[],severity:null,fixStatus:status==='pending_attach'?'requires_ubuntu_pro_attachment':'reported_by_ubuntu_pro'});
 }
 return result('security','ubuntu-pro-security-status',rows,{freshness:'queried',coverage:'ubuntu_pro_security_status_package_level',
  limitations:['package_level_only','no_cve_advisory_data','ubuntu_pro_attachment_may_be_required']});
}

export function parseFirmwareUpdates(stdout){
 const raw=parseJson(stdout),rows=[];
 for(const device of array(raw.Devices)){
  for(const release of array(device.Releases??[])){
   rows.push({name:required(device.Name,200),installed:bounded(device.Version,160),available:required(release.Version,160),kind:'firmware',advisoryIds:[]});
  }
 }
 return result('drivers','fwupd',rows,{freshness:'queried',coverage:'lvfs_configured_devices',limitations:['firmware_catalog_only']});
}
export function parseFirmwareDevices(stdout){
 const raw=parseJson(stdout);
 return array(raw.Devices).length;
}
export function parseDebianSecurity(stdout){
 text(stdout);
 const rows=[],seen=new Set();let other=0;
 for(const line of stdout.split(WINDOWS).map(x=>x.trim()).filter(Boolean)){
  const match=/^(CVE-\d{4}-\d{4,12}|TEMP-[A-Za-z0-9-]+)\s+([a-z0-9][a-z0-9+.-]*(?::[a-z0-9-]+)?)$/.exec(line);
  if(!match)throw Error('invalid_software_update_response');
  const [,id,name]=match;
  if(!id.startsWith('CVE-')){other++;continue;}
  if(seen.has(id+' '+name))continue;
  seen.add(id+' '+name);rows.push({name,installed:null,available:null,kind:'cve',advisoryIds:[id],severity:null,cvss:null});
 }
 return {...result('security','debian-debsecan',rows,{freshness:'queried',coverage:'debian_tracker_installed_packages',limitations:['debsecan_local_tracker']}),otherAdvisories:other};
}
export function annotateDebianSecurity(report,{installedOutput=null,fixedOutput=null}={}){
 const versions=new Map(),fixed=new Set();
 if(typeof installedOutput==='string'&&Buffer.byteLength(installedOutput)<=MAX_OUTPUT){
  for(const line of installedOutput.split(WINDOWS)){
   const [name,version,status]=line.split('\t');
   if(status!=='installed'||!name||!bounded(version,160))continue;
   for(const key of new Set([name,name.split(':')[0]])){
    if(!versions.has(key))versions.set(key,version);
    else if(versions.get(key)!==version)versions.set(key,null);
   }
  }
 }
 if(typeof fixedOutput==='string'){
  const parsed=parseDebianSecurity(fixedOutput);
  for(const row of parsed.items)fixed.add(row.advisoryIds[0]+' '+row.name);
 }
 return {...report,items:report.items.map(row=>({...row,installed:versions.get(row.name)??null,
  fixStatus:fixed.has(row.advisoryIds[0]+' '+row.name)?'reported_by_debian':'not_verified'}))};
}
export function debianSuite(osRelease){
 if(typeof osRelease!=='string')return null;
 const id=/^ID="?debian"?$/m.test(osRelease),suite=/^VERSION_CODENAME="?([a-z]+)"?$/m.exec(osRelease)?.[1];
 return id&&['bullseye','bookworm','trixie','forky','sid'].includes(suite)?suite:null;
}
export function ubuntuHost(osRelease){
 return typeof osRelease==='string'&&/^ID="?ubuntu"?$/m.test(osRelease);
}

async function inspectFirmware({signal,run,exists}){
 if(!exists(FWUPD))return unavailableReport('drivers','fwupd_unavailable');
 let devicesAssessed=null;
 try{devicesAssessed=parseFirmwareDevices((await runFile(run,FWUPD,['get-devices','--json'],{signal,timeout:15000,maxBuffer:MAX_OUTPUT})).stdout);}catch{signal?.throwIfAborted();}
 const updates=await runFile(run,FWUPD,['get-updates','--json'],{signal,timeout:25000,maxBuffer:MAX_OUTPUT,allowFailure:true});
 signal?.throwIfAborted();
 if(updates.code===2&&!updates.stdout.trim())return result('drivers','fwupd',[],{freshness:'queried',coverage:'lvfs_configured_devices',limitations:['firmware_catalog_only'],devicesAssessed});
 if(updates.code!==0&&updates.code!==2)throw Error('software_update_inventory_unavailable');
 const report=parseFirmwareUpdates(updates.stdout);
 return {...report,devicesAssessed};
}

async function inspectDebianSecurity({signal,run,exists,suite}){
 if(!exists(DEBSECAN))return null;
 const base=await runFile(run,DEBSECAN,['--suite',suite,'--format','simple'],{signal,timeout:30000,maxBuffer:MAX_OUTPUT});
 const findings=parseDebianSecurity(base.stdout);
 let fixedOutput=null,installedOutput=null;
 if(findings.count){
  const [fix,versions]=await Promise.allSettled([
   runFile(run,DEBSECAN,['--suite',suite,'--format','simple','--only-fixed'],{signal,timeout:15000,maxBuffer:MAX_OUTPUT}),
   runFile(run,DPKG,['-W','-f=${binary:Package}\t${Version}\t${db:Status-Status}\n'],{signal,timeout:5000,maxBuffer:MAX_OUTPUT}),
  ]);
  signal?.throwIfAborted();
  if(fix.status==='fulfilled')fixedOutput=fix.value.stdout;
  if(versions.status==='fulfilled')installedOutput=versions.value.stdout;
 }
 let annotated;
 try{annotated=annotateDebianSecurity(findings,{fixedOutput,installedOutput});}
 catch{annotated=annotateDebianSecurity(findings,{installedOutput});}
 return enrichCveReport(annotated,{signal});
}

async function inspectLinuxSecurity({apt,metadata,signal,run,exists,read}){
 let osRelease='';try{osRelease=text(read('/etc/os-release','utf8'),16*1024);}catch{}
 const suite=debianSuite(osRelease);
 if(suite){
  try{const report=await inspectDebianSecurity({signal,run,exists,suite});if(report)return report;}catch{signal?.throwIfAborted();}
 }
 const aptRows=apt?aptSecurityReport(apt.updates,metadata):null;
 if(ubuntuHost(osRelease)){
  let proReport=null;
  if(exists(PRO)){
   try{
    const output=await runFile(run,PRO,['security-status','--format','json'],{signal,timeout:20000,maxBuffer:MAX_OUTPUT,allowFailure:true});
    if(output.code===0)proReport=parseUbuntuProSecurity(output.stdout,{metadata});
   }catch{signal?.throwIfAborted();}
  }
  if(proReport?.count)return proReport;
  if(aptRows?.count)return aptRows;
  if(proReport)return proReport;
  return unavailableReport('security','ubuntu_security_metadata_unavailable');
 }
 if(aptRows?.count)return aptRows;
 return unavailableReport('security',suite?'debsecan_missing':'security_provider_unavailable');
}

export async function inspectLinuxSoftwareUpdates(category,{platform=process.platform,enabled=true,signal,run=exec,exists=existsSync,read=readFileSync,readApt=readAptUpdates,readDpkg=readDpkgMetadata}={}){
 if(enabled!==true||platform!=='linux'||!categories.has(category))throw Error('software_update_inventory_unavailable');
 signal?.throwIfAborted();
 if(category==='drivers')return inspectFirmware({signal,run,exists});
 let apt=null;
 try{apt=await readApt({signal});}catch{signal?.throwIfAborted();}
 if(category==='apps'||category==='os'){
  if(!apt)return unavailableReport(category,'apt_unavailable');
  let metadata=null;try{metadata=await readDpkg({signal});}catch{signal?.throwIfAborted();}
  return aptCategoryReport(category,apt.updates,metadata);
 }
 let metadata=null;try{metadata=await readDpkg({signal});}catch{signal?.throwIfAborted();}
 return inspectLinuxSecurity({apt,metadata,signal,run,exists,read});
}

export const linuxSoftwareInternals=Object.freeze({APT,DPKG,DEBSECAN,FWUPD,PRO});
