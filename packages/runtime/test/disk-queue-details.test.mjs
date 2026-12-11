import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDiskQueueDetails} from '../src/tools/disk-queue-details.mjs';
test('queue fields are OS reported, use correct units, preserve real zero discard',()=>{
 const r=parseDiskQueueDetails({scheduler:'none [mq-deadline]',nr_requests:'60',read_ahead_kb:'128',max_hw_sectors_kb:'512',max_sectors_kb:'128',discard_max_bytes:'0',discard_granularity:'0',minimum_io_size:'4096',optimal_io_size:'0',write_cache:'write back',queue_depth:'30',state:'running',zoned:'none'});
 assert.equal(r.scheduler,'mq-deadline');assert.equal(r.readAheadBytes,131072);assert.equal(r.maxHardwareIoBytes,524288);assert.equal(r.maxIoBytes,131072);assert.equal(r.discardMaxBytes,0);assert.equal(r.discardGranularityBytes,0);assert.equal(r.queueDepth,30);assert.equal(r.requestLimit,60);assert.equal(r.writeCache,'write back');
});
test('unknown, ambiguous and malformed queue attributes are unavailable',()=>{
 const r=parseDiskQueueDetails({scheduler:'[none] [mq-deadline]',nr_requests:'60',read_ahead_kb:'-1',discard_max_bytes:'18446744073709551615',state:'/private/path',write_cache:'private'});
 assert.equal(r.scheduler,null);assert.equal(r.readAheadBytes,null);assert.equal(r.discardMaxBytes,null);assert.equal(r.state,null);assert.equal(r.writeCache,null);
 assert.equal(parseDiskQueueDetails({}),null);
});
