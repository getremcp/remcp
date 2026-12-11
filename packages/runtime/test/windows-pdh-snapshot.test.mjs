import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePdhCsv,createWindowsPdhSampler} from '../src/tools/windows-pdh-snapshot.mjs';
import {parseWindowsTypeperfRates} from '../src/tools/hardware-sensors.mjs';
const read='\\\\HOST\\PhysicalDisk(_Total)\\Disk Read Bytes/sec';
const write='\\\\HOST\\PhysicalDisk(_Total)\\Disk Write Bytes/sec';
const gpu='\\\\HOST\\GPU Engine(pid_1_luid_0x0_0x1_phys_0_eng_0_engtype_3D)\\Utilization Percentage';
const csv=(h,v)=>[h,v].map(r=>r.map(x=>'"'+x+'"').join(',')).join('\r\n');
test('shared PDH snapshot maps disk columns by counter name, not position',()=>{
 const text=csv(['(PDH-CSV 4.0)',gpu,write,read],['time','0','12.5','0']);
 assert.equal(parsePdhCsv(text).headers.length,4);
 assert.deepEqual(parseWindowsTypeperfRates(text),{readBytesPerSecond:0,writeBytesPerSecond:13});
 assert.equal(parseWindowsTypeperfRates(csv(['(PDH-CSV 4.0)',read,read,write],['time','0','0','1'])),null);
});
test('concurrent snapshot requests use one bounded process, then collect a fresh sample',async()=>{
 let calls=0;
 const sample=createWindowsPdhSampler({run:async(_file,args,opts)=>{
  calls++;assert.equal(args.length,10);assert.equal(opts.timeout,8500);
  return {stdout:csv(['(PDH-CSV 4.0)',read,write],['time','0','1'])};
 }});
 const [a,b]=await Promise.all([sample(),sample()]);
 assert.equal(calls,1);assert.deepEqual(a,b);assert.ok(a.stdout);
 await sample();assert.equal(calls,2);
});
test('failed or timed out PDH results are unavailable, never zero',async()=>{
 const sample=createWindowsPdhSampler({run:async()=>{throw Object.assign(new Error('timeout'),{killed:true});}});
 const r=await sample();assert.equal(r.stdout,null);assert.equal(r.timedOut,true);
});
