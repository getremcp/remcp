import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,utimes,lstat,readdir,symlink,link,rm,chmod} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createMaintenanceCleanup,cleanupRoots,cleanupAvailable} from '../src/tools/maintenance-cleanup.mjs';
const DAY=86400000;
const supported=process.platform==='linux'&&process.getuid()!==0;
async function fixture(fn){
 const root=await mkdtemp(path.join(os.tmpdir(),'remcp-cleanup-qa-'));
 try{
  const time=new Date(Date.now()-10*DAY);
  for(const name of ['old.tmp','keep.tmp','secret.tmp','notes.txt']){
   await writeFile(path.join(root,name),name);await utimes(path.join(root,name),time,time);
  }
  await writeFile(path.join(root,'fresh.tmp'),'fresh');
  await symlink(path.join(root,'old.tmp'),path.join(root,'alias.tmp'));
  await writeFile(path.join(root,'linked.tmp'),'linked');await link(path.join(root,'linked.tmp'),path.join(root,'linked-copy.tmp'));await utimes(path.join(root,'linked.tmp'),time,time);
  const engine=createMaintenanceCleanup({localRoots:[root],allowedRoots:[root]});
  await fn(root,engine);
 }finally{await rm(root,{recursive:true,force:true});}
}
test('cleanup scope is explicit, Linux-only, and never unrestricted',()=>{
 assert.deepEqual(cleanupRoots('["/","/etc"]'),[]);
 assert.deepEqual(cleanupRoots('["/tmp/example"]'),process.platform==='win32'?[]:['/tmp/example']);
 assert.equal(cleanupAvailable({localRoots:['/tmp/example'],allowedRoots:['/tmp/example'],unrestricted:true}),false);
 assert.equal(cleanupAvailable({localRoots:['/tmp/example'],allowedRoots:['/home/user'],platform:'linux'}),false);
});
test('real temporary files: selected file quarantined; others untouched; durable manifest; replay fails',{skip:!supported},()=>fixture(async(root,engine)=>{
 const before=await readdir(root);
 const plan=await engine.prepare({root});
 assert.equal(plan.mutated,false);
 assert.deepEqual(plan.actions.map(x=>x.path).sort(),['keep.tmp','old.tmp']);
 assert.deepEqual(await readdir(root),before);
 const action=plan.actions.find(a=>a.path==='old.tmp');
 const input={root,planId:plan.planId,actions:[action]};
 assert.deepEqual(await engine.apply(input),{planId:plan.planId,status:'quarantined',actions:[{id:action.id,status:'quarantined'}]});
 await assert.rejects(lstat(path.join(root,'old.tmp')),e=>e.code==='ENOENT');
 assert.equal(await readFile(path.join(root,'keep.tmp'),'utf8'),'keep.tmp');
 const dest=path.join(root,'.remcp-quarantine',plan.planId);
 assert.equal(await readFile(path.join(dest,'old.tmp'),'utf8'),'old.tmp');
 const manifest=JSON.parse(await readFile(path.join(dest,'manifest.json'),'utf8'));
 assert.equal(manifest.actions[0].path,'old.tmp');
 await assert.rejects(engine.apply(input));
}));
test('changed file or substituted action fails without moving any candidate',{skip:!supported},()=>fixture(async(root,engine)=>{
 const plan=await engine.prepare({root});
 const selected=plan.actions[0];
 await assert.rejects(engine.apply({root,planId:plan.planId,actions:[{...selected,path:'notes.txt'}]}));
 await writeFile(path.join(root,selected.path),'changed');
 await assert.rejects(engine.apply({root,planId:plan.planId,actions:plan.actions}));
 assert.equal(await readFile(path.join(root,selected.path),'utf8'),'changed');
 assert.equal((await readdir(root)).includes('.remcp-quarantine'),false);
}));
test('same local plan cannot apply concurrently',{skip:!supported},()=>fixture(async(root,engine)=>{
 const p=await engine.prepare({root}),input={root,planId:p.planId,actions:[p.actions[0]]};
 const outcomes=await Promise.allSettled([engine.apply(input),engine.apply(input)]);
 assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
}));
test('expired plan, unsafe root permissions and unapproved root fail closed',{skip:!supported},()=>fixture(async(root,engine)=>{
 let now=Date.now();
 const timed=createMaintenanceCleanup({localRoots:[root],allowedRoots:[root],now:()=>now});
 const plan=await timed.prepare({root});now+=300001;
 await assert.rejects(timed.apply({root,planId:plan.planId,actions:[plan.actions[0]]}));
 await assert.rejects(engine.prepare({root:path.dirname(root)}));
 await chmod(root,0o777);await assert.rejects(engine.prepare({root}));await chmod(root,0o700);
}));
test('existing symlink quarantine is refused without touching source',{skip:!supported},()=>fixture(async(root,engine)=>{
 const p=await engine.prepare({root});
 await symlink(os.tmpdir(),path.join(root,'.remcp-quarantine'));
 await assert.rejects(engine.apply({root,planId:p.planId,actions:[p.actions[0]]}));
 assert.equal(await readFile(path.join(root,p.actions[0].path),'utf8'),p.actions[0].path);
}));
test('a different runtime holding the same root lock prevents any cleanup mutation',{skip:!supported},()=>fixture(async(root,engine)=>{
 const other=createMaintenanceCleanup({localRoots:[root],allowedRoots:[root]});
 const a=await engine.prepare({root}),b=await other.prepare({root});
 const results=await Promise.allSettled([engine.apply({root,planId:a.planId,actions:[a.actions.find(x=>x.path==='old.tmp')]}),other.apply({root,planId:b.planId,actions:[b.actions.find(x=>x.path==='keep.tmp')]})]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 assert.equal((await readdir(root)).includes('.remcp-maintenance-lock'),false);
}));
test('stale or foreign root lock fails closed without removing the marker',{skip:!supported},()=>fixture(async(root,engine)=>{
 const p=await engine.prepare({root});
 const lock=path.join(root,'.remcp-maintenance-lock');
 await symlink(os.tmpdir(),lock);
 await assert.rejects(engine.apply({root,planId:p.planId,actions:[p.actions[0]]}));
 assert.ok((await lstat(lock)).isSymbolicLink());
 assert.equal(await readFile(path.join(root,p.actions[0].path),'utf8'),p.actions[0].path);
}));
test('a root lock held by a separate OS process prevents a second runtime mutation',{skip:!supported,timeout:10000},()=>fixture(async(root,engine)=>{
 const {spawn}=await import('node:child_process'),{once}=await import('node:events');
 const marker=path.join(root,'.remcp-maintenance-lock');
 const child=spawn(process.execPath,['--input-type=module','-e',
  "import {mkdir,rmdir} from 'node:fs/promises';await mkdir(process.argv[1],{mode:0o700});process.stdout.write('READY\\n');for await(const chunk of process.stdin){if(chunk.toString().includes('release'))break;}await rmdir(process.argv[1]);",
  marker],{stdio:['pipe','pipe','pipe']});
 const exited=once(child,'exit');
 try{
  const [ready]=await once(child.stdout,'data');assert.equal(ready.toString().trim(),'READY');
  const p=await engine.prepare({root});await assert.rejects(engine.apply({root,planId:p.planId,actions:[p.actions[0]]}));
  assert.equal(await readFile(path.join(root,p.actions[0].path),'utf8'),p.actions[0].path);
  assert.ok((await lstat(marker)).isDirectory());
 }finally{child.stdin.end('release');const [code]=await exited;assert.equal(code,0);}
 const fresh=await engine.prepare({root});assert.equal((await engine.apply({root,planId:fresh.planId,actions:[fresh.actions[0]]})).status,'quarantined');
}));
