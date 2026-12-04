import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync} from 'node:fs';
const exec=promisify(execFile),APT='/usr/bin/apt';
const VERSION='[a-zA-Z0-9.+:~_-]{1,160}';
const rowPattern=new RegExp('^([a-z0-9][a-z0-9+.-]{0,127})/[^\\s]+ ('+VERSION+') ([a-z0-9][a-z0-9-]{0,31}) \\[upgradable from: ('+VERSION+')\\]$');
export function aptUpdatesAvailable({enabled=process.env.REMCP_RUNTIME_MAINTENANCE_UPDATES==='1',platform=process.platform,exists=existsSync}={}){
 return enabled===true&&platform==='linux'&&exists(APT);
}
export function parseAptUpdates(stdout){
 if(typeof stdout!=='string'||Buffer.byteLength(stdout)>256*1024)throw Error('invalid_update_inventory');
 const lines=stdout.trim().split(/\r?\n/);
 if(lines.shift()!=='Listing...')throw Error('invalid_update_inventory');
 const updates=[],seen=new Set();
 for(const line of lines){
  if(!line.trim())continue;
  const match=rowPattern.exec(line.trim());
  if(!match)throw Error('invalid_update_inventory');
  const [,name,available,architecture,installed]=match;
  const key=name+':'+architecture;
  if(seen.has(key))throw Error('invalid_update_inventory');
  seen.add(key);
  updates.push({name,installed,available,architecture});
 }
 updates.sort((a,b)=>a.name.localeCompare(b.name)||a.architecture.localeCompare(b.architecture));
 return {source:'local-apt-cache',freshness:'not_verified',mutated:false,count:updates.length,
   truncated:updates.length>100,updates:updates.slice(0,100)};
}
export async function readAptUpdates({enabled=process.env.REMCP_RUNTIME_MAINTENANCE_UPDATES==='1',platform=process.platform,signal,run=exec,exists=existsSync}={}){
 if(!aptUpdatesAvailable({enabled,platform,exists}))throw Error('update_inventory_unavailable');
 signal?.throwIfAborted();
 const result=await run(APT,['list','--upgradable'],{shell:false,timeout:10000,maxBuffer:256*1024,
   env:{PATH:'/usr/bin:/bin',LC_ALL:'C',LANG:'C'},signal,windowsHide:true,encoding:'utf8'});
 signal?.throwIfAborted();
 return parseAptUpdates(result.stdout);
}
