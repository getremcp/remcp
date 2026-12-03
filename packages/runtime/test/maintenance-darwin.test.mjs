import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,readFile,utimes,lstat,symlink,rm,readdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createDarwinMaintenanceCleanup,darwinCleanupAvailable} from '../src/tools/maintenance-darwin.mjs';
const DAY=86400000;
const supported=process.platform==='darwin'&&process.getuid()!==0;
async function fixture(fn){
 const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'remcp-darwin-maintenance-')));
 try{
  const time=new Date(Date.now()-10*DAY);
  for(const name of ['old.tmp','keep.tmp','secret.tmp','notes.txt']){await writeFile(path.join(root,name),name);await utimes(path.join(root,name),time,time);}
  await symlink(path.join(root,'old.tmp'),path.join(root,'link.tmp'));
  const config={localRoots:[root],allowedRoots:[root],enabled:true,purgeEnabled:true};
  assert.ok(darwinCleanupAvailable(config));
  await fn(root,createDarwinMaintenanceCleanup(config),config);
 }finally{await rm(root,{recursive:true,force:true});}
}
test('Darwin native cleanup requires explicit restricted opt-in',()=>{
 assert.equal(darwinCleanupAvailable({localRoots:['/Users/example'],allowedRoots:['/Users/example'],enabled:false}),false);
 assert.equal(darwinCleanupAvailable({localRoots:['/Users/example'],allowedRoots:['/Users/example'],enabled:true,unrestricted:true}),false);
});
test('native Mac descriptor-relative no-overwrite quarantine, durable restore and separate purge',{skip:!supported,timeout:30000},()=>fixture(async(root,engine,config)=>{
 const before=await readdir(root),p=await engine.prepare({root});
 assert.deepEqual(p.actions.map(x=>x.path).sort(),['keep.tmp','old.tmp']);assert.deepEqual(await readdir(root),before);
 const old=p.actions.find(x=>x.path==='old.tmp'),args={root,planId:p.planId,actions:[old]};
 assert.equal((await engine.apply(args)).status,'quarantined');await assert.rejects(engine.apply(args));
 await assert.rejects(lstat(path.join(root,'old.tmp')),e=>e.code==='ENOENT');
 const q=path.join(root,'.remcp-quarantine',p.planId,'old.tmp');assert.equal(await readFile(q,'utf8'),'old.tmp');
 const fresh=createDarwinMaintenanceCleanup(config),inventory=await fresh.listRecovery({root});
 assert.equal(inventory.batches[0].count,1);assert.equal(inventory.batches[0].quarantineId,p.planId);
 let r=await fresh.prepareRecovery({root,quarantineId:p.planId,operation:'restore'});
 await writeFile(path.join(root,'old.tmp'),'replacement');
 await assert.rejects(fresh.applyRecovery({root,quarantineId:p.planId,operation:'restore',planId:r.planId,actions:r.actions}));
 assert.equal(await readFile(path.join(root,'old.tmp'),'utf8'),'replacement');assert.equal(await readFile(q,'utf8'),'old.tmp');
 await rm(path.join(root,'old.tmp'));
 r=await fresh.prepareRecovery({root,quarantineId:p.planId,operation:'restore'});
 assert.equal((await fresh.applyRecovery({root,quarantineId:p.planId,operation:'restore',planId:r.planId,actions:r.actions})).status,'restored');
 assert.equal(await readFile(path.join(root,'old.tmp'),'utf8'),'old.tmp');
 const p2=await fresh.prepare({root});await fresh.apply({root,planId:p2.planId,actions:[p2.actions.find(x=>x.path==='old.tmp')]});
 const disabled=createDarwinMaintenanceCleanup({...config,purgeEnabled:false});
 await assert.rejects(disabled.prepareRecovery({root,quarantineId:p2.planId,operation:'purge'}));
 const purge=await fresh.prepareRecovery({root,quarantineId:p2.planId,operation:'purge'});
 assert.equal((await fresh.applyRecovery({root,quarantineId:p2.planId,operation:'purge',planId:purge.planId,actions:purge.actions})).status,'purged');
 assert.deepEqual((await fresh.listRecovery({root})).batches,[]);
}));
test('Darwin rejects changed bytes, symlink root aliases, and stale lock without mutating files',{skip:!supported,timeout:30000},()=>fixture(async(root,engine)=>{
 const p=await engine.prepare({root}),a=p.actions.find(x=>x.path==='old.tmp');
 await writeFile(path.join(root,a.path),'BAD.tmp');
 await assert.rejects(engine.apply({root,planId:p.planId,actions:[a]}));
 assert.equal(await readFile(path.join(root,a.path),'utf8'),'BAD.tmp');
 const next=await engine.prepare({root});await symlink(os.tmpdir(),path.join(root,'.remcp-maintenance-lock'));
 await assert.rejects(engine.apply({root,planId:next.planId,actions:[next.actions[0]]}));
 assert.ok((await lstat(path.join(root,'.remcp-maintenance-lock'))).isSymbolicLink());
}));
