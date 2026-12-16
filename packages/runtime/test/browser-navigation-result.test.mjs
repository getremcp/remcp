import test from 'node:test';
import assert from 'node:assert/strict';
import { requireSuccessfulBrowserNavigation } from '../src/extended/browser-navigation-result.mjs';
import { classifyRuntimeToolError } from '../src/error-classes.mjs';

test('successful CDP navigation has no failure', () => {
  assert.doesNotThrow(() => requireSuccessfulBrowserNavigation({frameId:'frame'}));
  assert.doesNotThrow(() => requireSuccessfulBrowserNavigation({frameId:'frame',errorText:''}));
});

test('Chrome errorText is a failure without leaking URL or response details', () => {
  const result = {frameId:'frame',errorText:'net::ERR_ABORTED https://example.test/private?q=secret'};
  assert.throws(() => requireSuccessfulBrowserNavigation(result), error => {
    assert.equal(error.message, 'Browser navigation failed: Chrome reported an unsuccessful navigation');
    assert.equal(classifyRuntimeToolError(error, 'browser_navigate'), 'browser_navigation_failed');
    assert.doesNotMatch(error.message, /private|secret|example/);
    return true;
  });
});

test('new-tab navigation honors wait=false and releases event subscriptions for same-document navigation', async () => {
  const { navigateBrowserPage } = await import('../src/extended/browser-navigation-result.mjs');
  let waits=0,aborts=0;
  const session={send:async()=>({frameId:'frame'}),waitFor:(_name,_ms,signal)=>{
    waits++;return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>{aborts++;reject(new Error('aborted'));},{once:true}));
  }};
  await navigateBrowserPage(session,'https://example.test/',{wait:false,timeoutMs:1000});
  assert.equal(waits,0);
  await navigateBrowserPage(session,'https://example.test/#same',{timeoutMs:1000});
  assert.equal(waits,1);assert.equal(aborts,1);
  session.send=async()=>{throw new Error('CDP websocket closed');};
  await assert.rejects(navigateBrowserPage(session,'https://example.test/',{timeoutMs:1000}),/closed/);
  assert.equal(waits,2);assert.equal(aborts,2);
});

test('history readiness bounds individual CDP calls and stops on a closed socket', async () => {
  const { waitForHistoryReady }=await import('../src/extended/browser-read.mjs');
  const budgets=[];
  const session={send:async(_method,_params,_sessionId,budget)=>{
    budgets.push(budget);return {result:{value:{url:'https://example.test/',ready:'complete'}}};
  }};
  assert.equal(await waitForHistoryReady(session,'https://example.test/',75),true);
  assert.equal(budgets.length,1);assert.ok(budgets[0]>0&&budgets[0]<=75);
  let attempts=0;
  session.send=async()=>{attempts++;throw new Error('CDP websocket closed');};
  await assert.rejects(waitForHistoryReady(session,null,1000),/closed/);
  assert.equal(attempts,1);
});
