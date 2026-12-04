import test from 'node:test';
import assert from 'node:assert/strict';
import {parseE2eePeerTools} from '../src/cli/e2ee-identity.mjs';

test('read-mode peer tools require an explicit owner allowlist',()=>{
  assert.throws(()=>parseE2eePeerTools('read',undefined),/require an explicit --tools/);
  assert.deepEqual(parseE2eePeerTools('read','read_file,get_system_info'),['read_file','get_system_info']);
  assert.equal(parseE2eePeerTools('control',undefined),undefined);
});

test('reject malformed, duplicate and excessive peer tool grants',()=>{
  for(const raw of ['',',read_file','read_file,','read_file,read_file','read-file',
    Array.from({length:65},(_,i)=>'tool'+i).join(',')]){
    assert.throws(()=>parseE2eePeerTools('read',raw),/Invalid tool allowlist/);
  }
});

test('file-read scope requires an independent explicit file-only allowlist',()=>{
  assert.throws(()=>parseE2eePeerTools('files-read',undefined),/require an explicit --tools/);
  assert.deepEqual(parseE2eePeerTools('files-read','list_directory,read_binary'),['list_directory','read_binary']);
  for(const name of ['write_file','start_process','get_runtime_info','desktop_webrtc_offer','get_system_info']){
    assert.throws(()=>parseE2eePeerTools('files-read',name),/Invalid encrypted file-read tool allowlist/);
  }
});
