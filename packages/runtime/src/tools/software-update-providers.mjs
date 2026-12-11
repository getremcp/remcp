import {existsSync,readFileSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {win32} from 'node:path';
import {windowsPowerShellArguments} from '../extended/common.mjs';
import {enrichCveReport} from './software-cvss.mjs';
const exec=promisify(execFile);
async function runFile(file,args,options){
 const {signal,timeout,maxBuffer,env,allowFailure}=options;
 try{return {...await exec(file,args,{signal,timeout,maxBuffer,env,encoding:'utf8',shell:false,windowsHide:true}),code:0};}
 catch(error){
  if(allowFailure&&Number.isInteger(error.code)&&!error.killed)return {code:error.code,stdout:String(error.stdout||''),stderr:String(error.stderr||'')};
  throw Error('software_update_inventory_unavailable');
 }
}
function runPowerShell(script,options){
 const root=process.env.SystemRoot;
 if(!root||!win32.isAbsolute(root))throw Error('software_update_inventory_unavailable');
 return runFile(win32.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),windowsPowerShellArguments(script),options);
}

const categories=new Set(['apps','os','drivers','security']);
const bounded=(value,max=220)=>typeof value==='string'&&value.trim()&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value)?value.trim():null;
const required=(value,max)=>{const s=bounded(value,max);if(!s)throw Error('invalid_software_update_record');return s};
const parseJson=stdout=>{
 if(typeof stdout!=='string'||Buffer.byteLength(stdout)>1024*1024)throw Error('invalid_software_update_response');
 return JSON.parse(stdout);
};
const array=(value)=>{if(!Array.isArray(value)||value.length>10000)throw Error('invalid_software_update_response');return value};
function record(name,installed,available,extra={}){
 return {name:required(name),installed:bounded(installed),available:bounded(available),...extra};
}
function result(category,source,rows,{freshness='not_verified',coverage='provider_only'}={}){
 const count=rows.length;
 return {category,source,freshness,coverage,mutated:false,count,truncated:count>200,items:rows.slice(0,200)};
}
export function parseBrewUpdates(stdout){
 const raw=parseJson(stdout);
 const rows=[];
 for(const [kind,items] of [['formula',raw.formulae],['cask',raw.casks]]){
  for(const entry of array(items)){
   const installed=array(entry.installed_versions).map(v=>required(v,160)).join(', ');
   rows.push(record(entry.name,installed,required(entry.current_version,160),{kind}));
  }
 }
 return result('apps','homebrew-outdated',rows);
}
export function parseWindowsUpdates(stdout,category){
 if(!['os','drivers'].includes(category))throw Error('invalid_software_update_category');
 const raw=parseJson(stdout);
 return result(category,'windows-update-agent',array(raw).map(row=>{
  const kb=array(row.kb).map(v=>required(v,24));
  if(kb.some(v=>!/^\d{1,12}$/.test(v)))throw Error('invalid_software_update_record');
  return record(row.name,null,null,{kind:category==='drivers'?'driver':'windows-update',
   advisoryIds:kb.slice(0,16).map(v=>'KB'+v),severity:bounded(row.severity,32),rebootRequired:typeof row.rebootRequired==='boolean'?row.rebootRequired:null});
 }),{freshness:'queried',coverage:'configured_windows_update_source'});
}
export function parseWingetUpdates(stdout){
 return result('apps','winget-client',array(parseJson(stdout)).map(row=>record(row.name,row.installed,row.available,{kind:'application',identifier:bounded(row.identifier,200)})),{freshness:'not_verified'});
}
// WinGet CLI does not expose a stable JSON list on all supported versions.
 // Accept only the observed English table with complete identifiers, versions
 // and a reconciled footer; an unknown locale or truncated table is unavailable.
