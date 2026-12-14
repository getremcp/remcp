import {existsSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {win32} from 'node:path';
import {windowsPowerShellArguments} from '../extended/common.mjs';
import {inspectLinuxSoftwareUpdates,unavailableReport,parseFirmwareUpdates,parseDebianSecurity,annotateDebianSecurity,debianSuite} from './linux-software-updates.mjs';
const exec=promisify(execFile);
export {parseFirmwareUpdates,parseDebianSecurity,annotateDebianSecurity,debianSuite};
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
const list=value=>Array.isArray(value)?value:value==null?[]:[value];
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
 return {...result('apps','homebrew-outdated',rows),limitations:['homebrew_formula_cask_only']};
}
export function parseWindowsUpdates(stdout,category){
 if(!['os','drivers','security'].includes(category))throw Error('invalid_software_update_category');
 const raw=parseJson(stdout);
 const rows=array(raw).map(row=>{
  const kb=list(row.kb).map(v=>required(v,24));
  if(kb.some(v=>!/^\d{1,12}$/.test(v)))throw Error('invalid_software_update_record');
  const bulletinIds=list(row.bulletinIds).map(v=>required(v,32));
  const security=row.security===true;
  return record(row.name,null,null,{kind:category==='drivers'?'driver':category==='security'?'windows-security-update':'windows-update',
   advisoryIds:kb.slice(0,16).map(v=>'KB'+v),identifier:bounded(bulletinIds[0],32),severity:bounded(row.severity,32),
   ...(security?{security:true}:{}),rebootRequired:typeof row.rebootRequired==='boolean'?row.rebootRequired:null});
 });
 const selected=category==='security'?rows.filter(row=>row.security===true):rows;
 return {...result(category,'windows-update-agent',selected,{freshness:'queried',coverage:'configured_windows_update_source'}),
  limitations:['windows_update_service_search']};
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
 // A successful WinGet run with no winget-managed packages prints nothing and
 // exits 0; report a verified empty inventory instead of provider_unavailable.
 if(!lines.length||(lines.length===1&&lines[0]==='No installed package found matching input criteria.'))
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
   const security=/\bsecurity\b/i.test(label+' '+details[1]);
   rows.push(record(details[1],null,required(details[2],160),{kind:security?'apple-security-update':'apple-software-update',identifier:label,
    ...(security?{severity:'security',security:true}:{}),rebootRequired:/\bAction:\s*restart\b/i.test(line)?true:null}));
   label=null;continue;
  }
  throw Error('invalid_software_update_response');
 }
 if(label||(!rows.length&&!empty)||(rows.length&&empty))throw Error('invalid_software_update_response');
 return {...result('os','apple-software-update',rows,{freshness:'queried',coverage:'apple_software_update_catalog'}),
  limitations:['apple_catalog_only']};
}
export function windowsUpdateScript(category){
 if(!['os','drivers','security'].includes(category))throw Error('invalid_software_update_category');
 const type=category==='drivers'?'Driver':'Software';
 return [
  "$ErrorActionPreference='Stop'","$ProgressPreference='SilentlyContinue'",
  "$session=New-Object -ComObject Microsoft.Update.Session","$searcher=$session.CreateUpdateSearcher()","$searcher.Online=$true",
  "$result=$searcher.Search(\"IsInstalled=0 and IsHidden=0 and Type='"+type+"'\")",
  "if($result.ResultCode -ne 2){throw 'Windows Update search incomplete'}",
  "$items=@(foreach($update in $result.Updates){$bulletinIds=@($update.SecurityBulletinIDs|ForEach-Object{[string]$_});$categories=@($update.Categories|ForEach-Object{[string]$_.Name});$isSecurity=($bulletinIds.Count -gt 0) -or ([string]$update.MsrcSeverity -match '^(Critical|Important|Moderate|Low)$') -or (@($categories|Where-Object{$_ -match 'Security'}).Count -gt 0);[PSCustomObject]@{name=[string]$update.Title;kb=@($update.KBArticleIDs|ForEach-Object{[string]$_});bulletinIds=$bulletinIds;severity=[string]$update.MsrcSeverity;security=[bool]$isSecurity;rebootRequired=$(if($update.InstallationBehavior.RebootBehavior -eq 1){$true}elseif($update.InstallationBehavior.RebootBehavior -eq 0){$false}else{$null})}})",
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
export function softwareUpdateAvailable({enabled,platform=process.platform,env=process.env}={}){
 const allowed=enabled===undefined?env.REMCP_RUNTIME_MAINTENANCE_UPDATES!=='0':enabled===true;
 return allowed&&['linux','darwin','win32'].includes(platform);
}
export async function inspectSoftwareUpdates(category,{enabled,platform=process.platform,signal,exists=existsSync,read,run=runFile,powershell=runPowerShell,env=process.env,linux=inspectLinuxSoftwareUpdates}={}){
 const allowed=enabled===undefined?env.REMCP_RUNTIME_MAINTENANCE_UPDATES!=='0':enabled===true;
 if(!softwareUpdateAvailable({enabled:allowed,platform})||!categories.has(category))throw Error('software_update_inventory_unavailable');
 signal?.throwIfAborted();
 const options={signal,timeout:60000,maxBuffer:1024*1024,label:'software update availability'};
 let report;
 if(platform==='win32'&&category==='apps'){
  const local=env.LOCALAPPDATA;
  const cli=local&&win32.isAbsolute(local)?win32.join(local,'Microsoft','WindowsApps','winget.exe'):null;
  const base=env.ProgramFiles, pwsh=base&&win32.isAbsolute(base)?win32.join(base,'PowerShell','7','pwsh.exe'):null;
  try{
   const r=pwsh&&exists(pwsh)?await run(pwsh,windowsPowerShellArguments(wingetScript),{...options,timeout:20000}):await powershell(wingetScript,{...options,timeout:20000});
   report=parseWingetUpdates(r.stdout);
  }catch{
   signal?.throwIfAborted();
   // A Windows App Execution Alias is executable by CreateProcess but is not
   // visible to stat/existsSync; attempt the fixed per-user alias instead.
   if(!cli)return unavailableReport('apps','winget_unavailable');
   try{report=parseWingetCliUpdates((await run(cli,['list','--upgrade-available','--source','winget','--disable-interactivity'],{...options,timeout:40000})).stdout);}
   catch{signal?.throwIfAborted();return unavailableReport('apps','winget_query_failed');}
  }
 }
 else if(platform==='win32'&&['os','drivers','security'].includes(category)){
  let raw;
  try{raw=(await powershell(windowsUpdateScript(category),{...options,timeout:45000})).stdout;}
  catch{signal?.throwIfAborted();return unavailableReport(category,'windows_update_agent_unavailable');}
  try{report=parseWindowsUpdates(raw,category);}
  catch{return unavailableReport(category,'windows_update_search_failed');}
 }
 else if(platform==='darwin'&&category==='apps'){
  const brew=brewPaths.find(exists);if(!brew)return unavailableReport('apps','homebrew_unavailable');
  const brewEnv={...process.env,HOMEBREW_NO_AUTO_UPDATE:'1',HOMEBREW_NO_ANALYTICS:'1',LC_ALL:'C'};
  try{report=parseBrewUpdates((await run(brew,['outdated','--json=v2'],{...options,timeout:30000,env:brewEnv})).stdout);}
  catch{signal?.throwIfAborted();return unavailableReport('apps','homebrew_query_failed');}
 }else if(platform==='darwin'&&category==='os'){
  if(!exists('/usr/sbin/softwareupdate'))return unavailableReport('os','apple_software_update_unavailable');
  try{const r=await run('/usr/sbin/softwareupdate',['--list'],{...options,timeout:30000,allowFailure:true,env:{...process.env,LC_ALL:'C',LANG:'C'}});report=parseAppleUpdates(r.stdout+'\n'+r.stderr);}
  catch{signal?.throwIfAborted();return unavailableReport('os','apple_software_update_failed');}
 }else if(platform==='darwin'&&category==='drivers')return unavailableReport('drivers','apple_driver_provider_unavailable');
 else if(platform==='darwin'&&category==='security')return unavailableReport('security','macos_security_provider_unavailable');
 else if(platform==='linux')report=await linux(category,{platform,signal,exists,read,run});
 else throw Error('software_update_inventory_unavailable');
 signal?.throwIfAborted();
 return report;
}
