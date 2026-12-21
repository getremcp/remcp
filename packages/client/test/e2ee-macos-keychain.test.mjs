import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createMacE2eeStore} from '../src/cli/e2ee-keychain.mjs';
import {createE2eeVault} from '../src/cli/e2ee-vault.mjs';

const macVaultTest=process.platform==='win32'?test.skip:test;
const unavailable=()=>new Error('vault unavailable');
async function fixture(t,{duplicate=false,findCode=null,storeCode=0,account='a'.repeat(64),service='site.remcp.e2ee',profile='client'}={}){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'remcp-keychain-contract-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const calls=[];let key=null,onFind=null,onDelete=null;
 const run=async(command,args,input='')=>{
  calls.push({command,args,input});
  if(args[0]==='find-generic-password'){
   if(onFind){const hook=onFind;onFind=null;await hook();}
   return findCode!==null?{code:findCode,output:''}:key?{code:0,output:key+'\n'}:{code:44,output:''};
  }
  if(args[0]==='-i'){
   assert.equal(command,'/usr/bin/security');
   const match=input.match(/ -w ([A-Za-z0-9_-]{43})\n$/);
   assert.ok(match,'one explicit wrapping key in stdin, never a getpass request');
   if(duplicate||storeCode===0)key=duplicate?randomBytes(32).toString('base64url'):match[1];
   return {code:duplicate?45:storeCode,output:''};
  }
  if(args[0]==='delete-generic-password'){
   if(onDelete){const hook=onDelete;onDelete=null;await hook();}
   key=null;return {code:0,output:''};
  }
  throw new Error('Unexpected Keychain command');
 };
 const store=createMacE2eeStore({run,account,service,directory,profile,unavailable});
 return {directory,calls,store,get key(){return key;},duringFind(hook){onFind=hook;},duringDelete(hook){onDelete=hook;}};
}

macVaultTest('Mac wrapping key uses a single stdin command with no secret in argv or encrypted file',async t=>{
 const f=await fixture(t),value={marker:'synthetic-data-'.repeat(200)};
 await f.store.write(value);assert.deepEqual(await f.store.read(),value);
 const create=f.calls.find(c=>c.args[0]==='-i');
 assert.deepEqual(create.args,['-i']);
 assert.equal(create.input.split('\n').length,2);
 assert.ok(!f.calls.some(c=>c.args.includes(f.key)));
 assert.ok(!create.input.includes(' -A')&&!create.input.includes(' -U'));
 const disk=await fs.readFile(path.join(f.directory,'e2ee-client.keychain'),'utf8');
 assert.ok(!disk.includes(f.key)&&!disk.includes(value.marker));
 const first=JSON.parse(disk);
 await f.store.write({marker:'updated'});assert.deepEqual(await f.store.read(),{marker:'updated'});
 assert.equal(f.calls.filter(c=>c.args[0]==='-i').length,1,'existing identity is not rotated');
 assert.notEqual(JSON.parse(await fs.readFile(path.join(f.directory,'e2ee-client.keychain'),'utf8')).iv,first.iv);
 await f.store.remove();assert.equal(await f.store.read(),null);
});

macVaultTest('Mac Keychain rejects command injection before any subprocess',async t=>{
 for(const value of ['account; quit','account\nexit','service\rnext','bad\0value','x'.repeat(513)]){
  const f=await fixture(t,{account:value});
  await assert.rejects(f.store.write({marker:'denied'}),/unavailable/);
  assert.equal(f.calls.length,0);
 }
 const f=await fixture(t,{service:'site.remcp.e2ee\nquit'});
 await assert.rejects(f.store.write({marker:'denied'}),/unavailable/);
 assert.equal(f.calls.length,0);
});

macVaultTest('Mac duplicate initializer adopts the existing Keychain key without overwriting it',async t=>{
 const f=await fixture(t,{duplicate:true});await f.store.write({marker:'duplicate'});
 assert.deepEqual(await f.store.read(),{marker:'duplicate'});
 assert.ok(f.calls.every(c=>!c.args.includes('-U')));
});

macVaultTest('Mac locked or failed Keychain never creates a ciphertext or downgrades to a file key',async t=>{
 for(const options of [{findCode:51},{storeCode:53}]){
  const f=await fixture(t,options);await assert.rejects(f.store.write({marker:'denied'}),/unavailable/);
  assert.deepEqual(await fs.readdir(f.directory),[]);
 }
});

