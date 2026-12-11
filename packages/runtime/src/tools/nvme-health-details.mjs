// Named NVMe SMART fields only; data units are thousands of 512-byte units.
// Large counters are not rounded into fabricated exact byte totals.
const counter=(v,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=0&&v<=max?v:null;
export function parseNvmeHealthDetails(raw){
 const nv=raw?.nvme_smart_health_information_log;
 if(!nv||typeof nv!=='object'||Array.isArray(nv))return null;
 const bytes=v=>v===0||counter(v,Math.floor(Number.MAX_SAFE_INTEGER/512000))===null?null:v*512000;
 return {readBytes:bytes(nv.data_units_read),writtenBytes:bytes(nv.data_units_written),powerCycles:counter(nv.power_cycles),unsafeShutdowns:counter(nv.unsafe_shutdowns),mediaErrors:counter(nv.media_errors),errorLogEntries:counter(nv.num_err_log_entries),availableSparePercent:counter(nv.available_spare,100),spareThresholdPercent:counter(nv.available_spare_threshold,100),criticalWarning:counter(nv.critical_warning,255),controllerBusyMinutes:counter(nv.controller_busy_time)};
}
