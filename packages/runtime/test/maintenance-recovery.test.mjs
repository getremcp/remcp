import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,utimes,lstat,rm,mkdir,rename} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createMaintenanceCleanup} from '../src/tools/maintenance-cleanup.mjs';
const supported=process.platform==='linux'&&process.getuid()!==0;
async function fixture(fn,{purgeEnabled=false}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'remcp-recovery-qa-'));
 try{
  const time=new Date(Date.now()-10*86400000);
  for(const name of ['old.tmp','keep.tmp']){await writeFile(path.join(root,name),name);await utimes(path.join(root,name),time,time);}
  const config={localRoots:[root],allowedRoots:[root],purgeEnabled};
  const engine=createMaintenanceCleanup(config),plan=await engine.prepare({root});
  await engine.apply({root,planId:plan.planId,actions:plan.actions});
  // New process must be able to recover from the durable manifest.
  await fn(root,plan.planId,createMaintenanceCleanup(config));
 }finally{await rm(root,{recursive:true,force:true});}
}
test('durable quarantine listing, explicit restoration, no overwrite and replay refusal',{skip:!supported},()=>fixture(async(root,quarantineId,engine)=>{
 const list=await engine.listRecovery({root});assert.equal(list.batches[0].quarantineId,quarantineId);assert.equal(list.batches[0].count,2);
 const p=await engine.prepareRecovery({root,quarantineId,operation:'restore'});
 assert.equal(p.mutated,false);assert.equal(p.actions.length,2);
 const a=p.actions.find(x=>x.path==='old.tmp');
 await writeFile(path.join(root,'old.tmp'),'replacement');
 await assert.rejects(engine.applyRecovery({root,planId:p.planId,actions:[a],operation:'restore',quarantineId}));
 assert.equal(await readFile(path.join(root,'old.tmp'),'utf8'),'replacement');
 await rm(path.join(root,'old.tmp'));
 const next=await engine.prepareRecovery({root,quarantineId,operation:'restore'});
 const args={root,planId:next.planId,actions:[next.actions.find(x=>x.path==='old.tmp')],operation:'restore',quarantineId};
 const receipt=await engine.applyRecovery(args);
 assert.equal(receipt.status,'restored');assert.equal(await readFile(path.join(root,'old.tmp'),'utf8'),'old.tmp');
 await assert.rejects(lstat(path.join(root,'.remcp-quarantine',quarantineId,'old.tmp')),e=>e.code==='ENOENT');
 await assert.rejects(engine.applyRecovery(args));
 assert.equal((await engine.listRecovery({root})).batches[0].count,1);
}));
test('purge requires independent local opt-in and exact new approval',{skip:!supported},()=>fixture(async(root,quarantineId,engine)=>{
 await assert.rejects(engine.prepareRecovery({root,quarantineId,operation:'purge'}));
}));
test('purge only selected quarantined files, cannot substitute operation, and does not touch original path',{skip:!supported},()=>fixture(async(root,quarantineId,engine)=>{
 const p=await engine.prepareRecovery({root,quarantineId,operation:'purge'});
 const a=p.actions.find(x=>x.path==='old.tmp');
 await writeFile(path.join(root,'old.tmp'),'new original');
 const args={root,planId:p.planId,actions:[a],operation:'purge',quarantineId};
 await assert.rejects(engine.applyRecovery({...args,operation:'restore'}));
 assert.equal((await engine.applyRecovery(args)).status,'purged');
 assert.equal(await readFile(path.join(root,'old.tmp'),'utf8'),'new original');
 await assert.rejects(lstat(path.join(root,'.remcp-quarantine',quarantineId,'old.tmp')),e=>e.code==='ENOENT');
 assert.equal((await engine.listRecovery({root})).batches[0].count,1);
},{purgeEnabled:true}));
test('changed quarantined file cannot be restored or deleted',{skip:!supported},()=>fixture(async(root,quarantineId,engine)=>{
 const p=await engine.prepareRecovery({root,quarantineId,operation:'purge'});
 const a=p.actions[0],file=path.join(root,'.remcp-quarantine',quarantineId,a.path);
 await writeFile(file,'modified');
 await assert.rejects(engine.applyRecovery({root,planId:p.planId,actions:[a],operation:'purge',quarantineId}));
 assert.equal(await readFile(file,'utf8'),'modified');
},{purgeEnabled:true}));
test('content change with identical size and restored mtime is excluded from recovery inventory',{skip:!supported},()=>fixture(async(root,quarantineId,engine)=>{
 const file=path.join(root,'.remcp-quarantine',quarantineId,'old.tmp'),before=await lstat(file);
 await writeFile(file,'BAD.tmp');await utimes(file,before.atime,before.mtime);
 const inventory=await engine.listRecovery({root});
 assert.equal(inventory.batches[0].count,1);assert.ok(inventory.unverified>=1);
 const p=await engine.prepareRecovery({root,quarantineId,operation:'restore'});
 assert.deepEqual(p.actions.map(x=>x.path),['keep.tmp']);
}));

test('interrupted purge tombstone is explicitly unverified and is never automatically deleted',{skip:!supported},()=>fixture(async(root,quarantineId,engine)=>{
 const batch=path.join(root,'.remcp-quarantine',quarantineId),stage=path.join(batch,'.purge-interrupted');
 await mkdir(stage,{mode:0o700});await rename(path.join(batch,'old.tmp'),path.join(stage,'old.tmp'));
 const inventory=await engine.listRecovery({root});
 assert.equal(inventory.batches[0].count,1);assert.ok(inventory.unverified>=1);
 const p=await engine.prepareRecovery({root,quarantineId,operation:'purge'});
 assert.equal(p.truncated,true);assert.deepEqual(p.actions.map(a=>a.path),['keep.tmp']);
 assert.equal(await readFile(path.join(stage,'old.tmp'),'utf8'),'old.tmp');
},{purgeEnabled:true}));
