// Secrets are held by the current OS user: Keychain, Secret Service, or DPAPI.
// Never place a secret in process arguments or fall back to a plaintext file.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {configDir} from './env.mjs';
import {createMacE2eeStore} from './e2ee-keychain.mjs';

const SERVICE='site.remcp.e2ee', LIMIT=128*1024;
const unavailable=()=>new Error('E2EE OS vault unavailable or locked; unlock Keychain/Secret Service, or sign in as the Windows owner.');

// MCP stdio hosts commonly inherit only HOME, PATH and USER. Recover the
// current Linux user's own session bus without contacting another user's bus
// or falling back to a plaintext identity file.
export async function linuxSecretServiceEnvironment({
  environment=process.env,uid=process.getuid?.(),lstat=fs.lstat,
}={}){
  if(!Number.isSafeInteger(uid)||uid<0)throw unavailable();
  const supplied=environment.DBUS_SESSION_BUS_ADDRESS;
  if(supplied){
    // Inherited D-Bus addresses must be owner-validated, not blindly trusted.
    const match=/^unix:path=(\/[^,;\r\n\0]+)(?:,guid=[0-9a-fA-F]{32})?$/.exec(supplied);
    if(!match||path.posix.normalize(match[1])!==match[1])throw unavailable();
    const bus=match[1],directory=path.posix.dirname(bus);
    try{
      const [dirStat,busStat]=await Promise.all([lstat(directory),lstat(bus)]);
      // dbus-run-session can bind an owner-owned socket in root's sticky /tmp.
      const privateOwner=dirStat.uid===uid&&(dirStat.mode&0o077)===0;
      const stickyRoot=dirStat.uid===0&&(dirStat.mode&0o1000)!==0&&
        (dirStat.mode&0o002)!==0;
      if(!dirStat.isDirectory()||dirStat.isSymbolicLink()||
          (!privateOwner&&!stickyRoot)||!busStat.isSocket()||
          busStat.isSymbolicLink()||busStat.uid!==uid)throw unavailable();
    }catch{throw unavailable();}
    return environment;
  }
  const directory=environment.XDG_RUNTIME_DIR||'/run/user/'+uid;
  if(!path.posix.isAbsolute(directory))throw unavailable();
  const bus=path.posix.join(directory,'bus');
  try{
    const [dirStat,busStat]=await Promise.all([lstat(directory),lstat(bus)]);
    if(!dirStat.isDirectory()||dirStat.isSymbolicLink()||dirStat.uid!==uid||
        (dirStat.mode&0o077)!==0||!busStat.isSocket()||busStat.isSymbolicLink()||
        busStat.uid!==uid)throw unavailable();
  }catch{throw unavailable();}
  return {...environment,XDG_RUNTIME_DIR:directory,
    DBUS_SESSION_BUS_ADDRESS:'unix:path='+bus};
}
function run(command,args,input='',options={}) {
  return new Promise((resolve,reject)=>{
    const {captureStderr=false,...spawnOptions}=options;
    const child=spawn(command,args,{stdio:['pipe','pipe','pipe'],windowsHide:true,...spawnOptions});
    let output='',stderr='',size=0,settled=false;
    const timer=setTimeout(()=>{child.kill();finish(unavailable());},15000);
    function finish(error,value){if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(value);}
    child.on('error',()=>finish(unavailable()));
    child.stdin.on('error',()=>{});
    child.stdout.on('data',chunk=>{
      size+=chunk.length;if(size>LIMIT){child.kill();finish(unavailable());}
      else output+=chunk;
    });
    // security(1) prompts may contain diagnostic output; never forward it or
    // child input to logs, errors, telemetry, or the remote runtime. Only the
    // fixed lock classification below reads a bounded stderr buffer.
    if(captureStderr){
      child.stderr.on('data',chunk=>{if(stderr.length<4096)stderr+=chunk.toString('utf8').slice(0,4096-stderr.length);});
    }else child.stderr.resume();
    child.on('close',code=>finish(null,{code,output,stderr}));
    child.stdin.end(input);
  });
}
// libsecret exits 1 with no stdout for both "not found" and a locked login
// keyring. An empty lookup alone cannot establish that the identity is absent.
const VAULT_LOCKED=/cannot get secret of a locked object|locked collection|is locked/i;
export function vaultLookupVerdict({code,output,stderr}={}){
  if(code===0&&typeof output==='string'&&output.length>0)return 'found';
  if(VAULT_LOCKED.test(String(stderr||'')))return 'locked';
  if(code===1&&!output&&!String(stderr||'').trim())return 'missing';
  return 'unavailable';
}
// A second probe can time out while the desktop waits for an owner prompt.
// Only an uneventful search may confirm absence, never an ambiguous failure.
export function vaultProbeConfirmsAbsence(probe){
  if(!probe||String(probe.stderr||'').trim())return false;
  // gdbus prints (unlocked object paths, locked object paths). Accept only
  // two empty arrays. Never log item paths, diagnostics or command output.
  return probe.code===0&&typeof probe.output==='string'&&
    /^\(\s*@ao\s+\[\]\s*,\s*@ao\s+\[\]\s*\)$/.test(probe.output.trim());
}
export function vaultStderrReportsLock(stderr){
  return VAULT_LOCKED.test(String(stderr||''));
}
const dpapiScript=`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Security
try {
 $r=[Console]::In.ReadToEnd()|ConvertFrom-Json
 $entropy=[Text.Encoding]::UTF8.GetBytes('site.remcp.e2ee:'+ $r.account)
 if ($r.operation -eq 'seal') {
  $raw=[Text.Encoding]::UTF8.GetBytes($r.value)
  $sealed=[Security.Cryptography.ProtectedData]::Protect($raw,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write([Convert]::ToBase64String($sealed))
 } elseif ($r.operation -eq 'open') {
  $raw=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($r.ciphertext),$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write([Text.Encoding]::UTF8.GetString($raw))
 } else {exit 1}
} catch {exit 1}
`;
async function dpapi(request) {
  const root=process.env.SystemRoot||'C:\\Windows';
  const result=await run(path.win32.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-Command',dpapiScript],JSON.stringify(request));
  if(result.code!==0||!result.output)throw unavailable();return result.output;
}
// Only authorization metadata is retained. Ciphertext is re-read from an
// independently opened bounded file at every lookup, never a TTL/stat cache.
// This is not a monotonic rollback counter or a same-user sandbox.
function windowsAuthorizationReader({directory,file,account}){
  let cached=null,tail=Promise.resolve();
  const stamp=s=>[s.dev,s.ino,s.birthtimeNs,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');
  const directoryStamp=async()=>{
    const s=await fs.lstat(directory,{bigint:true});
    if(!s.isDirectory()||s.isSymbolicLink())throw unavailable();
    return JSON.stringify([await fs.realpath(directory),String(s.dev),String(s.ino),String(s.birthtimeNs)]);
  };
  const snapshot=async()=>{
    const dir=await directoryStamp(),before=await fs.lstat(file,{bigint:true});
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.size<1n||before.size>BigInt(LIMIT))throw unavailable();
    const h=await fs.open(file,'r');try{
      const first=await h.stat({bigint:true});if(stamp(first)!==stamp(before))throw unavailable();
      const bytes=Buffer.alloc(Number(first.size)+1);let n=0;
      while(n<bytes.length){const part=await h.read(bytes,n,bytes.length-n,n);if(!part.bytesRead)break;n+=part.bytesRead;}
      if(n!==Number(first.size)||stamp(await h.stat({bigint:true}))!==stamp(first)||stamp(await fs.lstat(file,{bigint:true}))!==stamp(first)||await directoryStamp()!==dir)throw unavailable();
      const cipher=bytes.subarray(0,n).toString('utf8');
      if(/[^A-Za-z0-9+/=]/.test(cipher)||Buffer.from(cipher,'base64').toString('base64')!==cipher)throw unavailable();
      return {cipher,dir};
    }finally{await h.close();}
  };
  const matches=(a,b)=>a?.cipher===b.cipher&&a.dir===b.dir;
  const project=projectWindowsVaultRecord;
  return ()=>{
    const job=tail.then(async()=>{try{
      const first=await snapshot();
      const metadata=matches(cached,first)?cached.metadata:project(JSON.parse(await dpapi({operation:'open',account,ciphertext:first.cipher})));
      if(!matches(first,await snapshot()))throw unavailable();
      cached={...first,metadata};return structuredClone(metadata);
    }catch(error){cached=null;if(error.code==='ENOENT')return null;throw unavailable();}});
    tail=job.catch(()=>{});return job;
  };
}
// Authorization metadata only: desktop scope and grant identifiers must stay
// fail-closed when a stored record is malformed. Never carry private keys.
export function projectWindowsVaultRecord(r){
  if(!r||typeof r.deviceId!=='string'||typeof r.pairing!=='string'||typeof r.identity?.publicKey!=='string'||!Array.isArray(r.peers)||r.peers.length>32)throw unavailable();
  const peers=r.peers.map(p=>{
    if(!p||typeof p.fingerprint!=='string'||typeof p.publicKey!=='string'||typeof p.mode!=='string')throw unavailable();
    const desktopScope=p.desktopScope===undefined?undefined:
      p.desktopScope!==null&&typeof p.desktopScope==='object'&&!Array.isArray(p.desktopScope)&&
      Object.keys(p.desktopScope).sort().join(',')==='clipboard,input'&&
      typeof p.desktopScope.input==='boolean'&&typeof p.desktopScope.clipboard==='boolean'
        ?{input:p.desktopScope.input,clipboard:p.desktopScope.clipboard}:null;
    return {fingerprint:p.fingerprint,publicKey:p.publicKey,mode:p.mode,
      ...(p.tools===undefined?{}:{tools:Array.isArray(p.tools)?p.tools.map(t=>typeof t==='string'?t:null):null}),
      ...(desktopScope===undefined?{}:{desktopScope}),
      ...(p.peerGrantId===undefined?{}:{peerGrantId:typeof p.peerGrantId==='string'?p.peerGrantId:null}),
      ...(typeof p.fileRoot==='string'?{fileRoot:p.fileRoot}:{}),
      ...(typeof p.fileRootIdentity==='string'?{fileRootIdentity:p.fileRootIdentity}:{}),
      ...(typeof p.fileGrantId==='string'?{fileGrantId:p.fileGrantId}:{}),
      ...(typeof p.label==='string'?{label:p.label}:{})};
  });
  if(new Set(peers.map(p=>p.fingerprint)).size!==peers.length)throw unavailable();
  return {deviceId:r.deviceId,pairing:r.pairing,identity:{publicKey:r.identity.publicKey},peers};
}
export function createE2eeVault({directory=configDir,profile='device'}={}) {
  if(!['device','client','device-trust'].includes(profile))throw new Error('Invalid E2EE vault profile');
  const account=createHash('sha256').update(path.resolve(directory)+':'+profile).digest('hex');
  const file=path.join(directory,'e2ee-'+profile+'.dpapi');
  if(process.platform==='darwin')return createMacE2eeStore({run,service:SERVICE,account,directory,profile,unavailable});
  async function secretTool() {
    for(const executable of ['/usr/bin/secret-tool',path.join(os.homedir(),'.local','bin','secret-tool')]){
      try{
        const stat=await fs.lstat(executable);
        if(stat.isFile()&&!stat.isSymbolicLink()&&(stat.mode&0o022)===0&&
            [0,process.getuid()].includes(stat.uid))return executable;
      }catch{/* Try the fixed owner-local installation location next. */}
    }
    throw unavailable();
  }
  async function read() {
    let result;
    if(process.platform==='linux'){
      const executable=await secretTool(),environment=await linuxSecretServiceEnvironment();
      result=await run(executable,['lookup','service',SERVICE,'account',account],
        '',{env:environment,captureStderr:true});
      const verdict=vaultLookupVerdict(result);
      if(verdict==='missing'){
        // libsecret search may silently skip locked items. SearchItems returns
        // both sets of paths without unlocking or retrieving any other secrets.
        // SERVICE is constant and account is the profile's SHA-256 hex digest.
        const probe=await run('/usr/bin/gdbus',['call','--session',
          '--dest','org.freedesktop.secrets','--object-path','/org/freedesktop/secrets',
          '--method','org.freedesktop.Secret.Service.SearchItems',
          JSON.stringify({service:SERVICE,account})],'',{env:environment,captureStderr:true});
        if(!vaultProbeConfirmsAbsence(probe))throw unavailable();
        return null;
      }
      if(verdict!=='found')throw unavailable();
    } else if(process.platform==='win32'){
      let ciphertext;
      try {
        const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>LIMIT)throw unavailable();
        ciphertext=await fs.readFile(file,'utf8');
      }catch(error){if(error.code==='ENOENT')return null;throw error;}
      return JSON.parse(await dpapi({operation:'open',account,ciphertext}));
    } else throw unavailable();
    if(result.code!==0||!result.output)throw unavailable();
    try{return JSON.parse(result.output.trim());}catch{throw unavailable();}
  }
  async function write(value) {
    const text=JSON.stringify(value);
    if(!text||Buffer.byteLength(text)>48*1024)throw new Error('E2EE vault record too large');
    let result;
    if(process.platform==='linux'){
      result=await run(await secretTool(),['store','--label=ReMCP '+
        (profile==='device-trust'?'device trust':'E2EE '+profile),
        'service',SERVICE,'account',account],
        text+'\n',{env:await linuxSecretServiceEnvironment()});
    }else if(process.platform==='win32'){
      const ciphertext=await dpapi({operation:'seal',account,value:text});
      await fs.mkdir(directory,{recursive:true,mode:0o700});
      const stat=await fs.lstat(directory);
      if(!stat.isDirectory()||stat.isSymbolicLink())throw unavailable();
      const temporary=file+'.'+randomUUID()+'.tmp';
      try {
        await fs.writeFile(temporary,ciphertext,{mode:0o600,flag:'wx'});
        await fs.rename(temporary,file);
      }finally{await fs.rm(temporary,{force:true});}
      return;
    }else throw unavailable();
    if(result.code!==0)throw unavailable();
    // An unavailable/locked wallet must not appear initialized successfully.
    const saved=await read();
    if(JSON.stringify(saved)!==text)throw unavailable();
  }
  async function remove() {
    let result;
    if(process.platform==='linux')result=await run(await secretTool(),['clear','service',SERVICE,'account',account],
      '',{env:await linuxSecretServiceEnvironment()});
    else if(process.platform==='win32'){await fs.rm(file,{force:true});return;}
    else throw unavailable();
    if(result.code!==0&&result.code!==44&&result.code!==1)throw unavailable();
  }
  return {read,write,remove,...(process.platform==='win32'&&profile==='device'?{readAuthorization:windowsAuthorizationReader({directory,file,account})}:{})};
}
