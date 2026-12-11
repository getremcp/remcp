import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,open,rename,writeFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {freshWorkspace,body} from './helpers.mjs';
const sandbox=freshWorkspace('isolated-binding'),root=join(sandbox,'approved');
await mkdir(root);
process.env.REMCP_RUNTIME_ALLOWED_ROOTS=root;
const {readFileTool,hashFileTool,getFileInfoTool}=await import('../src/tools/files-read-traversal.mjs');
const {readBinaryTool}=await import('../src/tools/files-write-edit.mjs');
const {isolatedFileDirectory}=await import('../src/tools/isolated-file-directory.mjs');
const extra={isolatedFiles:true};
const linux={skip:process.platform!=='linux'};
async function fixture(name){
 const parent=join(root,name),outside=join(sandbox,name+'-moved');
 await mkdir(parent);const file=join(parent,'fixture.txt');await writeFile(file,'synthetic confidential fixture');
 const handle=await open(file,'r'),proto=Object.getPrototypeOf(handle);await handle.close();
 return {parent,outside,file,proto};
}
for(const [name,run] of [
 ['text',f=>readFileTool({path:f},extra)],
 ['binary',f=>readBinaryTool({path:f,offset_bytes:0,length_bytes:8},extra)],
 ['hash',f=>hashFileTool({path:f,algorithm:'sha256'},extra)],
]){
 test('isolated '+name+' refuses parent moved after reading starts',linux,async t=>{
  const {parent,outside,file,proto}=await fixture(name);
  const original=proto.read;let moved=false;
  t.mock.method(proto,'read',async function(...args){
   const value=await original.apply(this,args);
   if(value.bytesRead>0&&!moved){moved=true;await rename(parent,outside);await mkdir(parent);await writeFile(file,'replacement fixture');}
   return value;
  });
  await assert.rejects(run(file),/changed|binding|scope|unavailable/i);
  assert.equal(moved,true);
 });
}
for(const format of [undefined,'json','json-page']){
 test('isolated directory '+String(format)+' refuses moved parent before returning rows',linux,async t=>{
  const {parent,outside,proto}=await fixture('list-'+String(format));
  const target=await stat(parent);const original=proto.stat;let moved=false;
  t.mock.method(proto,'stat',async function(...args){
   const info=await original.apply(this,args);
   if(!moved&&info.isDirectory()&&String(info.ino)===String(target.ino)){
    moved=true;await rename(parent,outside);await mkdir(parent);await writeFile(join(parent,'replacement.txt'),'new fixture');
   }
   return info;
  });
  await assert.rejects(isolatedFileDirectory({path:parent,depth:1,...(format?{format}:{})}),/changed|binding|scope|unavailable/i);
  assert.equal(moved,true);
 });
}
test('isolated metadata refuses parent moved after opening descriptor',linux,async t=>{
 const {parent,outside,file,proto}=await fixture('metadata');
 const target=await stat(file),original=proto.stat;let moved=false;
 t.mock.method(proto,'stat',async function(...args){
  const info=await original.apply(this,args);
  if(!moved&&info.isFile()&&String(info.ino)===String(target.ino)){
   moved=true;await rename(parent,outside);await mkdir(parent);await writeFile(file,'new fixture');
  }
  return info;
 });
 await assert.rejects(getFileInfoTool({path:file},extra),/changed|binding|scope|unavailable/i);
 assert.equal(moved,true);
});
test('isolated operations still return valid exact-path data',linux,async()=>{
 const {parent,file}=await fixture('positive');
 assert.match(body(await readFileTool({path:file},extra)),/synthetic confidential fixture/);
 assert.equal(JSON.parse(body(await getFileInfoTool({path:file},extra))).path,file);
 assert.equal(JSON.parse(body(await readBinaryTool({path:file,offset_bytes:0,length_bytes:8},extra))).path,file);
 assert.match(body(await hashFileTool({path:file,algorithm:'sha256'},extra)),/sha256 [a-f0-9]{64}/);
 assert.equal(JSON.parse(body(await isolatedFileDirectory({path:parent,format:'json'}))).entries[0].name,'fixture.txt');
});

