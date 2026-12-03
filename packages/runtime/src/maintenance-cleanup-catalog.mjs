// Disabled by default. These are private agent-mediated operations, not
// model-selectable compact MCP tools. Local stdio remains a trusted boundary.
import {runtimeConfig} from './config.mjs';
import {structured} from './util.mjs';
import {windowsCleanupAvailable,windowsCleanupRoots,createWindowsMaintenanceCleanup} from './tools/maintenance-windows.mjs';
import {darwinCleanupAvailable,createDarwinMaintenanceCleanup} from './tools/maintenance-darwin.mjs';
import {cleanupRoots,cleanupAvailable,createMaintenanceCleanup} from './tools/maintenance-cleanup.mjs';
const config={localRoots:process.platform==='win32'?windowsCleanupRoots():cleanupRoots(),allowedRoots:runtimeConfig.allowedRoots,unrestricted:runtimeConfig.unrestricted,purgeEnabled:process.env.REMCP_RUNTIME_MAINTENANCE_PURGE_ENABLED==='1'};
const darwinConfig={...config,enabled:process.env.REMCP_RUNTIME_MAINTENANCE_DARWIN_ENABLED==='1'};
const darwin=darwinCleanupAvailable(darwinConfig);
const windowsConfig={...config,enabled:process.env.REMCP_RUNTIME_MAINTENANCE_WINDOWS_ENABLED==='1'};
const windows=windowsCleanupAvailable(windowsConfig);
const engine=windows?createWindowsMaintenanceCleanup(windowsConfig):darwin?createDarwinMaintenanceCleanup(darwinConfig):createMaintenanceCleanup(config);
const authorize=extra=>{if(extra?.maintenanceApproval!==true)throw Error('maintenance_approval_required');};
const root={type:'string',minLength:1,maxLength:300};
const recovery={root,quarantineId:{type:'string'},operation:{enum:['restore','purge']}};
const actions={type:'array',minItems:1,maxItems:20,items:{type:'object',properties:{id:{type:'string'},path:{type:'string'},bytes:{type:'integer'},ageDays:{type:'integer'},snapshot:{type:'string'}},required:['id','path','bytes','ageDays','snapshot'],additionalProperties:false}};
export const cleanupToolDefinitions=Object.freeze((windows||darwin||cleanupAvailable(config))?[
 {name:'prepare_maintenance_cleanup',title:'Prepare approved-folder cleanup',
  description:'Private ReMCP workspace-only read-only preparation. No file mutation.',
  inputSchema:{type:'object',properties:{root},required:['root'],additionalProperties:false},
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  outputSchema:{type:'object',additionalProperties:true},
  handler:async(args,extra)=>{authorize(extra);return structured(await engine.prepare(args,{signal:extra.signal}));}},
 {name:'quarantine_maintenance_files',title:'Quarantine approved temporary files',
  description:'Private ReMCP workspace-only operation requiring exact human-approved plan. Moves only approved files into recoverable same-volume quarantine.',
  inputSchema:{type:'object',properties:{root,planId:{type:'string'},actions:{type:'array',minItems:1,maxItems:20,items:{type:'object',
   properties:{id:{type:'string'},path:{type:'string'},bytes:{type:'integer'},ageDays:{type:'integer'},snapshot:{type:'string'}},
   required:['id','path','bytes','ageDays','snapshot'],additionalProperties:false}}},
   required:['root','planId','actions'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false},
  outputSchema:{type:'object',additionalProperties:true},
  handler:async(args,extra)=>{authorize(extra);return structured(await engine.apply(args,{signal:extra.signal}));}},
 {name:'list_maintenance_quarantine',title:'List verified quarantine batches',
  description:'Private workspace-only read-only recovery inventory.',
  inputSchema:{type:'object',properties:{root},required:['root'],additionalProperties:false},
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  outputSchema:{type:'object',additionalProperties:true},
  handler:async(args,extra)=>{authorize(extra);return structured(await engine.listRecovery(args,{signal:extra.signal}));}},
 {name:'prepare_maintenance_recovery',title:'Prepare separate recovery approval',
  description:'Private workspace-only read-only preparation for restore or explicitly enabled purge.',
  inputSchema:{type:'object',properties:recovery,required:['root','operation','quarantineId'],additionalProperties:false},
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  outputSchema:{type:'object',additionalProperties:true},
  handler:async(args,extra)=>{authorize(extra);return structured(await engine.prepareRecovery(args,{signal:extra.signal}));}},
 {name:'apply_maintenance_recovery',title:'Apply separately approved quarantine recovery',
  description:'Private workspace-only restore or irreversible purge of exact selected quarantine files.',
  inputSchema:{type:'object',properties:{...recovery,planId:{type:'string'},actions},required:['root','operation','quarantineId','planId','actions'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false},
  outputSchema:{type:'object',additionalProperties:true},
  handler:async(args,extra)=>{authorize(extra);return structured(await engine.applyRecovery(args,{signal:extra.signal}));}},
]:[]);
