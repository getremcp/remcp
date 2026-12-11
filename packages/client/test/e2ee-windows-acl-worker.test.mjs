import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createAclLineVerifier} from '../src/cli/windows-file-read/storage-acl-worker.mjs';
function worker(script,timeoutMs=1000){
 const child=spawn(process.execPath,['-e',script],{stdio:['pipe','pipe','ignore']});
 return {child,verifier:createAclLineVerifier(child,{timeoutMs})};
}
const input={owner:'fixture',grant:'fixture-child',registry:'fixture-registry',requireAnchor:true};
test('ACL worker always asks again, accepts exact replies, and never caches previous permission',async t=>{
 const {child,verifier}=worker("let i=0;require('node:readline').createInterface({input:process.stdin}).on('line',line=>console.log(JSON.parse(line).requestId+' '+(++i===2?'ACL_DENIED':'ACL_OK')))");
 t.after(()=>verifier.close());
 assert.equal(await verifier.check(input),true);
 await assert.rejects(verifier.check(input),/acl_refused/);
 assert.equal(await verifier.check(input),true);
 assert.equal(child.killed,false);
});
test('ACL worker validates anchor digest and refuses malformed response',async t=>{
 const digest='a'.repeat(64);
 const {verifier}=worker("let i=0;require('node:readline').createInterface({input:process.stdin}).on('line',line=>console.log(JSON.parse(line).requestId+' '+(++i===1?'ACL_OK "+digest+"':'ACL_OK wrong')))");
 t.after(()=>verifier.close());
 assert.equal(await verifier.check({...input,readAnchor:true}),digest);
 await assert.rejects(verifier.check({...input,readAnchor:true}),/acl_refused/);
 await assert.rejects(verifier.check(input),/acl_refused/);
});
test('ACL worker bounds concurrency, time and input; close rejects pending work',async t=>{
 const {verifier}=worker("require('node:readline').createInterface({input:process.stdin}).on('line',()=>{})",100);
 t.after(()=>verifier.close());
 await assert.rejects(verifier.check({extra:'x'.repeat(9000)}),/acl_refused/);
 const first=verifier.check(input);await assert.rejects(verifier.check(input),/acl_refused/);
 await assert.rejects(first,/acl_refused/);
 await assert.rejects(verifier.check(input),/acl_refused/);
 const other=worker("require('node:readline').createInterface({input:process.stdin}).on('line',()=>{})");
 t.after(()=>other.verifier.close());
 const pending=other.verifier.check(input);other.verifier.close();await assert.rejects(pending,/acl_refused/);
});
test('ACL worker fails closed on unexpected output and process exit',async t=>{
 for(const script of ["console.log('unexpected')","process.exit(1)","require('node:readline').createInterface({input:process.stdin}).on('line',()=>console.log('x'.repeat(1000)))"]){
  const {verifier}=worker(script);t.after(()=>verifier.close());
  await assert.rejects(verifier.check(input),/acl_refused/);
  await assert.rejects(verifier.check(input),/acl_refused/);
 }
});

test('ACL request validates the exact Windows owner path and canonical registry namespace',async()=>{
 const {validWindowsStorageAclRequest}=await import('../src/cli/windows-file-read/storage-acl.mjs');
 const owner='C:\\Users\\QA\\profile',grant=owner+'\\windows-file-read-v1',registry='Software\\ReMCP\\WindowsFileReadV1\\'+'a'.repeat(64);
 const valid={owner,grant,registry,requireAnchor:true,readAnchor:true};
 assert.equal(validWindowsStorageAclRequest(valid),true);
 for(const other of [{registry:registry.replaceAll('\\','\\\\')},{registry:registry+'\\other'},{registry:registry.replace('ReMCP','Other')},{grant:'C:\\elsewhere'},{requireAnchor:false},{owner:'relative'}])
  assert.equal(validWindowsStorageAclRequest({...valid,...other}),false);
});
test('a late successful ACL reply from an earlier request cannot authorize the next check',async t=>{
 const script="let old=null;require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);if(old===null){old=q.requestId||'';console.log((old?old+' ':'')+'ACL_OK');}else{console.log((old?old+' ':'')+'ACL_OK');}})";
 const {child,verifier}=worker(script);
 t.after(()=>verifier.close());
 assert.equal(await verifier.check(input),true);
 await assert.rejects(verifier.check(input),/acl_refused/);
 assert.equal(child.killed,true);
 await assert.rejects(verifier.check(input),/acl_refused/);
});
test('ACL transport generates fresh request IDs and accepts fragmented exact replies',async t=>{
 const script="const ids=new Set();require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);if(!/^[a-f0-9]{32}$/.test(q.requestId)||ids.has(q.requestId))process.exit(1);ids.add(q.requestId);const r=q.requestId+' ACL_OK\\r\\n';process.stdout.write(r.slice(0,12));setTimeout(()=>process.stdout.write(r.slice(12)),1);})";
 const {verifier}=worker(script);
 t.after(()=>verifier.close());
 await assert.rejects(verifier.check({...input,requestId:'a'.repeat(32)}),/acl_refused/);
 for(let i=0;i<32;i++)assert.equal(await verifier.check(input),true);
});
test('ACL transport refuses mismatched reply shapes, even with a current request ID',async t=>{
 for(const response of ['ACL_DENIED '+'a'.repeat(64),'ACL_OK '+'a'.repeat(64),'ACL_OK  extra','ACL_OK\nACL_OK']){
  const script="require('node:readline').createInterface({input:process.stdin}).on('line',line=>console.log(JSON.parse(line).requestId+' '+ "+JSON.stringify(response)+"))";
  const {verifier}=worker(script);t.after(()=>verifier.close());
  await assert.rejects(verifier.check(input),/acl_refused/);
  await assert.rejects(verifier.check(input),/acl_refused/);
 }
});
