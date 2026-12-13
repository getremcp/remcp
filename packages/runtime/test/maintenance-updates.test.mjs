import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {aptUpdatesAvailable,parseAptUpdates,readAptUpdates,inspectAptCache} from '../src/tools/maintenance-updates.mjs';
test('parses exact cached available versions, suites and cache state',()=>{
 const cache={path:'/var/cache/apt/archives',accessible:true,reason:null,cachedCount:1,cachedBytes:10,partialCount:0,partialBytes:0,truncated:false,
  index:[{name:'docker-ce',version:'5:29.10.1-1~ubuntu.26.04',architecture:'amd64'}]};
 const result=parseAptUpdates('Listing...\ndocker-ce/stable,resolute-security 5:29.10.1-1~ubuntu.26.04 amd64 [upgradable from: 5:29.10.0-1~ubuntu.26.04]\n',{cache});
 assert.equal(result.source,'local-apt-cache');assert.equal(result.freshness,'not_verified');
 assert.deepEqual(result.updates,[{name:'docker-ce',installed:'5:29.10.0-1~ubuntu.26.04',available:'5:29.10.1-1~ubuntu.26.04',architecture:'amd64',suites:['stable','resolute-security'],security:true,cached:true}]);
 assert.equal(result.cache.cachedCount,1);assert.equal(result.mutated,false);
 assert.equal(parseAptUpdates('Listing...\n').count,0);
});
test('unknown output is not mistaken for no updates',()=>{
 for(const bad of ['','Error: could not open','Listing...\nmalformed','Listing...\nfoo/repo 1.0 amd64 [upgradable from: secret value]'])assert.throws(()=>parseAptUpdates(bad));
});
test('APT inventory is enabled by default on Linux and remains opt-out',()=>{
 assert.equal(aptUpdatesAvailable({platform:'linux',exists:()=>true,env:{}}),true);
 assert.equal(aptUpdatesAvailable({platform:'linux',exists:()=>true,env:{REMCP_RUNTIME_MAINTENANCE_UPDATES:'1'}}),true);
 assert.equal(aptUpdatesAvailable({platform:'linux',exists:()=>true,env:{REMCP_RUNTIME_MAINTENANCE_UPDATES:'0'}}),false);
 assert.equal(aptUpdatesAvailable({platform:'darwin',exists:()=>true,env:{}}),false);
 assert.equal(aptUpdatesAvailable({enabled:true,platform:'linux',exists:()=>false,env:{}}),false);
});
test('uses fixed executable and arguments, bounded timeout, never a shell or update/install',async()=>{
 let call;
 const result=await readAptUpdates({enabled:true,platform:'linux',exists:()=>true,cache:{root:'/nonexistent'},run:async(...args)=>{call=args;return {stdout:'Listing...\n'}}});
 assert.equal(call[0],'/usr/bin/apt');assert.deepEqual(call[1],['list','--upgradable']);assert.equal(call[2].shell,false);assert.equal(call[2].timeout,15000);assert.equal(result.count,0);
 assert.equal(result.cache.accessible,false);assert.equal(result.cache.reason,'cache_unavailable');
 await assert.rejects(readAptUpdates({enabled:false,platform:'linux',run:()=>{throw Error('must not run')}}));
 await assert.rejects(readAptUpdates({enabled:true,platform:'darwin',run:()=>{throw Error('must not run')}}));
});
test('missing fixed Linux executable refuses before launch',async()=>{
 await assert.rejects(readAptUpdates({enabled:true,platform:'linux',exists:()=>false,run:()=>{throw Error('must not run')}}),/update_inventory_unavailable/);
});
test('APT archive inspection counts cached and partial files without deleting',async()=>{
 const root=mkdtempSync(join(tmpdir(),'remcp-apt-cache-'));
 const partial=join(root,'partial');mkdirSync(partial);
 try{
  writeFileSync(join(root,'qa-package_1.2.3_amd64.deb'),'x'.repeat(12));
  writeFileSync(join(root,'epoch_1%3a2.0_all.deb'),'x'.repeat(7));
  writeFileSync(join(root,'README'),'ignored');
  writeFileSync(join(partial,'download.deb'),'x'.repeat(3));
  const cache=await inspectAptCache({root,partialRoot:partial});
  assert.equal(cache.accessible,true);assert.equal(cache.cachedCount,2);assert.equal(cache.cachedBytes,19);
  assert.equal(cache.partialCount,1);assert.equal(cache.partialBytes,3);assert.equal(cache.truncated,false);
  assert.deepEqual(cache.index,[{name:'epoch',version:'1:2.0',architecture:'all'},{name:'qa-package',version:'1.2.3',architecture:'amd64'}]);
  const result=parseAptUpdates('Listing...\nqa-package/stable 1.2.3 amd64 [upgradable from: 1.2.2]\n',{cache});
  assert.equal(result.updates[0].cached,true);assert.equal(result.updates[0].security,false);
 }finally{rmSync(root,{recursive:true,force:true})}
});
