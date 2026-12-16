import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { freshWorkspace, body, isError } from './helpers.mjs';

const root=freshWorkspace('read-parent-alias');
const real=join(root,'real'), alias=join(root,'alias');
mkdirSync(real);
writeFileSync(join(real,'file.txt'),'known content');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
writeFileSync(join(real,'test.png'),png);
if(process.platform==='linux'){
  symlinkSync(real,alias,'dir');
  symlinkSync(join(real,'test.png'),join(real,'leaf.png'));
}
const {invokeTool}=await import('../src/invoke.mjs');
const linux={skip:process.platform!=='linux'};
test('read_image follows a parent directory alias in unrestricted mode',linux,async()=>{
  const result=await invokeTool('read_image',{path:join(alias,'test.png')});
  assert.equal(isError(result),false,body(result));
  assert.equal(result.content.find(p=>p.type==='image')?.data,png.toString('base64'));
});
test('read_file and hash_file work through the same parent alias',linux,async()=>{
  const read=await invokeTool('read_file',{path:join(alias,'file.txt')});
  assert.equal(isError(read),false,body(read));
  assert.match(body(read),/known content/);
  const hash=await invokeTool('hash_file',{path:join(alias,'file.txt')});
  assert.equal(isError(hash),false,body(hash));
  assert.match(body(hash),/sha256 [0-9a-f]{64}/);
});
test('get_file_info matches explicit reads through an unrestricted parent alias',linux,async()=>{
  const file=join(alias,'file.txt');
  const result=await invokeTool('get_file_info',{path:file});
  assert.equal(isError(result),false,body(result));
  const info=JSON.parse(body(result));
  assert.equal(info.type,'file');
  assert.equal(info.size,Buffer.byteLength('known content'));
  assert.equal(info.lineCount,1);
  assert.equal(isError(await invokeTool('get_file_info',{path:join(alias,'leaf.png')})),true);
  assert.equal(isError(await invokeTool('get_file_info',{path:alias})),true);
});

test('read_image still rejects a symlink leaf after parent resolution',linux,async()=>{
  assert.equal(isError(await invokeTool('read_image',{path:join(alias,'leaf.png')})),true);
});
test('non-directory parent is still an error',linux,async()=>{
  assert.equal(isError(await invokeTool('read_image',{path:join(real,'file.txt','test.png')})),true);
});

test('permission mutation does not inherit the read-only alias fallback',linux,async()=>{
  const file=join(real,'file.txt');
  const before=statSync(file).mode & 0o777;
  const mode=before===0o600 ? '644' : '600';
  const result=await invokeTool('set_permissions',{path:join(alias,'file.txt'),mode});
  assert.equal(isError(result),true,body(result));
  assert.equal(statSync(file).mode & 0o777,before);
});

test('binary chunks are byte-identical through a parent alias',linux,async()=>{
  const result=await invokeTool('read_binary',{path:join(alias,'test.png'),offset_bytes:0,length_bytes:1024});
  assert.equal(isError(result),false,body(result));
  assert.equal(JSON.parse(body(result)).data,png.toString('base64'));
});

test('image, text, binary and hash reads reject FIFO without blocking',linux,()=>{
  const fifo=join(real,'pipe.png');
  assert.equal(spawnSync('mkfifo',[fifo]).status,0);
  // A subprocess deadline makes a regression safe: an unguarded blocking open
  // cannot hang the main test runner indefinitely.
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import assert from 'node:assert/strict';
    import { invokeTool } from './src/invoke.mjs';
    for (const name of ['read_image','read_file','read_binary','hash_file']) {
      const result=await invokeTool(name,{path:process.argv[1]});
      assert.equal(result.isError,true,name);
      assert.match(result.content[0].text,/not a regular file/);
    }
  `,fifo],{cwd:new URL('../',import.meta.url),encoding:'utf8',timeout:5000,env:{...process.env}});
  assert.equal(child.error,undefined,child.error?.message);
  assert.equal(child.status,0,child.stderr);
});

test('mutation previews do not inherit explicit read-only parent alias behavior',linux,async()=>{
 const file=join(alias,'file.txt');
 const actions=[
  ['edit_block',{file_path:file,old_string:'known content',new_string:'changed',dry_run:true}],
  ['replace_lines',{file_path:file,start_line:1,end_line:1,content:'changed',dry_run:true}],
  ['apply_patch',{path:file,patch:'--- a/file.txt\n+++ b/file.txt\n@@ -1 +1 @@\n-known content\n+changed\n',dry_run:true}],
 ];
 for(const [name,args] of actions){
  const result=await invokeTool(name,args);
  assert.equal(isError(result),true,name+': '+body(result));
 }
 assert.match(body(await invokeTool('read_file',{path:join(real,'file.txt')})),/known content/);
});
