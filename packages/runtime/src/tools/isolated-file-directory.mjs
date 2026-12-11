// One-level typed directory listings for the private Linux file worker.
// Names are untrusted filesystem data; never infer type from formatted text.
import {opendir,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {resolveSafePath,text,throwIfCancelled,fail} from '../util.mjs';
import {openDirectoryPath,assertIsolatedDescriptor} from './files-secure-paths.mjs';
import {validIsolatedName as safeName,validIsolatedPath} from './isolated-file-path.mjs';

const MAX_ENTRIES=256,MAX_SCANNED=1024,MAX_BYTES=96*1024;
const PAGE_SIZE=15,PAGE_SCAN_LIMIT=4096;
const identity=info=>[info.dev,info.ino,info.birthtimeNs,info.mtimeNs,info.ctimeNs].map(String).join(":");
async function entryInfo(directory,entry){
 if(entry.isSymbolicLink())return {kind:'link'};
 if(entry.isDirectory())return {kind:'dir'};
 if(!entry.isFile())return {kind:'special'};
 // Advisory row classification. Actual operations recheck their opened descriptor.
 const info=await lstat(join(directory.anchor,entry.name)).catch(()=>null);
 return info?.isFile()&&info.nlink===1?{kind:'file',size:info.size}:{kind:'special'};
}
export async function isolatedFileDirectory(args,{signal}={}){
 if((args.format!==undefined&&!['json','json-page'].includes(args.format))||(args.depth!==undefined&&args.depth!==1)||args.pattern!==undefined||
  (args.cursor!==undefined&&(args.format!=='json-page'||typeof args.cursor!=='string'||!/^[a-f0-9]{64}:(?:0|[1-9][0-9]{0,3})$/.test(args.cursor))))
  fail('Invalid isolated directory request');
 throwIfCancelled(signal);
 const path=await resolveSafePath(args.path);
 if(path!==args.path||!validIsolatedPath(args.path))fail('Isolated file path must match exactly');
 const directory=await openDirectoryPath(path);
 try{
  const binding=await assertIsolatedDescriptor(path,directory.handle);
  if(args.format==='json-page')return await pagedDirectory(directory,path,args.cursor,signal,binding);
  const legacy=args.format===undefined;
  const result={version:1,path,entries:[],omitted:0,truncated:false};
  const sizes=new Map();
  const stream=await opendir(directory.anchor);
  let scanned=0,bytes=Buffer.byteLength(JSON.stringify(result),'utf8')+64;
  for await(const entry of stream){
   throwIfCancelled(signal);
   if(++scanned>MAX_SCANNED||result.entries.length>=MAX_ENTRIES){result.truncated=true;break;}
   if(!safeName(entry.name)){result.omitted++;continue;}
   const {kind,size}=await entryInfo(directory,entry);
   const row={name:entry.name,kind};
   if(legacy&&kind==='file')sizes.set(entry.name,size);
   bytes+=Buffer.byteLength(JSON.stringify(row),'utf8')+1;
   if(bytes>MAX_BYTES){result.truncated=true;break;}
   result.entries.push(row);
  }
  throwIfCancelled(signal);
  await assertIsolatedDescriptor(path,directory.handle,binding);
  throwIfCancelled(signal);
  result.entries.sort((a,b)=>Number(b.kind==='dir')-Number(a.kind==='dir')||a.name.localeCompare(b.name));
  if(legacy){
   const labels={dir:'DIR',file:'FILE',link:'LINK',special:'DENIED'};
   const rows=result.entries.map(({name,kind})=>'['+labels[kind]+'] '+name+
    (kind==='file'?' ('+sizes.get(name)+' bytes)':''));
   if(result.omitted)rows.push(result.omitted+' entries with ambiguous names were omitted');
   if(result.truncated)rows.push('… directory listing truncated; use encrypted directory pages');
   return text(path+'\n'+(rows.join('\n')||'(empty)'));
  }
  return text(JSON.stringify(result));
 }finally{await directory.close();}
}

// A cursor is a commitment to a bounded, freshly scanned descriptor, not
// authorization or stored server state. Directory mutations invalidate it.
async function pagedDirectory(directory,path,cursor,signal,binding){
 const before=identity(await directory.handle.stat({bigint:true}));
 const entries=[];let omitted=0,truncated=false,scanned=0;
 const stream=await opendir(directory.anchor);
 for await(const entry of stream){
  throwIfCancelled(signal);
  if(++scanned>PAGE_SCAN_LIMIT){truncated=true;break;}
  if(!safeName(entry.name)){omitted++;continue;}
  const {kind}=await entryInfo(directory,entry);
  entries.push({name:entry.name,kind});
 }
 throwIfCancelled(signal);
 const after=identity(await directory.handle.stat({bigint:true}));
 if(before!==after)fail('Directory changed during listing; refresh from first page');
 const reopened=await openDirectoryPath(path);
 try{
  if(after!==identity(await reopened.handle.stat({bigint:true})))fail('Directory changed during listing; refresh from first page');
 }finally{await reopened.close();}
 entries.sort((a,b)=>Number(b.kind==='dir')-Number(a.kind==='dir')||(a.name<b.name?-1:a.name>b.name?1:0));
 if(new Set(entries.map(entry=>entry.name)).size!==entries.length)fail('Ambiguous directory listing');
 const snapshot=createHash('sha256').update(JSON.stringify(['remcp-dir-page-v2',path,after,entries,omitted,truncated])).digest('hex');
 const offset=cursor===undefined?0:Number(cursor.split(':')[1]);
 if(cursor!==undefined&&(cursor!==snapshot+':'+offset||offset%PAGE_SIZE!==0||offset>=entries.length))
  fail('Directory changed or cursor is invalid; refresh from first page');
 const result={version:2,path,entries:entries.slice(offset,offset+PAGE_SIZE),omitted,truncated,total:entries.length,offset,
  snapshot,previousCursor:offset>0?snapshot+':'+(offset-PAGE_SIZE):null,
  nextCursor:offset+PAGE_SIZE<entries.length?snapshot+':'+(offset+PAGE_SIZE):null};
 throwIfCancelled(signal);
 await assertIsolatedDescriptor(path,directory.handle,binding);
 throwIfCancelled(signal);
 const encoded=JSON.stringify(result);
 if(Buffer.byteLength(encoded,'utf8')>MAX_BYTES)fail('Directory page exceeded response limit');
 return text(encoded);
}