macVaultTest('Mac missing key with existing ciphertext refuses a new wrapping key',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.directory,'e2ee-client.keychain'),
  JSON.stringify({version:1,iv:'invalid',tag:'invalid',ciphertext:'preserve'}),{mode:0o600});
 const before=await fs.readFile(path.join(f.directory,'e2ee-client.keychain'),'utf8');
 await assert.rejects(f.store.write({marker:'must-not-replace'}),/unavailable/);
 assert.ok(!f.calls.some(c=>c.args[0]==='-i'));
 assert.equal(await fs.readFile(path.join(f.directory,'e2ee-client.keychain'),'utf8'),before);
});

macVaultTest('Mac vault refuses stale authorization when ciphertext changes while Keychain is read',async t=>{
 const f=await fixture(t),file=path.join(f.directory,'e2ee-client.keychain');
 await f.store.write({peers:[]});const revoked=await fs.readFile(file);
 await f.store.write({peers:['synthetic-owner']});
 f.duringFind(async()=>{await fs.writeFile(file+'.replacement',revoked,{mode:0o600});await fs.rename(file+'.replacement',file);});
 await assert.rejects(f.store.read(),/vault unavailable/);
 assert.deepEqual(await f.store.read(),{peers:[]});
});

macVaultTest('Mac vault refuses a non-private directory before reading any Keychain secret',async t=>{
 const f=await fixture(t);await f.store.write({marker:'synthetic'});
 await fs.chmod(f.directory,0o755);
 const before=f.calls.length;
 await assert.rejects(f.store.read(),/vault unavailable/);
 assert.equal(f.calls.length,before);
});

macVaultTest('Mac vault rejects noncanonical ciphertext encoding',async t=>{
 const f=await fixture(t),file=path.join(f.directory,'e2ee-client.keychain');
 await f.store.write({marker:'synthetic'});
 const saved=JSON.parse(await fs.readFile(file,'utf8'));
 saved.ciphertext+='!';
 await fs.writeFile(file,JSON.stringify(saved),{mode:0o600});
 const before=f.calls.length;
 await assert.rejects(f.store.read(),/vault unavailable/);
 assert.equal(f.calls.length,before);
});

macVaultTest('Mac vault refuses unsafe profile paths and oversized records without overwriting existing bytes',async t=>{
 const f=await fixture(t),file=path.join(f.directory,'e2ee-client.keychain');
 await f.store.write({marker:'synthetic'});
 const original=await fs.readFile(file);
 await assert.rejects(f.store.write({marker:'x'.repeat(49*1024)}),/vault unavailable/);
 assert.deepEqual(await fs.readFile(file),original);
 const unsafe=createMacE2eeStore({run:()=>{throw Error('must not run');},account:'a'.repeat(64),service:'site.remcp.e2ee',
  directory:f.directory,profile:'../outside',unavailable});
 await assert.rejects(unsafe.read(),/vault unavailable/);
});

macVaultTest('Mac vault write refuses changed ciphertext instead of reviving an obsolete authorization',async t=>{
 const f=await fixture(t),file=path.join(f.directory,'e2ee-client.keychain');
 await f.store.write({peers:[]});const revoked=await fs.readFile(file);
 await f.store.write({peers:['synthetic-owner']});
 f.duringFind(async()=>{await fs.writeFile(file+'.replacement',revoked,{mode:0o600});await fs.rename(file+'.replacement',file);});
 await assert.rejects(f.store.write({peers:['obsolete-owner']}),/vault unavailable/);
 assert.deepEqual(await fs.readFile(file),revoked);
 assert.deepEqual(await f.store.read(),{peers:[]});
});

macVaultTest('Mac vault refuses a replaced private directory even with identical ciphertext',async t=>{
 const f=await fixture(t),file=path.join(f.directory,'e2ee-client.keychain'),moved=f.directory+'-moved';
 t.after(()=>fs.rm(moved,{recursive:true,force:true}));
 await f.store.write({peers:['synthetic-owner']});const bytes=await fs.readFile(file);
 f.duringFind(async()=>{
  await fs.rename(f.directory,moved);await fs.mkdir(f.directory,{mode:0o700});
  await fs.writeFile(file,bytes,{mode:0o600});
 });
 await assert.rejects(f.store.read(),/vault unavailable/);
});

