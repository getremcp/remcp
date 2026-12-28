import test from 'node:test';
import assert from 'node:assert/strict';
import {notification} from '../src/extended/desktop-windows.mjs';

test('Windows popup keeps its requested lifetime inside a bounded PowerShell timeout',async()=>{
  for(const [requested,seconds] of [[undefined,5],[0,1],[5,5],[15,15],[16.9,16],[60,60],[999,60]]) {
    let calls=0;
    const response=await notification({title:"QA's test",message:"don't repeat",timeout_seconds:requested},{
      runPowerShellFn:async(script,options)=>{
        calls++;
        assert.ok(script.includes("Popup('don''t repeat',"+seconds+",'QA''s test',0x40)"));
        assert.equal(options.label,'notification');
        assert.equal(options.timeout,Math.max(15_000,seconds*1000+10_000));
      }
    });
    assert.equal(calls,1);
    assert.equal(response.content[0].text,'Notification sent.');
  }
});

test('Windows notifications propagate launch failures without replay',async()=>{
  let calls=0;
  await assert.rejects(notification({message:'test',timeout_seconds:30},{
    runPowerShellFn:async()=>{calls++;throw Error('popup unavailable');}
  }),/popup unavailable/);
  assert.equal(calls,1);
});
