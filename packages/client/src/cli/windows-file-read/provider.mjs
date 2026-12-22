// Source-only native Windows file reader. Not registered in the ordinary runtime.
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {openSync,fstatSync,readSync,closeSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {e2eeFingerprint} from '../../agent-e2ee-crypto.mjs';
import {WINDOWS_FILE_MODE,WINDOWS_FILE_TOOLS,WINDOWS_FILE_MAX,WINDOWS_FILE_CHUNK,WINDOWS_FILE_LIST_MAX_ENTRIES,WINDOWS_FILE_LIST_MAX_SCANNED,exact,validDigest,validGrantId,validComponent as component,relativeValid,rootValid} from './contract.mjs';

const sourceHash='7c9e8d8d0dc88af1199a6401077a6496627eeeafe25334d742962d64ebcaa42a';
const MAX=WINDOWS_FILE_MAX,CHUNK=WINDOWS_FILE_CHUNK;
const deny=()=>{throw Error('windows_file_scope_refused');};
const digest=b=>createHash('sha256').update(b).digest('hex');
export {relativeValid};
const names=WINDOWS_FILE_TOOLS;
const catalog=Object.freeze(names.map(name=>Object.freeze({name,description:'Confined Windows read-only file operation',inputSchema:{type:'object'},annotations:{readOnlyHint:true}})));
export function validateWindowsFileRequest(params){
 if(!exact(params,'arguments,name')||!names.includes(params.name))deny();
 const a=params.arguments;
 if(params.name==='windows_file_list'){
  if(!exact(a,'relative')||!relativeValid(a.relative,true))deny();
 }else{
  if(!exact(a,'relative,offset,length,expectedSha256')||!relativeValid(a.relative)||!Number.isSafeInteger(a.offset)||a.offset<0||a.offset>MAX||!Number.isSafeInteger(a.length)||a.length<1||a.length>CHUNK||!(a.offset===0&&a.expectedSha256===null||validDigest(a.expectedSha256)))deny();
 }
 return a;
}
const script=String.raw`$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false,$true)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false,$true)
try {
 $init=[Console]::ReadLine()|ConvertFrom-Json
 $src=[Convert]::FromBase64String($init.source)
 $h=[Security.Cryptography.SHA256]::Create();try{$sha=([BitConverter]::ToString($h.ComputeHash($src))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}
 if($sha -cne '7c9e8d8d0dc88af1199a6401077a6496627eeeafe25334d742962d64ebcaa42a'){throw 'integrity'}
 Add-Type -TypeDefinition ([Text.UTF8Encoding]::new($false,$true).GetString($src)) -Language CSharp -ErrorAction Stop
 [Console]::WriteLine('{"ready":true}')
 while($null -ne ($line=[Console]::ReadLine())) {
  try {
  $q=$line|ConvertFrom-Json
  switch -CaseSensitive ($q.op) {
  'capture' {$out=@{identity=[RM_ConfinedRead]::Capture($q.root)}}
  'list' {$r=[RM_ConfinedRead]::ListApproved($q.root,$q.proof,$q.relative);$entries=@(foreach($e in $r.Entries){@{name=$e.Name;kind=$e.Kind;size=$e.Size}});$out=@{entries=$entries;truncated=$r.Truncated;omitted=$r.Omitted}}
  'read' {$r=[RM_ConfinedRead]::ReadApproved($q.root,$q.proof,$q.relative);try{if(($null -ne $q.expectedSha256 -and $r.Sha256 -cne $q.expectedSha256) -or $q.offset -gt $r.Content.Length){throw 'changed'};$n=[Math]::Min([int]$q.length,$r.Content.Length-[int]$q.offset);$out=@{data=[Convert]::ToBase64String($r.Content,[int]$q.offset,$n);size=$r.Content.Length;sha256=$r.Sha256;offset=$q.offset;length=$n;complete=($q.offset+$n -eq $r.Content.Length)}}finally{[Array]::Clear($r.Content,0,$r.Content.Length)}}
  default {throw 'invalid operation'}
 }
  [Console]::WriteLine((@{id=$q.id;result=$out}|ConvertTo-Json -Compress -Depth 8))
  } catch { [Console]::WriteLine((@{id=$q.id;error='windows_file_scope_refused'}|ConvertTo-Json -Compress)) }
 }
} catch {exit 1 }`;
// One pinned helper per endpoint, bounded serialized line protocol. No request
// data in argv. A malformed response, timeout, or cancellation kills the helper.
// Never automatically restart a failed helper or fall back to another transport.
const packagedSource=fileURLToPath(new URL('./ConfinedRead.cs',import.meta.url));
export function verifyPackagedWindowsSource(){
 const fd=openSync(packagedSource,'r');try{
  const stat=fstatSync(fd);if(!stat.isFile()||stat.size<1||stat.size>65536)deny();
  const source=Buffer.alloc(stat.size+1);let n=0;
  while(n<source.length){const got=readSync(fd,source,n,source.length-n,n);if(!got)break;n+=got;}
  const bytes=source.subarray(0,n);if(n!==stat.size||digest(bytes)!==sourceHash)deny();return bytes;
 }finally{closeSync(fd);}
}
function makeNative(){
 if(process.platform!=='win32'||process.arch!=='x64')deny();
 const source=verifyPackagedWindowsSource();
 const exe=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const encoded=Buffer.from(script,'utf16le').toString('base64');
 const child=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{stdio:['pipe','pipe','ignore'],shell:false,windowsHide:true});
 let closed=false,ready=false,serial=0,pending=null,buffer=Buffer.alloc(0),queue=[];
 const error=()=>Error('windows_file_scope_refused');
 const settle=(job,err,value)=>{clearTimeout(job.timer);job.signal?.removeEventListener('abort',job.abort);err?job.reject(err):job.resolve(value);};
 const close=()=>{if(closed)return;closed=true;clearTimeout(startup);if(pending){settle(pending,error());pending=null;}for(const job of queue)settle(job,error());queue=[];buffer=Buffer.alloc(0);child.stdin.destroy();child.kill();};
 const startup=setTimeout(close,25000);startup.unref?.();
 const pump=()=>{if(closed||!ready||pending||!queue.length)return;pending=queue.shift();if(pending.signal?.aborted)return close();child.stdin.write(pending.body+'\n',err=>{if(err)close();});};
 child.on('error',close);child.on('close',close);child.stdin.on('error',close);child.stdout.on('error',close);
 child.stdout.on('data',chunk=>{
  if(closed)return;buffer=Buffer.concat([buffer,chunk]);if(buffer.length>512*1024)return close();
  let pos;while((pos=buffer.indexOf(10))>=0){
   const line=buffer.subarray(0,pos);buffer=buffer.subarray(pos+1);
   let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(line));}catch{return close();}
   if(!ready){if(!exact(value,'ready')||value.ready!==true)return close();ready=true;clearTimeout(startup);pump();continue;}
   if(!pending||value?.id!==pending.id||!(exact(value,'id,result')||exact(value,'id,error')))return close();
   const job=pending;pending=null;
   if(Object.hasOwn(value,'error'))settle(job,error());else settle(job,null,value.result);
   pump();
  }
 });
 child.stdin.write(JSON.stringify({source:source.toString('base64')})+'\n',err=>{if(err)close();});
 const invoke=(query,signal)=>{
  if(closed||queue.length>=4||signal?.aborted)return Promise.reject(error());
  const id=++serial,body=JSON.stringify({...query,id});if(Buffer.byteLength(body)>100000)return Promise.reject(error());
  return new Promise((resolve,reject)=>{
   const job={id,body,signal,resolve,reject,abort:close,timer:setTimeout(close,25000)};job.timer.unref?.();
   queue.push(job);signal?.addEventListener('abort',job.abort,{once:true});if(signal?.aborted)return close();pump();
  });
 };
 return Object.assign(invoke,{close});
}
export function verifyList(r){
 if(!exact(r,'entries,truncated,omitted')||!Array.isArray(r.entries)||r.entries.length>WINDOWS_FILE_LIST_MAX_ENTRIES||typeof r.truncated!=='boolean'||!Number.isSafeInteger(r.omitted)||r.omitted<0||r.omitted>WINDOWS_FILE_LIST_MAX_SCANNED||r.entries.length+r.omitted>WINDOWS_FILE_LIST_MAX_SCANNED)deny();
 const seen=new Set();for(const e of r.entries){if(!exact(e,'name,kind,size')||!component(e.name)||seen.has(e.name.toLowerCase())||!(e.kind==='directory'&&e.size===null||e.kind==='file'&&Number.isSafeInteger(e.size)&&e.size>=0))deny();seen.add(e.name.toLowerCase());}return r;
}
export function verifyRead(r,a){
 if(!exact(r,'data,size,sha256,offset,length,complete')||!Number.isSafeInteger(r.size)||r.size<0||r.size>MAX||a.offset>r.size||r.offset!==a.offset||!Number.isSafeInteger(r.length)||r.length<0||r.length!==Math.min(a.length,r.size-a.offset)||typeof r.complete!=='boolean'||r.complete!==(r.offset+r.length===r.size)||!validDigest(r.sha256)||a.expectedSha256!==null&&r.sha256!==a.expectedSha256||typeof r.data!=='string'||r.data.length!==4*Math.ceil(r.length/3)||r.data.length>Math.ceil(CHUNK/3)*4)deny();
 const b=Buffer.from(r.data,'base64');if(b.length!==r.length||b.toString('base64')!==r.data)deny();if(r.offset===0&&r.complete&&digest(b)!==r.sha256)deny();return r;
}
// Native capture is a root proof, not an approval or a grant.
export async function captureWindowsRoot(root){
 if(!rootValid(root))deny();
 const native=makeNative();try{const result=await native({op:'capture',root});
 if(!exact(result,'identity')||!validDigest(result.identity))deny();return result.identity;}finally{native.close();}
}
export async function createScopedWindowsFileAccess({root,approvedFingerprint,clientPublicKey,expectedRootIdentity,expectedGrantId,assertAuthority}){
 if(!rootValid(root)||!validDigest(approvedFingerprint)||typeof clientPublicKey!=='string'||
   expectedRootIdentity!==undefined&&!validDigest(expectedRootIdentity)||
   expectedGrantId!==undefined&&!validGrantId(expectedGrantId)||
   await e2eeFingerprint(clientPublicKey)!==approvedFingerprint)deny();
 await assertAuthority?.();
 const native=makeNative(),lifetime=new AbortController();
 let initial;try{initial=await native({op:'capture',root},lifetime.signal);if(!exact(initial,'identity')||!validDigest(initial.identity))deny();
 if(expectedRootIdentity!==undefined&&initial.identity!==expectedRootIdentity)deny();
 await assertAuthority?.();}catch(e){native.close();throw e;}
 const proof=initial.identity,grantId=expectedGrantId??randomUUID();let revoked=false;
 const peer=Object.freeze({fingerprint:approvedFingerprint,publicKey:clientPublicKey,mode:WINDOWS_FILE_MODE,tools:names,fileRoot:root,fileRootIdentity:proof,fileGrantId:grantId});
 const scope=Object.freeze({mode:WINDOWS_FILE_MODE,version:1,root,grantId});
 const adapter=Object.freeze({listTools:async()=>({tools:catalog,windowsFileScope:scope}),callTool:async(params,options)=>{
  if(revoked)deny();await assertAuthority?.();if(revoked)deny();const a=validateWindowsFileRequest(params),signal=AbortSignal.any([lifetime.signal,options.signal]);
  const request=params.name==='windows_file_list'?{op:'list',relative:a.relative}:{op:'read',...a};
  const result=await native({...request,root,proof},signal);signal.throwIfAborted();if(revoked)deny();
  return {content:[{type:'text',text:JSON.stringify({...((params.name==='windows_file_list')?verifyList(result):verifyRead(result,a)),relative:a.relative,grantId})}]};
 }});
 const access=Object.freeze({
  getRuntimeState:()=>({mcp:adapter,runtimeDown:revoked,callTimeoutMs:55000}),
  assertCurrent:async(candidate,mcp)=>{
   if(revoked||mcp!==adapter||candidate.mode!==WINDOWS_FILE_MODE||candidate.publicKey!==clientPublicKey||candidate.fileGrantId!==grantId||candidate.fileRootIdentity!==proof||candidate.fileRoot!==root||candidate.fingerprint!==approvedFingerprint)deny();
   await assertAuthority?.();if((await native({op:'capture',root},lifetime.signal)).identity!==proof||revoked)deny();return true;
  }
 });
 const close=()=>{if(!revoked){revoked=true;lifetime.abort();native.close();}};
 return Object.freeze({peer,access,close});
}
// A persisted provider cannot be opened without the separately authorized grant.
export async function openPersistedWindowsFileAccess({identity,deviceId,pairing,authority}){
 if(typeof authority?.load!=='function'||typeof authority?.assertCurrent!=='function')deny();
 const grant=await authority.load();
 if(!grant||!validDigest(grant.rootIdentity)||!validGrantId(grant.grantId)||!validDigest(pairing)||grant.pairing!==pairing||grant.deviceId!==deviceId||grant.deviceFingerprint!==identity.fingerprint||await e2eeFingerprint(identity.publicKey)!==grant.deviceFingerprint)deny();
 const provider=await createScopedWindowsFileAccess({root:grant.root,approvedFingerprint:grant.clientFingerprint,clientPublicKey:grant.clientPublicKey,expectedRootIdentity:grant.rootIdentity,expectedGrantId:grant.grantId,assertAuthority:()=>authority.assertCurrent(grant)});
 return Object.freeze({...provider,pairing,deviceFingerprint:identity.fingerprint});
}