macVaultTest('Mac vault rejects hardlinks, symlinks, FIFOs and oversized ciphertext without querying Keychain',async t=>{
 const f=await fixture(t),file=path.join(f.directory,'e2ee-client.keychain'),backup=file+'.backup';
 await f.store.write({marker:'synthetic'});
 await fs.rename(file,backup);
 const before=f.calls.length;
 await fs.link(backup,file);
 await assert.rejects(f.store.read(),/vault unavailable/);
 await fs.unlink(file);await fs.symlink(backup,file);
 await assert.rejects(f.store.read(),/vault unavailable/);
 await fs.unlink(file);
 const fifo=spawnSync('mkfifo',[file],{encoding:'utf8',timeout:2000});
 assert.equal(fifo.status,0);
 await assert.rejects(f.store.read(),/vault unavailable/);
 await fs.unlink(file);await fs.writeFile(file,Buffer.alloc(128*1024+1),{mode:0o600});
 await assert.rejects(f.store.read(),/vault unavailable/);
 assert.equal(f.calls.length,before);
});

macVaultTest('Mac vault detects a file growing after descriptor admission and hides local errors',async t=>{
 const f=await fixture(t),file=path.join(f.directory,'e2ee-client.keychain');
 await f.store.write({marker:'synthetic'});
 const original=fs.open.bind(fs);
 let changed=false;
 t.mock.method(fs,'open',async(...args)=>{
  const handle=await original(...args);
  if(args[0]===file&&!changed){
   const read=handle.read.bind(handle);
   t.mock.method(handle,'read',async(...input)=>{
    const result=await read(...input);
    if(!changed){changed=true;await fs.appendFile(file,'x');}
    return result;
   });
  }
  return handle;
 });
 const before=f.calls.length;
 await assert.rejects(f.store.read(),error=>error.message==='vault unavailable'&&!error.stack.includes(f.directory));
 assert.equal(changed,true);assert.equal(f.calls.length,before);
});

macVaultTest('Mac vault refuses substituted staging pathname without overwriting the previous record',async t=>{
 const f=await fixture(t),file=path.join(f.directory,'e2ee-client.keychain');
 await f.store.write({peers:[]});const before=await fs.readFile(file);
 const open=fs.open.bind(fs);let substituted=false,staging;
 t.mock.method(fs,'open',async(...args)=>{
  const handle=await open(...args);
  if(['wx','wx+'].includes(args[1])&&String(args[0]).endsWith('.tmp')){
   staging=args[0];
   const sync=handle.sync.bind(handle);
   t.mock.method(handle,'sync',async()=>{
    await sync();await fs.rename(staging,staging+'.moved');
    await fs.writeFile(staging,'synthetic replacement',{mode:0o600});substituted=true;
   });
  }
  return handle;
 });
 await assert.rejects(f.store.write({peers:['synthetic-owner']}),/vault unavailable/);
 assert.equal(substituted,true);
 assert.deepEqual(await fs.readFile(file),before);
 assert.equal(await fs.readFile(staging,'utf8'),'synthetic replacement');
 assert.deepEqual(await f.store.read(),{peers:[]});
});

macVaultTest('Mac vault detects a late file replacement during final directory revalidation',async t=>{
 const f=await fixture(t),file=path.join(f.directory,'e2ee-client.keychain');
 await f.store.write({peers:[]});const revoked=await fs.readFile(file);
 await f.store.write({peers:['synthetic-owner']});
 let keySeen=false,checks=0,changed=false;
 f.duringFind(()=>{keySeen=true;});
 const original=fs.lstat.bind(fs);
 t.mock.method(fs,'lstat',async(...args)=>{
  if(keySeen&&args[0]===file)checks++;
  if(keySeen&&checks===2&&args[0]===f.directory&&!changed){
   changed=true;await fs.writeFile(file+'.replacement',revoked,{mode:0o600});await fs.rename(file+'.replacement',file);
  }
  return original(...args);
 });
 await assert.rejects(f.store.read(),/vault unavailable/);
 assert.equal(changed,true);
 assert.deepEqual(await f.store.read(),{peers:[]});
});

macVaultTest('Mac Keychain vault supports the owner-local device-trust profile',async t=>{
 const f=await fixture(t,{profile:'device-trust'});
 await f.store.write({marker:'device-trust'});
 assert.deepEqual(await f.store.read(),{marker:'device-trust'});
 assert.deepEqual(await fs.readdir(f.directory),['e2ee-device-trust.keychain']);
 await f.store.remove();assert.equal(await f.store.read(),null);
});

macVaultTest('Mac vault removal refuses a replacement ciphertext during Keychain deletion',async t=>{
 const f=await fixture(t),file=path.join(f.directory,'e2ee-client.keychain');
 await f.store.write({peers:[]});const before=await fs.readFile(file);
 await f.store.write({peers:['synthetic-owner']});
 f.duringDelete(async()=>{await fs.writeFile(file+'.replacement',before,{mode:0o600});await fs.rename(file+'.replacement',file);});
 await assert.rejects(f.store.remove(),/vault unavailable/);
 assert.deepEqual(await fs.readFile(file),before,'replacement must not be unlinked');
 assert.equal(f.key,null,'Keychain deletion is not silently rolled back');
});