export function parseWingetCliUpdates(stdout){
 if(typeof stdout!=='string'||Buffer.byteLength(stdout)>1024*1024)throw Error('invalid_software_update_response');
 const lines=stdout.split(/\r?\n/).map(x=>x.trimEnd()).filter(x=>x.trim());
 if(lines.length===1&&lines[0]==='No installed package found matching input criteria.')
  return result('apps','winget-cli',[],{coverage:'winget_community_source'});
 const header=lines.shift();
 if(!header||!/^Name +Id +Version +Available(?: +Source)?$/.test(header)||!/^[-]{10,}$/.test(lines.shift()??''))
  throw Error('invalid_software_update_response');
 const idStart=header.indexOf('Id'),versionStart=header.indexOf('Version'),availableStart=header.indexOf('Available'),sourceStart=header.indexOf('Source');
 const total=/^(\d+) upgrades? available\.$/.exec(lines.pop()??'');
 if(!total||Number(total[1])!==lines.length||lines.length>10000)throw Error('invalid_software_update_response');
 const rows=[],seen=new Set();
 for(const line of lines){
  // The text column widths are not a Unicode grapheme-width protocol.
  // Non-ASCII names and truncation markers require the structured provider.
  if(!/^[\x20-\x7e]+$/.test(line)||line.includes('...')||line.length<=availableStart||
     line[idStart-1]!==' '||line[versionStart-1]!==' '||line[availableStart-1]!==' '||
     (sourceStart!==-1&&(line.length<=sourceStart||line[sourceStart-1]!==' ')))
    throw Error('invalid_software_update_response');
  const source=sourceStart===-1?null:line.slice(sourceStart).trim();
  if(sourceStart!==-1&&source!=='winget')throw Error('invalid_software_update_response');
  const name=required(line.slice(0,idStart).trim());
  const identifier=required(line.slice(idStart,versionStart).trim(),200);
  const installed=required(line.slice(versionStart,availableStart).trim(),160);
  const available=required(line.slice(availableStart,sourceStart===-1?undefined:sourceStart).trim(),160);
  if(!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$/.test(identifier)||/\s/.test(installed)||/\s/.test(available)||
     installed==='Unknown'||available==='Unknown'||seen.has(identifier.toLowerCase()))
    throw Error('invalid_software_update_response');
  seen.add(identifier.toLowerCase());
  rows.push(record(name,installed,available,{kind:'application',identifier}));
 }
 return result('apps','winget-cli',rows,{coverage:'winget_community_source'});
}
export function parseAppleUpdates(stdout){
 if(typeof stdout!=='string'||Buffer.byteLength(stdout)>1024*1024)throw Error('invalid_software_update_response');
 const rows=[];let label=null,empty=false;
 for(const raw of stdout.split(/\r?\n/)){
  const line=raw.trim();if(!line)continue;
  if(/^No new software available\.?$/i.test(line)){empty=true;continue;}
  if(/^(Software Update Tool|Finding available software|Software Update found the following new or updated software:)$/i.test(line))continue;
  const match=/^\*\s*Label:\s*(.+)$/.exec(line);
  if(match){if(label)throw Error('invalid_software_update_response');label=required(match[1]);continue;}
  const details=/^Title:\s*(.+?),\s*Version:\s*([^,]+),\s*Size:\s*[^,]+(?:,.*)?$/.exec(line);
  if(details&&label){
   rows.push(record(details[1],null,required(details[2],160),{kind:'apple-software-update',identifier:label,rebootRequired:/\bAction:\s*restart\b/i.test(line)?true:null}));
   label=null;continue;
  }
  throw Error('invalid_software_update_response');
 }
 if(label||(!rows.length&&!empty)||(rows.length&&empty))throw Error('invalid_software_update_response');
 return result('os','apple-software-update',rows,{freshness:'queried',coverage:'apple_software_update_catalog'});
}
export function parseFirmwareUpdates(stdout){
 const raw=parseJson(stdout),rows=[];
 for(const device of array(raw.Devices)){
  for(const release of array(device.Releases)){
   rows.push(record(device.Name,device.Version,required(release.Version,160),{kind:'firmware'}));
  }
 }
 return result('drivers','fwupd',rows,{coverage:'lvfs_configured_devices'});
}
export function parseDebianSecurity(stdout){
 if(typeof stdout!=='string'||Buffer.byteLength(stdout)>1024*1024)throw Error('invalid_software_update_response');
 const rows=[],seen=new Set();let other=0;
 for(const line of stdout.split(/\r?\n/).map(x=>x.trim()).filter(Boolean)){
  const match=/^(CVE-\d{4}-\d{4,12}|TEMP-[A-Za-z0-9-]+)\s+([a-z0-9][a-z0-9+.-]*(?::[a-z0-9-]+)?)$/.exec(line);
  if(!match)throw Error('invalid_software_update_response');
  const [,id,name]=match;
  if(!id.startsWith('CVE-')){other++;continue;}
  if(seen.has(id+' '+name))continue;
  seen.add(id+' '+name);rows.push(record(name,null,null,{kind:'cve',advisoryIds:[id],severity:null,cvss:null}));
 }
 return {...result('security','debian-debsecan',rows,{freshness:'queried',coverage:'debian_tracker_installed_packages'}),otherAdvisories:other};
}
export function annotateDebianSecurity(report,{installedOutput=null,fixedOutput=null}={}){
 const versions=new Map(),fixed=new Set();
 if(typeof installedOutput==='string'&&Buffer.byteLength(installedOutput)<=1024*1024){
  for(const line of installedOutput.split(/\r?\n/)){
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
export function windowsUpdateScript(category){
 if(!['os','drivers'].includes(category))throw Error('invalid_software_update_category');
 const type=category==='drivers'?'Driver':'Software';
 return [
  "$ErrorActionPreference='Stop'","$ProgressPreference='SilentlyContinue'",
  "$session=New-Object -ComObject Microsoft.Update.Session","$searcher=$session.CreateUpdateSearcher()","$searcher.Online=$true",
  "$result=$searcher.Search(\"IsInstalled=0 and IsHidden=0 and Type='"+type+"'\")",
  "if($result.ResultCode -ne 2){throw 'Windows Update search incomplete'}",
  "$items=@(foreach($update in $result.Updates){[PSCustomObject]@{name=[string]$update.Title;kb=@($update.KBArticleIDs|ForEach-Object{[string]$_});severity=[string]$update.MsrcSeverity;rebootRequired=$(if($update.InstallationBehavior.RebootBehavior -eq 1){$true}elseif($update.InstallationBehavior.RebootBehavior -eq 0){$false}else{$null})}})",
  "ConvertTo-Json -InputObject $items -Depth 4 -Compress",
 ].join(';');
}
const wingetScript=[
 "$ErrorActionPreference='Stop'","$ProgressPreference='SilentlyContinue'",
 "if(-not(Get-Module -ListAvailable Microsoft.WinGet.Client)){throw 'WinGet client module unavailable'}",
 "$items=@(Get-WinGetPackage -Source winget -ErrorAction Stop|Where-Object IsUpdateAvailable|ForEach-Object{[PSCustomObject]@{name=[string]$_.Name;identifier=[string]$_.Id;installed=[string]$_.InstalledVersion;available=[string](@($_.AvailableVersions)[0])}})",
 "ConvertTo-Json -InputObject $items -Depth 4 -Compress",
].join(';');
const brewPaths=['/opt/homebrew/bin/brew','/usr/local/bin/brew','/home/linuxbrew/.linuxbrew/bin/brew'];
export function softwareUpdateAvailable({enabled=process.env.REMCP_RUNTIME_MAINTENANCE_UPDATES==='1',platform=process.platform}={}){
 return enabled===true&&['linux','darwin','win32'].includes(platform);
}
export async function inspectSoftwareUpdates(category,{enabled=process.env.REMCP_RUNTIME_MAINTENANCE_UPDATES==='1',platform=process.platform,signal,exists=existsSync,read=readFileSync,run=runFile,powershell=runPowerShell,env=process.env}={}){
 if(!softwareUpdateAvailable({enabled,platform})||!categories.has(category))throw Error('software_update_inventory_unavailable');
 signal?.throwIfAborted();
 const options={signal,timeout:60000,maxBuffer:1024*1024,label:'software update availability'};
 let report;
 if(platform==='win32'&&category==='apps'){
  const local=env.LOCALAPPDATA;
  const cli=local&&win32.isAbsolute(local)?win32.join(local,'Microsoft','WindowsApps','winget.exe'):null;
  const base=env.ProgramFiles, pwsh=base&&win32.isAbsolute(base)?win32.join(base,'PowerShell','7','pwsh.exe'):null;
  // Prefer structured output, but use the fixed App Installer alias if the
  // optional PowerShell module is missing or its result cannot be parsed.
  try{
   const r=pwsh&&exists(pwsh)?await run(pwsh,windowsPowerShellArguments(wingetScript),{...options,timeout:15000}):await powershell(wingetScript,{...options,timeout:15000});
   report=parseWingetUpdates(r.stdout);
  }catch{
   signal?.throwIfAborted();
   if(!cli||!exists(cli))throw Error('software_update_inventory_unavailable');
   const r=await run(cli,['list','--upgrade-available','--source','winget','--disable-interactivity'],{...options,timeout:40000});
   report=parseWingetCliUpdates(r.stdout);
  }
 }
 else if(platform==='win32'&&['os','drivers'].includes(category))report=parseWindowsUpdates((await powershell(windowsUpdateScript(category),options)).stdout,category);
 else if(category==='apps'&&['darwin','linux'].includes(platform)){
  const brew=brewPaths.find(exists);if(!brew)throw Error('software_update_inventory_unavailable');
  const env={...process.env,HOMEBREW_NO_AUTO_UPDATE:'1',HOMEBREW_NO_ANALYTICS:'1',LC_ALL:'C'};
  report=parseBrewUpdates((await run(brew,['outdated','--json=v2'],{...options,env})).stdout);
 }else if(platform==='darwin'&&category==='os'){
  if(!exists('/usr/sbin/softwareupdate'))throw Error('software_update_inventory_unavailable');
  const r=await run('/usr/sbin/softwareupdate',['--list'],{...options,env:{...process.env,LC_ALL:'C',LANG:'C'}});
  report=parseAppleUpdates(r.stdout+'\n'+r.stderr);
 }else if(platform==='linux'&&category==='drivers'){
  if(!exists('/usr/bin/fwupdmgr'))throw Error('software_update_inventory_unavailable');
  const r=await run('/usr/bin/fwupdmgr',['get-updates','--json'],{...options,allowFailure:true});
  if(r.code===2&&!r.stdout.trim())report=result('drivers','fwupd',[],{coverage:'lvfs_configured_devices'});
  else if(r.code===0||r.code===2)report=parseFirmwareUpdates(r.stdout);
  else throw Error('software_update_inventory_unavailable');
 }else if(platform==='linux'&&category==='security'){
  if(!exists('/usr/bin/debsecan'))throw Error('software_update_inventory_unavailable');
  const suite=debianSuite(read('/etc/os-release','utf8'));if(!suite)throw Error('software_update_inventory_unavailable');
  const base=await run('/usr/bin/debsecan',['--suite',suite,'--format','simple'],{...options,timeout:30000});
  const findings=parseDebianSecurity(base.stdout);
  let fixedOutput=null,installedOutput=null;
  if(findings.count){
   const [fix,versions]=await Promise.allSettled([
    run('/usr/bin/debsecan',['--suite',suite,'--format','simple','--only-fixed'],{...options,timeout:15000}),
    run('/usr/bin/dpkg-query',['-W','-f=${binary:Package}\t${Version}\t${db:Status-Status}\n'],{...options,timeout:5000}),
   ]);
   signal?.throwIfAborted();
   if(fix.status==='fulfilled')fixedOutput=fix.value.stdout;
   if(versions.status==='fulfilled')installedOutput=versions.value.stdout;
  }
  let annotated;
  try{annotated=annotateDebianSecurity(findings,{fixedOutput,installedOutput});}
  catch{annotated=annotateDebianSecurity(findings,{installedOutput});}
  report=await enrichCveReport(annotated,{signal});
 }else throw Error('software_update_inventory_unavailable');
 signal?.throwIfAborted();
 return report;
}
