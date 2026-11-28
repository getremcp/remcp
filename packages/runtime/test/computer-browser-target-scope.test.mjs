import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chooseTarget } from '../src/extended/browser-endpoint.mjs';

test('desktop snapshot must never retry a failed scoped browser read without a target', () => {
  const source = readFileSync(new URL('../src/extended/desktop-computer-snapshot.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /const fallbackResult = await browserSnapshot\(/,
    'an active desktop window must not be replaced by an unrelated CDP page');
});


process.env.REMCP_BROWSER_REMOTE_ENABLED = '1';
const tab = (id, title) => ({ id, title, type:'page', url:'about:blank' });
async function fixture(t, rows) {
  const server = createServer((req, res) => {
    res.writeHead(200, {'content-type':'application/json'});
    res.end(JSON.stringify(rows.map(row => ({
      ...row, webSocketDebuggerUrl:`ws://127.0.0.1:${req.socket.localPort}/devtools/page/${row.id}`,
    }))));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('desktop selection rejects substring-only matches', async t => {
  const endpoint = await fixture(t, [tab('wrong','Report archive')]);
  await assert.rejects(chooseTarget({endpoint,title:'Report'}, {requireUnique:true}), /unique browser page/i);
});

test('desktop selection rejects duplicate exact titles', async t => {
  const endpoint = await fixture(t, [tab('a','Report'),tab('b','Report')]);
  await assert.rejects(chooseTarget({endpoint,title:'Report'}, {requireUnique:true}), /unique browser page/i);
});

test('desktop selection without a title must not choose an arbitrary tab', async t => {
  const endpoint = await fixture(t, [tab('a','Report'),tab('b','Notes')]);
  await assert.rejects(chooseTarget({endpoint}, {requireUnique:true}), /unique browser page/i);
});

test('desktop selection prefers an exact title and retains legacy substring matching for explicit browser calls', async t => {
  const endpoint = await fixture(t, [tab('other','Report archive'),tab('wanted','Report')]);
  assert.equal((await chooseTarget({endpoint,title:'Report'}, {requireUnique:true})).id,'wanted');
  assert.equal((await chooseTarget({endpoint,title:'Report'})).id,'other');
});

test('blocked duplicate title cannot redirect the desktop snapshot to an allowed sibling', async t => {
  const endpoint = await fixture(t, [tab('safe','Report'),{...tab('blocked','Report'),url:'file:///etc/passwd'}]);
  await assert.rejects(chooseTarget({endpoint,title:'Report'}, {requireUnique:true}), /unique browser page/i);
});

test('composite snapshot preserves native result and reports ambiguity without choosing a tab', async t => {
  const endpoint = await fixture(t, [tab('a','Report'),tab('b','Notes')]);
  const previous = process.env.REMCP_CDP_URL;
  process.env.REMCP_CDP_URL = endpoint;
  t.after(() => { if (previous === undefined) delete process.env.REMCP_CDP_URL; else process.env.REMCP_CDP_URL=previous; });
  const { computerSnapshot } = await import('../src/extended/desktop-computer-snapshot.mjs');
  const result = await computerSnapshot({include_browser:true,browser_readiness:true,include_ui:false,include_screenshot:false,include_ocr:false},{
    desktopSessionProbe:async () => ({status:'unavailable',available:false}),
    browserReadinessProbe:async () => ({status:'ready',ready:true,candidate_pages:2}),
  });
  assert.equal(result.structuredContent.browser,undefined);
  assert.equal(result.structuredContent.fallback_chain.browser_dom.available,false);
  assert.match(result.structuredContent.errors.find(error=>error.source==='browser').message,/unique browser page/i);
});

test('explicit title selector reaches a page beyond the unfiltered discovery cap', async t => {
  const crowded = Array.from({length:510}, (_,i) => tab('other-'+i,'Other'));
  const endpoint = await fixture(t, [...crowded,tab('wanted','Unique QA report')]);
  assert.equal((await chooseTarget({endpoint,title:'Unique QA report'})).id,'wanted');
});

test('explicit URL selector is applied before the discovery cap', async t => {
  const crowded = Array.from({length:510}, (_,i) => tab('other-'+i,'Other'));
  const endpoint = await fixture(t, [...crowded,{...tab('wanted','QA'),url:'https://example.test/unique-qa'}]);
  assert.equal((await chooseTarget({endpoint,url_contains:'/unique-qa'})).id,'wanted');
});

test('scoped browser reads verify live title and full URL before and after the callback',async t=>{
 const {withTarget}=await import('../src/extended/browser-session.mjs');
 const {productionBrowserSessions}=await import('../src/extended/browser-endpoint.mjs');
 const previous=process.env.NODE_ENV;process.env.NODE_ENV='production';
 t.after(()=>{if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;productionBrowserSessions.clear();});
 const endpoint=await fixture(t,[tab('scoped','Report')]);
 for(const fault of ['title-before','title-after','url-before','url-after','healthy']){
  const target={...tab('scoped','Report'),webSocketDebuggerUrl:endpoint.replace('http:','ws:')+'/devtools/page/scoped'};
  let calls=0,invoked=false;
  const session={closed:false,socket:{readyState:1},url:target.webSocketDebuggerUrl,close(){this.closed=true;},async send(method,payload){
   if(method==='Fetch.disable')return {};
   assert.equal(method,'Runtime.evaluate');calls++;
   const title=fault==='title-before'||fault==='title-after'&&calls===2?'Other':'Report';
   const url=fault==='url-before'||fault==='url-after'&&calls===2?'about:blank#other':'about:blank';
   return {result:{value:payload.expression==='location.href'?url:{url,title}}};
  }};
  productionBrowserSessions.set(endpoint+'|scoped',{target,targetId:target.id,session,guardInstalled:true,removeGuard(){},schedule(){}});
  const read=withTarget({endpoint,title:'Report'},async()=>{invoked=true;return 'scope-verified';},{requireUnique:true});
  if(fault==='healthy'){assert.equal(await read,'scope-verified');assert.equal(invoked,true);}
  else{await assert.rejects(read,/target identity changed|target origin changed/);assert.equal(invoked,fault.endsWith('after'));assert.equal(session.closed,true);}
 }
});