macVaultTest('Mac vault removal refuses a ciphertext appearing during deletion of an absent record',async t=>{
 const f=await fixture(t),file=path.join(f.directory,'e2ee-client.keychain');
 const marker='synthetic replacement';
 f.duringDelete(async()=>{await fs.writeFile(file,marker,{mode:0o600});});
 await assert.rejects(f.store.remove(),/vault unavailable/);
 assert.equal(await fs.readFile(file,'utf8'),marker);
});

macVaultTest('Mac vault removal refuses in-place mutation during Keychain deletion',async t=>{
 const f=await fixture(t),file=path.join(f.directory,'e2ee-client.keychain');
 await f.store.write({peers:[]});
 f.duringDelete(async()=>{await fs.appendFile(file,'synthetic mutation');});
 await assert.rejects(f.store.remove(),/vault unavailable/);
 assert.match(await fs.readFile(file,'utf8'),/synthetic mutation$/);
});

macVaultTest('Mac vault removal is idempotent and can remove a corrupt record without parsing',async t=>{
 const f=await fixture(t),file=path.join(f.directory,'e2ee-client.keychain');
 await f.store.write({peers:[]});await fs.writeFile(file,'corrupt',{mode:0o600});
 await f.store.remove();await assert.rejects(fs.lstat(file),{code:'ENOENT'});
 await f.store.remove();assert.equal(await f.store.read(),null);
});

test('native Mac Keychain creates and reads from a controlling TTY without asking for item data',{
 skip:process.platform!=='darwin'||process.env.REMCP_E2EE_NATIVE_VAULT_QA!=='1'
  ?'Requires macOS owner Keychain and explicit native QA':false,
},async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'remcp-keychain-native-tty-'));
 const vault=createE2eeVault({directory,profile:'client'});
 const childCode=`import{createE2eeVault}from ${JSON.stringify(new URL('../src/cli/e2ee-vault.mjs',import.meta.url).href)};
  const v=createE2eeVault({directory:process.env.REMCP_TTY_TEST_DIRECTORY,profile:'client'});
  try{await v.write({marker:'native-tty-check'});const r=await v.read();
   if(r?.marker!=='native-tty-check')throw Error('roundtrip failed');console.log('TTY_KEYCHAIN_OK');}
  finally{await v.remove();}`;
 const python=String.raw`import os,pty,select,signal,time,json
pid,fd=pty.fork()
if pid==0:os.execv(os.environ['REMCP_TTY_TEST_NODE'],[os.environ['REMCP_TTY_TEST_NODE'],'--input-type=module','-e',os.environ['REMCP_TTY_TEST_CODE']])
output=b'';status=None
try:
 deadline=time.monotonic()+20
 while time.monotonic()<deadline:
  ready,_,_=select.select([fd],[],[],.1)
  if ready:
   try:chunk=os.read(fd,65536)
   except OSError:break
   if not chunk:break
   output+=chunk
   if b'password data for new item:' in output:break
  done,st=os.waitpid(pid,os.WNOHANG)
  if done:status=st;break
 if status is None:
  for _ in range(20):
   done,st=os.waitpid(pid,os.WNOHANG)
   if done:status=st;break
   time.sleep(.05)
 print(json.dumps({'ok':b'TTY_KEYCHAIN_OK' in output,'prompt':b'password data for new item:' in output,'status':status}))
finally:
 if status is None:
  try:os.killpg(pid,signal.SIGKILL)
  except ProcessLookupError:pass
  try:os.waitpid(pid,0)
  except ChildProcessError:pass
 os.close(fd)
`;
 try{
  const child=spawnSync('/usr/bin/python3',['-c',python],{encoding:'utf8',timeout:25000,
   env:{...process.env,REMCP_TTY_TEST_NODE:process.execPath,REMCP_TTY_TEST_CODE:childCode,REMCP_TTY_TEST_DIRECTORY:directory}});
  assert.equal(child.status,0,'native PTY harness exited successfully');
  const result=JSON.parse(child.stdout.trim());
  assert.equal(result.prompt,false,'Keychain creation must never read item data from the owner TTY');
  assert.equal(result.ok,true,'actual native write/read completed under TTY');
  assert.equal(result.status,0,'native child completed cleanup and exited successfully');
 }finally{await vault.remove();await fs.rm(directory,{recursive:true,force:true});}
});