test('binding rejects root replacement even when identical path and contents are restored',linux,async t=>{
 const {assertIsolatedBinding}=await import('../src/tools/isolated-file-binding.mjs');
 const {parent,outside,file}=await fixture('root-replaced');
 const base=await open(parent,'r'),leaf=await open(file,'r');
 t.after(()=>Promise.all([base.close(),leaf.close()]));
 const proof=await assertIsolatedBinding(file,leaf,parent,base);
 await rename(parent,outside);await mkdir(parent);await writeFile(file,'synthetic confidential fixture');
 await assert.rejects(assertIsolatedBinding(file,leaf,parent,base,proof),/binding/);
 const replacement=await open(file,'r');t.after(()=>replacement.close());
 await assert.rejects(assertIsolatedBinding(file,replacement,parent,base),/binding/);
});
test('binding rejects nested different mounts without privileged mount operations',linux,async t=>{
 const {assertIsolatedBinding}=await import('../src/tools/isolated-file-binding.mjs');
 let base,leaf;
 try{base=await open('/dev','r');leaf=await open('/dev/shm','r');}
 catch{await base?.close();await leaf?.close();t.skip('separate standard Linux tmpfs mount unavailable');return;}
 t.after(()=>Promise.all([base.close(),leaf.close()]));
 const {readFile}=await import('node:fs/promises');
 const id=async h=>/^mnt_id:\s*([0-9]+)$/m.exec(await readFile('/proc/self/fdinfo/'+h.fd,'utf8'))?.[1];
 if(!await id(base)||!await id(leaf)||await id(base)===await id(leaf)){t.skip('standard nested mount unavailable');return;}
 await assert.rejects(assertIsolatedBinding('/dev/shm',leaf,'/dev',base),/binding/);
});
test('metadata and all file content tools refuse a special non-file entry',linux,async t=>{
 const {spawnSync}=await import('node:child_process');
 const {parent}=await fixture('special');
 const fifo=join(parent,'fifo');
 if(spawnSync('mkfifo',[fifo]).status!==0){t.skip('mkfifo unavailable');return;}
 for(const invoke of [()=>getFileInfoTool({path:fifo},extra),()=>readFileTool({path:fifo},extra),
  ()=>hashFileTool({path:fifo},extra),()=>readBinaryTool({path:fifo,offset_bytes:0,length_bytes:1},extra)])
  await assert.rejects(invoke());
});
test('binding refuses leaf moved while the final root check is running',linux,async t=>{
 const {assertIsolatedBinding}=await import('../src/tools/isolated-file-binding.mjs');
 const {parent,file}=await fixture('late-move');
 const base=await open(parent,'r'),leaf=await open(file,'r');
 t.after(()=>Promise.all([base.close(),leaf.close()]));
 let calls=0,moved=false;
 const original=base.stat.bind(base);
 t.mock.method(base,'stat',async(...args)=>{
  if(++calls===3){await rename(file,join(parent,'moved.txt'));moved=true;}
  return original(...args);
 });
 await assert.rejects(assertIsolatedBinding(file,leaf,parent,base),/binding/);
 assert.equal(moved,true);
});
test('literal dot-prefix directory names are not parent traversal',linux,async()=>{
 const {parent,file}=await fixture('..literal');
 assert.match(body(await readFileTool({path:file},extra)),/synthetic confidential fixture/);
 assert.equal(JSON.parse(body(await isolatedFileDirectory({path:parent,format:'json'}))).entries[0].name,'fixture.txt');
 await assert.rejects(readFileTool({path:parent+'/../..'},extra));
 await assert.rejects(readFileTool({path:root+'/../outside'},extra));
});
