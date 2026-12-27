import test from 'node:test';
import assert from 'node:assert/strict';

import { installedApps } from '../src/extended/diagnostics.mjs';

const enabled = process.env.REMCP_LIVE_INSTALLED_APPS === '1';

test('live installed app inventory returns the stable structured contract', { skip: !enabled }, async () => {
  const result = await installedApps({ limit:5 });
  const payload = result?.structuredContent;

  assert.ok(payload && typeof payload === 'object');
  assert.ok(Array.isArray(payload.data));
  assert.equal(typeof payload.backend, 'string');
  assert.equal(typeof payload.count, 'number');
  assert.equal(typeof payload.returned, 'number');
  assert.equal(typeof payload.truncated, 'boolean');
  assert.equal(payload.returned, payload.data.length);
  assert.ok(payload.count >= payload.returned);
  assert.equal(payload.truncated, payload.count > payload.returned);
  assert.ok(payload.returned > 0, 'native inventory should return at least one installed app/package');

  const expectedBackends = {
    win32:'windows-registry',
    darwin:'macos-standard-app-bundles',
    linux:['dpkg-query','rpm'],
  };
  const expected = expectedBackends[process.platform];
  if (Array.isArray(expected)) assert.ok(expected.includes(payload.backend), payload.backend);
  else if (expected) assert.equal(payload.backend, expected);

  if (payload.backend === 'macos-standard-app-bundles') {
    assert.equal(payload.coverage, 'partial_inventory');
    assert.equal(payload.inventory_scope, 'standard_applications_and_utilities_only');
    assert.ok(['standard_locations_indexed_versions_when_available','standard_locations_index_metadata_unavailable'].includes(payload.limitation));
    assert.ok(payload.data.every(r => /^\/(?:System\/)?Applications\/(?:Utilities\/)?[^/]+\.app$/iu.test(r.path) && (typeof r.version === 'string' || r.version === null) && r.publisher === null));
  }

  for (const row of payload.data) {
    assert.equal(typeof row.name, 'string');
    assert.ok(row.name.length > 0);
    for (const field of ['version','publisher','path']) assert.ok(Object.hasOwn(row, field), field);
  }
});

test('private native job tears down a genuine grandchild retaining stdout on deadline', {skip:!enabled || process.platform!=='darwin'}, async()=>{
  const {runIsolatedInventoryWorker}=await import('../src/extended/macos-inventory-runner.mjs');
  const {mkdtemp,writeFile,readFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');const {join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'remcp-inventory-deadline-'));
  const worker=join(dir,'anchor.mjs'),receipt=join(dir,'ids.json');
  try{
    await writeFile(worker,`import {spawn} from 'node:child_process';import fs from 'node:fs';
    process.on('message',({receipt})=>{const c=spawn('/bin/sleep',['6'],{stdio:['ignore','inherit','ignore']});fs.writeFileSync(receipt,JSON.stringify([process.pid,c.pid]));});`);
    await assert.rejects(runIsolatedInventoryWorker(worker,{receipt},{timeout:650,maxBytes:256}),{code:'INVENTORY_DEADLINE'});
    for(const pid of JSON.parse(await readFile(receipt,'utf8')))assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
    const early=join(dir,'unexpected-exit.mjs');
    await writeFile(early,"process.on('message',()=>process.exit(0));");
    await assert.rejects(runIsolatedInventoryWorker(early,{},{timeout:1000,maxBytes:256}),{code:'WORKER_EXITED_EARLY'});
  }finally{await rm(dir,{recursive:true,force:true})}
});
test('native directory query excludes symlinks, non-app directories, nested or missing manifests', {skip:!enabled || process.platform!=='darwin'}, async()=>{
  const {standardBundleFindArgs}=await import('../src/extended/macos-inventory-runner.mjs');
  const {mkdtemp,writeFile,mkdir,symlink,chmod,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');const {join}=await import('node:path');
  const {promisify}=await import('node:util');const {execFile}=await import('node:child_process');
  const run=promisify(execFile), tmp=await mkdtemp(join(tmpdir(),'remcp-find-apps-')), root=join(tmp,'App[s].scope');
  const real=join(root,'First.app','Contents','Info.plist');
  try{
    await mkdir(join(root,'First.app','Contents'),{recursive:true});await writeFile(real,'test');
    await mkdir(join(root,'Fake.app'));await symlink(join(root,'First.app'),join(root,'Link.app'));
    await mkdir(join(root,'Broken.app','Contents'),{recursive:true});await symlink(real,join(root,'Broken.app','Contents','Info.plist'));
    await mkdir(join(root,'Unrelated','Nested.app','Contents'),{recursive:true});await writeFile(join(root,'Unrelated','Nested.app','Contents','Info.plist'),'test');
    const go=async()=>new Set((await run('/usr/bin/find',standardBundleFindArgs(root))).stdout.split('\0').filter(Boolean));
    assert.deepEqual(await go(),new Set([real])); // no Utilities directory
    await symlink(join(root,'Unrelated'),join(root,'Utilities'));
    assert.deepEqual(await go(),new Set([real]));
    await rm(join(root,'Utilities'));
    const util=join(root,'Utilities','Extra.app','Contents','Info.plist');
    await mkdir(join(root,'Utilities','Extra.app','Contents'),{recursive:true});await writeFile(util,'test');
    assert.deepEqual(await go(),new Set([real,util]));
    if(process.getuid()!==0){
      await chmod(join(root,'Utilities'),0);
      try{await assert.rejects(go(),{code:1})}finally{await chmod(join(root,'Utilities'),0o700)}
    }
  }finally{await rm(tmp,{recursive:true,force:true})}
});
