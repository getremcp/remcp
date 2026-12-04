import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseAptUpdates,readAptUpdates} from '../src/tools/maintenance-updates.mjs';
test('parses exact cached available versions and never labels cache as current',()=>{
 const result=parseAptUpdates('Listing...\ndocker-ce/stable 5:29.10.1-1~ubuntu.26.04 amd64 [upgradable from: 5:29.10.0-1~ubuntu.26.04]\n');
 assert.equal(result.source,'local-apt-cache');assert.equal(result.freshness,'not_verified');
 assert.deepEqual(result.updates,[{name:'docker-ce',installed:'5:29.10.0-1~ubuntu.26.04',available:'5:29.10.1-1~ubuntu.26.04',architecture:'amd64'}]);
 assert.equal(result.mutated,false);
 assert.equal(parseAptUpdates('Listing...\n').count,0);
});
test('unknown output is not mistaken for no updates',()=>{
 for(const bad of ['','Error: could not open','Listing...\nmalformed','Listing...\nfoo/repo 1.0 amd64 [upgradable from: secret value]'])assert.throws(()=>parseAptUpdates(bad));
});
test('uses fixed executable and arguments, bounded timeout, never a shell or update/install',async()=>{
 let call;
 const result=await readAptUpdates({enabled:true,platform:'linux',exists:()=>true,run:async(...args)=>{call=args;return {stdout:'Listing...\n'}}});
 assert.equal(call[0],'/usr/bin/apt');assert.deepEqual(call[1],['list','--upgradable']);assert.equal(call[2].shell,false);assert.equal(call[2].timeout,10000);assert.equal(result.count,0);
 await assert.rejects(readAptUpdates({enabled:false,platform:'linux',run:()=>{throw Error('must not run')}}));
 await assert.rejects(readAptUpdates({enabled:true,platform:'darwin',run:()=>{throw Error('must not run')}}));
});

test('missing fixed Linux executable refuses before launch',async()=>{
 await assert.rejects(readAptUpdates({enabled:true,platform:'linux',exists:()=>false,run:()=>{throw Error('must not run')}}),/update_inventory_unavailable/);
});
