import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createWindowsWebRtcInput} from '../src/extended/desktop-windows-webrtc-input.mjs';

// The actual worker/receipt path is exercised, but the child transport is
// entirely in-memory. No process, desktop input or native helper executes.
function fakeChild(reply,stats){
 const child=new EventEmitter();
 child.stdin=new EventEmitter();
 child.stdout=new EventEmitter();
 child.stderr=new EventEmitter();
 child.stdout.setEncoding=()=>{};
 let closed=false;
 const close=()=>{if(!closed){closed=true;queueMicrotask(()=>child.emit('close',0,null));}};
 child.stdin.end=close;
 child.kill=()=>{stats.kills++;close();};
 child.stdin.write=(line,cb)=>{
  stats.writes++;
  const payload=JSON.parse(line);
  assert.equal(payload.kind,'pointer');
  cb?.();
  queueMicrotask(()=>child.stdout.emit('data',reply(payload.seq)));
  return true;
 };
 return child;
}
async function receipt(reply,reject,seq=1){
 const stats={spawns:0,writes:0,kills:0};
 const input=createWindowsWebRtcInput({
  spawnFn:(_exe,_args,options)=>{
   stats.spawns++;
   assert.equal(options.shell,false);
   return fakeChild(reply,stats);
  },
  deadlineMs:500,idleMs:500,
 });
 try{
  const result=input.dispatch({seq,kind:'pointer',op:'move',x:0.5,y:0.5});
  if(reject)await assert.rejects(result,reject);
  else await result;
 }finally{await input.close();}
 assert.deepEqual(stats,{spawns:1,writes:1,kills:0},'no second dispatch or process replay');
}

test('canonical success LF',()=>receipt(seq=>'{"seq":'+seq+',"ok":true}\n'));
test('canonical success CRLF and max seq',()=>receipt(seq=>'{"seq":'+seq+',"ok":true}\r\n',null,2147483647));
test('canonical known refusal',()=>receipt(seq=>'{"seq":'+seq+',"ok":false}\r\n',/^Error: Windows input was refused$/));
test('canonical higher integrity refusal',()=>receipt(seq=>'{"seq":'+seq+',"ok":false,"reason":"higher_integrity"}\r\n',/higher_integrity \(UIPI\)/));

const invalids=[
 ['duplicate ok','{"seq":1,"ok":false,"ok":true}'],
 ['escaped duplicate ok','{"seq":1,"ok":false,"\\u006fk":true}'],
 ['duplicate seq','{"seq":99,"seq":1,"ok":true}'],
 ['escaped duplicate seq','{"seq":99,"\\u0073eq":1,"ok":true}'],
 ['duplicate refusal reason','{"seq":1,"ok":false,"reason":"other","reason":"higher_integrity"}'],
 ['escaped duplicate refusal reason','{"seq":1,"ok":false,"reason":"other","\\u0072eason":"higher_integrity"}'],
 ['wrong seq','{"seq":2,"ok":true}'],
 ['extra field','{"seq":1,"ok":true,"reason":"higher_integrity"}'],
 ['reordered keys','{"ok":true,"seq":1}'],
 ['leading whitespace',' {"seq":1,"ok":true}'],
 ['trailing whitespace','{"seq":1,"ok":true} '],
 ['infix whitespace','{"seq":1, "ok":true}'],
 ['decimal seq','{"seq":1.0,"ok":true}'],
 ['exponent seq','{"seq":1e0,"ok":true}'],
 ['escaped key without duplicate','{"\\u0073eq":1,"ok":true}'],
 ['string ok','{"seq":1,"ok":"true"}'],
 ['unknown denial reason','{"seq":1,"ok":false,"reason":"unknown"}'],
 ['double carriage return','{"seq":1,"ok":true}\r\r'],
 ['multiple messages in one chunk','{"seq":1,"ok":true}\n{"seq":1,"ok":false}'],
 ['malformed JSON','{"seq":1,"ok":true'],
];
for(const [name,line] of invalids){
 test('rejects '+name+' without replay',()=>receipt(()=>line+'\n',/Invalid Windows input acknowledgement/));
}
