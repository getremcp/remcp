import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync} from 'node:fs';
import {readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
const exec=promisify(execFile),APT='/usr/bin/apt';
const ARCHIVES='/var/cache/apt/archives',PARTIAL=join(ARCHIVES,'partial');
const VERSION='[a-zA-Z0-9.+:~_%-]{1,200}',SUITE='[a-z0-9][a-z0-9+.-]{0,63}';
const rowPattern=new RegExp('^([a-z0-9][a-z0-9+.-]{0,127})/('+SUITE+'(?:,'+SUITE+')*) ('+VERSION+') ([a-z0-9][a-z0-9-]{0,31}) \\[upgradable from: ('+VERSION+')\\]$');
const MAX_ROWS=200,MAX_CACHE_ENTRIES=5000,MAX_OUTPUT=1024*1024;
export function aptUpdatesAvailable({enabled,platform=process.platform,exists=existsSync,env=process.env}={}){
 const allowed=enabled===undefined?platform==='linux'&&env.REMCP_RUNTIME_MAINTENANCE_UPDATES!=='0':enabled===true;
 return allowed&&platform==='linux'&&exists(APT);
}
export function parseAptUpdates(stdout,{cache=null}={}){
 if(typeof stdout!=='string'||Buffer.byteLength(stdout)>MAX_OUTPUT)throw Error('invalid_update_inventory');
 const lines=stdout.trim().split(/\r?\n/);
 if(lines.shift()!=='Listing...')throw Error('invalid_update_inventory');
 const cached=new Set((cache?.index??[]).map(entry=>entry.name+'\0'+entry.version+'\0'+entry.architecture));
 const updates=[],seen=new Set();
 for(const line of lines){
  if(!line.trim())continue;
  const match=rowPattern.exec(line.trim());
  if(!match)throw Error('invalid_update_inventory');
  const [,name,suiteList,available,architecture,installed]=match;
  const key=name+':'+architecture;
  if(seen.has(key))throw Error('invalid_update_inventory');
  seen.add(key);
  const suites=suiteList.split(',');
  updates.push({name,installed,available,architecture,suites,
   security:suites.some(suite=>/-security$/.test(suite)),
   cached:cached.has(name+'\0'+available+'\0'+architecture)||cached.has(name+'\0'+available+'\0all')});
 }
 updates.sort((a,b)=>a.name.localeCompare(b.name)||a.architecture.localeCompare(b.architecture));
 return {source:'local-apt-cache',freshness:'not_verified',mutated:false,count:updates.length,
   truncated:updates.length>MAX_ROWS,updates:updates.slice(0,MAX_ROWS),
   cache:cache??{path:ARCHIVES,accessible:false,reason:'not_inspected',cachedCount:null,cachedBytes:null,
    partialCount:null,partialBytes:null,truncated:false}};
}
function debFilename(name){
 const match=/^(.+)_([^_]+)_([a-z0-9-]+)\.deb$/.exec(name);
 if(!match)return null;
 try{return {name:decodeURIComponent(match[1]),version:decodeURIComponent(match[2]),architecture:match[3]};}
 catch{return null}
}
export async function inspectAptCache({root=ARCHIVES,partialRoot=PARTIAL,readdirFn=readdir,statFn=stat}={}){
 try{
  const entries=await readdirFn(root,{withFileTypes:true});
  let cachedCount=0,cachedBytes=0,entriesSeen=0,truncated=false;
  const index=[];
  for(const entry of entries){
   if(!entry.isFile()||!entry.name.endsWith('.deb'))continue;
   entriesSeen++;
   if(entriesSeen>MAX_CACHE_ENTRIES){truncated=true;break;}
   const info=await statFn(join(root,entry.name));
   if(!info.isFile())continue;
   cachedCount++;cachedBytes+=info.size;
   const parsed=debFilename(entry.name);
   if(parsed&&index.length<MAX_CACHE_ENTRIES)index.push(parsed);
  }
  let partialCount=0,partialBytes=0;
  try{
   for(const entry of await readdirFn(partialRoot,{withFileTypes:true})){
    if(!entry.isFile())continue;
    const info=await statFn(join(partialRoot,entry.name));
    if(info.isFile()){partialCount++;partialBytes+=info.size;}
   }
  }catch{}
  index.sort((a,b)=>a.name.localeCompare(b.name)||a.version.localeCompare(b.version)||a.architecture.localeCompare(b.architecture));
  return {path:root,accessible:true,reason:null,cachedCount,cachedBytes,partialCount,partialBytes,truncated,index};
 }catch{
  return {path:root,accessible:false,reason:'cache_unavailable',cachedCount:null,cachedBytes:null,
   partialCount:null,partialBytes:null,truncated:false,index:[]};
 }
}
export async function readAptUpdates({enabled,platform=process.platform,signal,run=exec,exists=existsSync,env=process.env,cache={}}={}){
 if(!aptUpdatesAvailable({enabled,platform,exists,env}))throw Error('update_inventory_unavailable');
 signal?.throwIfAborted();
 const [result,archive]=await Promise.all([
  run(APT,['list','--upgradable'],{shell:false,timeout:15000,maxBuffer:MAX_OUTPUT,
   env:{PATH:'/usr/bin:/bin',LC_ALL:'C',LANG:'C'},signal,windowsHide:true,encoding:'utf8'}),
  inspectAptCache(cache),
 ]);
 signal?.throwIfAborted();
 return parseAptUpdates(result.stdout,{cache:archive});
}
