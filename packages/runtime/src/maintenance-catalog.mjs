// Optional local maintenance capabilities. The default 44-tool core contract
// stays unchanged. These tools exist only with explicit local operator opt-in.
import {runtimeConfig} from './config.mjs';
import {structured} from './util.mjs';
import {maintenanceRoots,maintenanceScanAvailable,scanMaintenanceRoot} from './tools/maintenance-scan.mjs';
import {aptUpdatesAvailable,readAptUpdates} from './tools/maintenance-updates.mjs';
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
if(aptUpdatesAvailable())definitions.push({
 name:'inspect_update_availability',title:'Inspect cached package updates',
 description:'Read available Debian-family Linux package versions from the local APT cache. Does not contact repositories, refresh cache, download or install packages.',
 inputSchema:{type:'object',properties:{},additionalProperties:false},
 annotations:readOnly,
 outputSchema:{type:'object',additionalProperties:true},
 handler:async(args,extra)=>{
  if(!args||Object.keys(args).length)throw Error('invalid_update_inventory_request');
  return structured(await readAptUpdates({signal:extra?.signal}));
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
export const maintenanceToolDefinitions=Object.freeze(definitions);
