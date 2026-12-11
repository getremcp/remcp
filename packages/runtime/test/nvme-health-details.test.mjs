import test from 'node:test';
import assert from 'node:assert/strict';
import {parseNvmeHealthDetails} from '../src/tools/nvme-health-details.mjs';
test('NVMe data units are 512000 bytes; unsafe counters and serials are discarded',()=>{
 const x=parseNvmeHealthDetails({nvme_smart_health_information_log:{data_units_read:1000,data_units_written:2000,media_errors:0,num_err_log_entries:42,power_cycles:55,unsafe_shutdowns:3,available_spare:100,available_spare_threshold:10,critical_warning:0,controller_busy_time:25},serial_number:'PRIVATE'});
 assert.equal(x.readBytes,512000000);assert.equal(x.writtenBytes,1024000000);assert.equal(x.mediaErrors,0);assert.equal(x.powerCycles,55);assert.equal(x.criticalWarning,0);assert.equal(x.controllerBusyMinutes,25);assert.doesNotMatch(JSON.stringify(x),/PRIVATE/);
 assert.equal(parseNvmeHealthDetails({nvme_smart_health_information_log:{data_units_written:1e20}}).writtenBytes,null);
 assert.equal(parseNvmeHealthDetails({nvme_smart_health_information_log:{data_units_read:0}}).readBytes,null);
 assert.equal(parseNvmeHealthDetails({}),null);
});
