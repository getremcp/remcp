import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,link,readFile,utimes,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {scanMaintenanceRoot} from '../src/tools/maintenance-scan.mjs';
const DAY=86400000;
async function fixture(fn){
 const parent=await mkdtemp(path.join(tmpdir(),'remcp-maintenance-test-'));
 const root=path.join(parent,'approved'),outside=path.join(parent,'outside');
 await mkdir(root);await mkdir(outside);await mkdir(path.join(root,'docs'));
 const file=(name)=>path.join(root,name);
 try{
  await writeFile(file('docs/report.pdf'),'same content');
  await writeFile(file('copy.pdf'),'same content');
  await writeFile(file('different.pdf'),'other bytes!');
  await writeFile(file('large.bin'),Buffer.alloc(4096,1));
  await writeFile(file('stale.tmp'),Buffer.alloc(100,2));
  await utimes(file('stale.tmp'),new Date(Date.now()-10*DAY),new Date(Date.now()-10*DAY));
  await writeFile(file('fresh.tmp'),'active');
  await writeFile(file('.env'),'secret-do-not-read');
  await mkdir(file('backup'));
  await writeFile(file('backup/keep.tmp'),'protected');
  await writeFile(path.join(outside,'secret.pdf'),'do not read');
  await symlink(outside,file('linked-directory'));
  await symlink(path.join(outside,'secret.pdf'),file('linked.pdf'));
  await link(path.join(outside,'secret.pdf'),file('hard.pdf'));
  await fn({root,outside,parent,config:{localRoots:[root],allowedRoots:[root]}});
 }finally{await rm(parent,{recursive:true,force:true})}
}
const run=(root,mode,config,extra={})=>scanMaintenanceRoot({root,mode},{...config,...extra});
test('disk analysis returns measured top files and excludes symlinks, secrets and hardlinks',{skip:process.platform!=='linux'},async()=>{
 await fixture(async({root,config})=>{
  const result=await run(root,'disk',config);
  assert.equal(result.mode,'disk');assert.equal(result.mutated,false);
  assert.equal(result.largestFiles[0].path,'large.bin');assert.equal(result.largestFiles[0].bytes,4096);
  assert.ok(result.skipped>0);assert.doesNotMatch(JSON.stringify(result),/\.env|linked|hard\.pdf|backup|secret|approved\//);
 });
});
test('duplicate groups require identical full content, not merely equal sizes',{skip:process.platform!=='linux'},async()=>{
 await fixture(async({root,config})=>{
  const result=await run(root,'duplicates',config);
  assert.deepEqual(result.duplicateGroups.map(g=>g.files.toSorted()),[['copy.pdf','docs/report.pdf']]);
  assert.equal(result.duplicateGroups[0].bytesEach,12);
  assert.equal(result.mutated,false);assert.doesNotMatch(JSON.stringify(result),/secret|sha256|hash/);
 });
});
test('cleanup candidates are old temporary files only, no deletion; organize groups measured types',{skip:process.platform!=='linux'},async()=>{
 await fixture(async({root,config})=>{
  const result=await run(root,'cleanup',config);
  assert.deepEqual(result.temporaryCandidates.map(x=>x.path),['stale.tmp']);
  assert.equal(result.candidateBytes,100);
  assert.equal((await readFile(path.join(root,'stale.tmp'))).length,100);
  const org=await run(root,'organize',config);
  assert.equal(org.categories.find(x=>x.category==='documents').files,3);
  assert.equal(org.mutated,false);
 });
});
test('scope is explicit, bounded and rejects unknown mode, path aliases and cancellation',{skip:process.platform!=='linux'},async()=>{
 await fixture(async({root,outside,config,parent})=>{
  for(const [target,mode,opts] of [[outside,'disk',config],[root,'delete',config],[root,'disk',{...config,localRoots:[]}],[root,'disk',{...config,allowedRoots:[outside]}],[root,'disk',{...config,unrestricted:true}],[path.join(root,'..','outside'),'disk',config]]){
   await assert.rejects(run(target,mode,opts));
  }
  await symlink(root,path.join(parent,'alias'));
  await assert.rejects(run(path.join(parent,'alias'),'disk',{localRoots:[path.join(parent,'alias')],allowedRoots:[parent]}));
  const result=await run(root,'disk',config,{limits:{maxEntries:2}});
  assert.equal(result.truncated,true);assert.ok(result.entriesVisited<=2);
  await assert.rejects(run(root,'disk',config,{signal:AbortSignal.abort()}));
 });
});
