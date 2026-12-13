// Optional local maintenance capabilities. The default 44-tool core contract
// stays unchanged. These tools exist only with explicit local operator opt-in.
import {runtimeConfig} from './config.mjs';
import {structured} from './util.mjs';
import {maintenanceRoots,maintenanceScanAvailable,scanMaintenanceRoot} from './tools/maintenance-scan.mjs';
import {aptUpdatesAvailable,readAptUpdates} from './tools/maintenance-updates.mjs';
import {softwareUpdateAvailable,inspectSoftwareUpdates} from './tools/software-update-providers.mjs';
import {maintenanceLogsAvailable,readMaintenanceLogs} from './tools/maintenance-logs.mjs';
const roots=maintenanceRoots();
const scanConfig={localRoots:roots,allowedRoots:runtimeConfig.allowedRoots,unrestricted:runtimeConfig.unrestricted};
const readOnly=Object.freeze({readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false});
const definitions=[];
if(maintenanceScanAvailable(scanConfig))definitions.push({
 name:'inspect_maintenance_scope',title:'Inspect approved maintenance folder',
 description:'Read-only bounded disk, temporary-file, duplicate-content or organization analysis inside a locally approved maintenance folder. Does not move, delete or modify files.',
 inputSchema:{type:'object',properties:{root:{type:'string'},mode:{type:'string',enum:['disk','cleanup','duplicates','organize']}},required:['root','mode'],additionalProperties:false},
 annotations:readOnly,
 outputSchema:{type:'object',additionalProperties:true},
 handler:async(args,extra)=>structured(await scanMaintenanceRoot(args,{...scanConfig,signal:extra?.signal})),
});
definitions.push({
 name:'inspect_update_availability',title:'Inspect local package updates',
 description:'Read available local package updates from the platform package manager: APT on Linux, Homebrew on macOS and WinGet on Windows. Does not refresh package metadata or install packages; cache state is reported separately where available.',
 inputSchema:{type:'object',properties:{},additionalProperties:false},
 annotations:readOnly,
 outputSchema:{type:'object',additionalProperties:true},
 handler:async(args,extra)=>{
  if(!args||Object.keys(args).length)throw Error('invalid_update_inventory_request');
  if(process.platform==='linux')return structured(await readAptUpdates({signal:extra?.signal}));
  const report=await inspectSoftwareUpdates('apps',{signal:extra?.signal});
  if(report.available===false)return structured(report);
  const updates=report.items.filter(item=>item.name&&item.installed&&item.available)
   .map(item=>({name:item.name,installed:String(item.installed).split(', ')[0],available:item.available,architecture:'any'}));
  return structured({source:report.source,freshness:'not_verified',mutated:false,count:updates.length,
   truncated:report.truncated||report.count>updates.length,updates});
 },
});
definitions.push({
 name:'inspect_software_updates',title:'Inspect software updates and vendor advisories',
 description:'Read-only availability checks using the configured platform provider. Linux uses local APT, fwupd and Ubuntu security metadata; macOS uses Homebrew and Apple Software Update; Windows uses WinGet and Windows Update Agent. Nothing is installed or refreshed. Missing providers return an unavailable report, not a clean result.',
 inputSchema:{type:'object',properties:{category:{type:'string',enum:['apps','os','drivers','security']}},required:['category'],additionalProperties:false},
 annotations:{...readOnly,openWorldHint:true},
 outputSchema:{type:'object',additionalProperties:true},
 handler:async(args,extra)=>{
  if(!args||Object.keys(args).length!==1||!Object.hasOwn(args,'category'))throw Error('invalid_update_inventory_request');
  return structured(await inspectSoftwareUpdates(args.category,{signal:extra?.signal}));
 },
});
if(maintenanceLogsAvailable())definitions.push({
 name:'inspect_maintenance_logs',title:'Inspect recent system journal',
 description:'Read-only categorized sample of warnings and errors in the accessible Linux systemd journal during the last 24 hours. Never exposes raw log text, paths or credentials.',
 inputSchema:{type:'object',properties:{},additionalProperties:false},
 annotations:readOnly,
 outputSchema:{type:'object',additionalProperties:true},
 handler:async(args,extra)=>{
  if(!args||Object.keys(args).length)throw Error('invalid_log_inventory_request');
  return structured(await readMaintenanceLogs({signal:extra?.signal}));
 },
});
export function maintenanceToolSupported(name,{platform=process.platform,env=process.env}={}){
 if(name==='inspect_update_availability')return platform==='linux'?aptUpdatesAvailable({platform,env}):softwareUpdateAvailable({platform,env});
 if(name==='inspect_software_updates')return softwareUpdateAvailable({platform,env});
 return true;
}
export const maintenanceToolDefinitions=Object.freeze(definitions);
