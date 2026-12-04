import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseMaintenanceJournal,readMaintenanceLogs} from '../src/tools/maintenance-logs.mjs';
const line=(message,priority='3')=>JSON.stringify({MESSAGE:message,PRIORITY:priority,__REALTIME_TIMESTAMP:'1796058000000000'});
test('log summary classifies observed events, never returns raw log messages, names or secrets',()=>{
 const r=parseMaintenanceJournal([line('No space left on device /secret/path token=abcd'),line('Out of memory: killed process private'),line('I/O error on device'),line('Failed to start my-secret-service'),line('connection timed out','4'),line('random sensitive error')].join('\n'));
 assert.equal(r.sampledEvents,6);
 assert.equal(r.errorEvents,5);
 assert.equal(r.warningEvents,1);
 assert.deepEqual(r.categories.map(x=>x.category).sort(),['disk_space','io','memory','network','other','service']);
 assert.ok(r.categories.every(x=>x.count===1&&x.lastObservedAt===1796058000000));
 assert.doesNotMatch(JSON.stringify(r),/private|secret|abcd|token=/);
 assert.equal(r.mutated,false);
});
test('incomplete or malformed data is not reported as absence of errors',()=>{
 assert.throws(()=>parseMaintenanceJournal('Permission denied'));
 assert.throws(()=>parseMaintenanceJournal(line('error','8')));
 assert.throws(()=>parseMaintenanceJournal(JSON.stringify({MESSAGE:'error',PRIORITY:'3'})));
 assert.equal(parseMaintenanceJournal('').sampledEvents,0);
 assert.equal(parseMaintenanceJournal(Array.from({length:200},()=>line('error')).join('\n')).truncated,true);
});
test('fixed executable, bounded journal sample and explicit opt-in',async()=>{
 let args;
 const r=await readMaintenanceLogs({enabled:true,platform:'linux',exists:()=>true,run:async(...a)=>{args=a;return {stdout:line('disk full'),stderr:''}}});
 assert.equal(args[0],'/usr/bin/journalctl');
 assert.deepEqual(args[1],['--no-pager','--since=-24h','--priority=warning','--lines=200','--output=json','--output-fields=MESSAGE,PRIORITY']);
 assert.equal(args[2].shell,false);assert.equal(args[2].timeout,10000);
 assert.equal(r.source,'accessible-systemd-journal');
 assert.equal(r.coverage,'accessible_entries_only');
 await assert.rejects(readMaintenanceLogs({enabled:true,platform:'linux',exists:()=>true,run:async()=>({stdout:'',stderr:'Permission denied'})}));
 await assert.rejects(readMaintenanceLogs({enabled:false,platform:'linux',run:()=>{throw Error('must not run')}}));
 await assert.rejects(readMaintenanceLogs({enabled:true,platform:'darwin',run:()=>{throw Error('must not run')}}));
});

test('missing fixed Linux executable refuses before launch',async()=>{
 await assert.rejects(readMaintenanceLogs({enabled:true,platform:'linux',exists:()=>false,run:()=>{throw Error('must not run')}}),/journal_unavailable/);
});
