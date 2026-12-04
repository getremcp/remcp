import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync} from 'node:fs';
const exec=promisify(execFile),JOURNAL='/usr/bin/journalctl',LIMIT=200;
const patterns=[
 ['disk_space',/no space left on device|disk (?:is )?full|enospc/i],
 ['io',/\bi\/o error\b|input\/output error|filesystem corruption|read-only file system|\beio\b/i],
 ['memory',/out of memory|oom.kill|memory cgroup out of memory/i],
 ['service',/failed to start|failed with result|main process exited|start request repeated/i],
 ['authentication',/authentication failure|failed password|permission denied|access denied/i],
 ['network',/connection (?:timed out|refused|reset)|network is unreachable|temporary failure in name resolution|dns lookup failed/i],
];
export function maintenanceLogsAvailable({enabled=process.env.REMCP_RUNTIME_MAINTENANCE_LOGS==='1',platform=process.platform,exists=existsSync}={}){
 return enabled===true&&platform==='linux'&&exists(JOURNAL);
}
export function parseMaintenanceJournal(stdout){
 if(typeof stdout!=='string'||Buffer.byteLength(stdout)>1024*1024)throw Error('invalid_journal_sample');
 const rows=stdout.trim()?stdout.trim().split('\n'):[];
 if(rows.length>LIMIT)throw Error('invalid_journal_sample');
 let errorEvents=0,warningEvents=0;
 const categories=new Map();
 for(const row of rows){
  const event=JSON.parse(row);
  if(!event||typeof event!=='object'||Array.isArray(event)||
     typeof event.PRIORITY!=='string'||!/[0-4]/.test(event.PRIORITY)||event.PRIORITY.length!==1||
     typeof event.__REALTIME_TIMESTAMP!=='string'||!/^\d{1,17}$/.test(event.__REALTIME_TIMESTAMP))
   throw Error('invalid_journal_sample');
  const at=Math.floor(Number(event.__REALTIME_TIMESTAMP)/1000);
  if(!Number.isSafeInteger(at)||at<0)throw Error('invalid_journal_sample');
  if(event.PRIORITY==='4')warningEvents++;else errorEvents++;
  // Raw logs may contain credentials, identifiers and hostile instructions.
  // Classify locally; never return a message, process name, host or path.
  const message=typeof event.MESSAGE==='string'?event.MESSAGE.slice(0,16000):'';
  const category=patterns.find(([,pattern])=>pattern.test(message))?.[0]||'other';
  const group=categories.get(category)||{category,count:0,lastObservedAt:0};
  group.count++;group.lastObservedAt=Math.max(group.lastObservedAt,at);categories.set(category,group);
 }
 return {source:'accessible-systemd-journal',coverage:'accessible_entries_only',windowHours:24,
   sampledEvents:rows.length,errorEvents,warningEvents,truncated:rows.length===LIMIT,mutated:false,
   categories:[...categories.values()].sort((a,b)=>b.count-a.count||a.category.localeCompare(b.category))};
}
export async function readMaintenanceLogs({enabled=process.env.REMCP_RUNTIME_MAINTENANCE_LOGS==='1',platform=process.platform,signal,run=exec,exists=existsSync}={}){
 if(!maintenanceLogsAvailable({enabled,platform,exists}))throw Error('journal_unavailable');
 signal?.throwIfAborted();
 const result=await run(JOURNAL,['--no-pager','--since=-24h','--priority=warning','--lines=200','--output=json','--output-fields=MESSAGE,PRIORITY'],{
   shell:false,timeout:10000,maxBuffer:1024*1024,env:{PATH:'/usr/bin:/bin',LC_ALL:'C',LANG:'C'},signal,encoding:'utf8'});
 signal?.throwIfAborted();
 // journalctl can return zero when it cannot read the journal.
 if(typeof result.stderr!=='string'||result.stderr.trim())throw Error('journal_coverage_unavailable');
 return parseMaintenanceJournal(result.stdout);
}
