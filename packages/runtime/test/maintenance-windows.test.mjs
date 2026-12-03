import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,utimes,lstat,rm,readdir,link,open,mkdir,symlink} from 'node:fs/promises';
import {spawnSync,spawn} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {windowsCleanupAvailable,windowsCleanupRoots,createWindowsMaintenanceCleanup} from '../src/tools/maintenance-windows.mjs';
const DAY=86400000;
const supported=process.platform==='win32'&&process.arch==='x64';
const ps=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
function powershell(code,input=''){
 const r=spawnSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{input,encoding:'utf8',timeout:15000,windowsHide:true});
 assert.equal(r.status,0,r.stderr);return r.stdout.trim();
}
async function fixture(fn,{purgeEnabled=true}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'remcp-native-qa-'));
 try{
  powershell("$ErrorActionPreference='Stop';$p=[Console]::In.ReadToEnd();$u=[Security.Principal.WindowsIdentity]::GetCurrent().User;$acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetOwner($u);$acl.SetAccessRuleProtection($true,$false);$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($u,'FullControl','ContainerInherit,ObjectInherit','None','Allow')));[IO.Directory]::SetAccessControl($p,$acl)",root);
  const old=new Date(Date.now()-10*DAY);
  for(const name of ['old.tmp','keep.tmp','secret.tmp','notes.txt']){await writeFile(path.join(root,name),name);await utimes(path.join(root,name),old,old);}
  await writeFile(path.join(root,'fresh.tmp'),'fresh');
  await writeFile(path.join(root,'hard.tmp'),'hard');await link(path.join(root,'hard.tmp'),path.join(root,'alias.tmp'));await utimes(path.join(root,'hard.tmp'),old,old);
  const config={localRoots:[root],allowedRoots:[root],enabled:true,purgeEnabled};
  assert.ok(windowsCleanupAvailable(config),'native probe must be usable on Windows');
  await fn(root,createWindowsMaintenanceCleanup(config),config);
 }finally{await rm(root,{recursive:true,force:true});}
}
test('Windows roots fail closed for UNC, ADS, device names, traversal, protected system roots and unrestricted mode',()=>{
 for(const root of ['C:\\','C:\\Windows\\Temp','C:\\Users','C:\\Users\\test','\\\\server\\share\\tmp','\\\\?\\C:\\safe\\tmp','C:\\safe\\..\\tmp','C:\\safe\\tmp:ads','C:\\safe\\CON','C:\\safe\\tmp.','C:/safe/tmp']){
  assert.deepEqual(windowsCleanupRoots(JSON.stringify([root])),[],root);
 }
 assert.deepEqual(windowsCleanupRoots(JSON.stringify(['C:\\safe\\tmp'])),['C:\\safe\\tmp']);
 assert.equal(windowsCleanupAvailable({localRoots:['C:\\safe\\tmp'],allowedRoots:['C:\\safe\\tmp'],unrestricted:true,enabled:true}),false);
});
test('native Windows quarantine, no overwrite restoration, separate purge and replay rejection',{skip:!supported,timeout:120000},()=>fixture(async(root,engine,config)=>{
 const before=await readdir(root),p=await engine.prepare({root});
 assert.deepEqual(p.actions.map(a=>a.path).sort(),['keep.tmp','old.tmp']);assert.deepEqual(await readdir(root),before);
 const a=p.actions.find(x=>x.path==='old.tmp'),args={root,planId:p.planId,actions:[a]};
 assert.equal((await engine.apply(args)).status,'quarantined');await assert.rejects(engine.apply(args));
 const quarantined=path.join(root,'.remcp-quarantine',p.planId,'old.tmp');
 await assert.rejects(lstat(path.join(root,'old.tmp')),e=>e.code==='ENOENT');assert.equal(await readFile(quarantined,'utf8'),'old.tmp');
 const fresh=createWindowsMaintenanceCleanup(config),list=await fresh.listRecovery({root});assert.equal(list.batches[0].count,1);
 let r=await fresh.prepareRecovery({root,quarantineId:p.planId,operation:'restore'});
 await writeFile(path.join(root,'old.tmp'),'replacement');
 await assert.rejects(fresh.applyRecovery({root,quarantineId:p.planId,operation:'restore',planId:r.planId,actions:r.actions}));
 assert.equal(await readFile(path.join(root,'old.tmp'),'utf8'),'replacement');assert.equal(await readFile(quarantined,'utf8'),'old.tmp');
 await rm(path.join(root,'old.tmp'));
 r=await fresh.prepareRecovery({root,quarantineId:p.planId,operation:'restore'});
 assert.equal((await fresh.applyRecovery({root,quarantineId:p.planId,operation:'restore',planId:r.planId,actions:r.actions})).status,'restored');
 const q=await fresh.prepare({root});await fresh.apply({root,planId:q.planId,actions:[q.actions.find(x=>x.path==='old.tmp')]});
 const disabled=createWindowsMaintenanceCleanup({...config,purgeEnabled:false});await assert.rejects(disabled.prepareRecovery({root,quarantineId:q.planId,operation:'purge'}));
 const purge=await fresh.prepareRecovery({root,quarantineId:q.planId,operation:'purge'});assert.equal((await fresh.applyRecovery({root,quarantineId:q.planId,operation:'purge',planId:purge.planId,actions:purge.actions})).status,'purged');
 assert.deepEqual((await fresh.listRecovery({root})).batches,[]);
}));
test('Windows refuses a busy writer, changed contents, alternate streams, and an existing root lock',{skip:!supported,timeout:120000},()=>fixture(async(root,engine)=>{
 const p=await engine.prepare({root}),a=p.actions.find(x=>x.path==='old.tmp');
 // Hold a real writer handle from this separate test process. Native helper
 // must fail to obtain exclusive ownership before mutation.
 const writer=await open(path.join(root,a.path),'r+');
 try{await assert.rejects(engine.apply({root,planId:p.planId,actions:[a]}));}finally{await writer.close();}
 assert.equal(await readFile(path.join(root,a.path),'utf8'),'old.tmp');
 const old=await engine.prepare({root}),changed=old.actions.find(x=>x.path==='old.tmp'),info=await lstat(path.join(root,a.path));
 await writeFile(path.join(root,a.path),'BAD.tmp');await utimes(path.join(root,a.path),info.atime,info.mtime);
 await assert.rejects(engine.apply({root,planId:old.planId,actions:[changed]}));
 assert.equal(await readFile(path.join(root,a.path),'utf8'),'BAD.tmp');
 powershell("$ErrorActionPreference='Stop';$p=[Console]::In.ReadToEnd();Set-Content -LiteralPath $p -Stream extra -Value 'synthetic'",path.join(root,'keep.tmp'));
 const fresh=await engine.prepare({root});assert.ok(!fresh.actions.some(x=>x.path==='keep.tmp'));
 await writeFile(path.join(root,'.remcp-maintenance-lock'),'foreign',{flag:'wx'});
 await assert.rejects(engine.apply({root,planId:fresh.planId,actions:fresh.actions}));
 assert.equal(await readFile(path.join(root,'.remcp-maintenance-lock'),'utf8'),'foreign');
}));

test('native Windows refuses a directory junction and a root with untrusted ACL',{skip:!supported,timeout:60000},()=>fixture(async(root,engine,config)=>{
 const child=path.join(root,'child'),alias=path.join(root,'junction');
 await mkdir(child);await symlink(child,alias,'junction');
 const aliased=createWindowsMaintenanceCleanup({...config,localRoots:[alias]});
 await assert.rejects(aliased.prepare({root:alias}));
 powershell("$ErrorActionPreference='Stop';$p=[Console]::In.ReadToEnd();$acl=[IO.Directory]::GetAccessControl($p);$sid=New-Object Security.Principal.SecurityIdentifier('S-1-1-0');$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'ReadAndExecute','None','None','Allow')));[IO.Directory]::SetAccessControl($p,$acl)",root);
 await assert.rejects(engine.prepare({root}));
 assert.equal(await readFile(path.join(root,'old.tmp'),'utf8'),'old.tmp');
}));
