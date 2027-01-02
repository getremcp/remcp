import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyWindowsDesktopSession,
  guardWindowsDesktopTool,
} from '../src/extended/desktop-windows-session.mjs';

for (const status of [
  { status:'unknown', available:null, reason:'session_probe_failed' },
  classifyWindowsDesktopSession({ sessionId:'1', userInteractive:true }),
  null,
]) {
  test(`unverified desktop (${status?.reason ?? 'missing'}) is blocked without false sign-in guidance`, async () => {
    let calls=0;
    const guarded=guardWindowsDesktopTool(async () => { calls++; }, {
      platform:'win32', probe:async () => status,
    });
    await assert.rejects(() => guarded(), error => {
      assert.match(error.message, /could not verify the interactive Windows desktop/i);
      assert.match(error.message, /retry/i);
      assert.doesNotMatch(error.message, /sign in/i);
      return true;
    });
    assert.equal(calls,0);
  });
}

for (const session of [
  { sessionId:0, userInteractive:true },
  { sessionId:1, userInteractive:false },
]) {
  test(`confirmed unavailable desktop (${session.sessionId}) keeps sign-in guidance`, async () => {
    let calls=0;
    const status=classifyWindowsDesktopSession(session);
    const guarded=guardWindowsDesktopTool(async () => { calls++; }, {
      platform:'win32', probe:async () => status,
    });
    await assert.rejects(() => guarded(), error => {
      assert.ok(error.message.includes(status.reason));
      assert.match(error.message, /sign in to an interactive Windows desktop/i);
      return true;
    });
    assert.equal(calls,0);
  });
}

test('verified interactive desktop continues to execute the guarded operation once', async () => {
  let calls=0;
  const guarded=guardWindowsDesktopTool(async value => { calls++; return value; }, {
    platform:'win32', probe:async () => classifyWindowsDesktopSession({sessionId:1,userInteractive:true,inputDesktop:true}),
  });
  assert.equal(await guarded('ok'),'ok');
  assert.equal(calls,1);
});
