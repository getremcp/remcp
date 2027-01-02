import test from 'node:test';
import assert from 'node:assert/strict';
import { browserAction } from '../src/extended/browser-actions.mjs';
import { productionBrowserSessions } from '../src/extended/browser-endpoint.mjs';
import { extendedToolDefinitions } from '../src/extended/catalog.mjs';

// A cached synthetic CDP session, no browser or native input is launched.
function cachedTarget(t) {
  const previousEnv=process.env.NODE_ENV, previousAllowed=process.env.REMCP_BROWSER_ALLOWED_HOSTS;
  process.env.NODE_ENV='production';
  process.env.REMCP_BROWSER_ALLOWED_HOSTS='93.184.215.14';
  const port=19489, endpoint='http://127.0.0.1:'+port, targetId='type-edit-qa';
  const target={id:targetId,url:'https://93.184.215.14/form',
    webSocketDebuggerUrl:'ws://127.0.0.1:'+port+'/devtools/page/'+targetId};
  const calls=[];
  const session={
    url:target.webSocketDebuggerUrl,closed:false,socket:{readyState:1},
    async send(method,params){
      calls.push({method,expression:params?.expression});
      if(method==='Runtime.evaluate'){
        if(params.expression==='location.href')return {result:{value:target.url}};
        if(params.expression.includes("input_method:'synthetic_dom'"))return {result:{value:{
          status:'verified',verified:true,changed:true,tag:'input',input_method:'synthetic_dom',
          trusted_input:false,application_acceptance:'unverified',value_redacted:true,x:0,y:0,width:100,height:25
        }}};
      }
      if(method==='Fetch.disable')return {};
      throw Error('unexpected CDP command '+method);
    },close(){this.closed=true;}
  };
  productionBrowserSessions.set(endpoint+'|'+targetId,{
    session,target,targetId,guardInstalled:true,removeGuard(){},schedule(){}
  });
  t.after(()=>{
    if(previousEnv===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previousEnv;
    if(previousAllowed===undefined)delete process.env.REMCP_BROWSER_ALLOWED_HOSTS;else process.env.REMCP_BROWSER_ALLOWED_HOSTS=previousAllowed;
    productionBrowserSessions.clear();
  });
  return {endpoint,targetId,calls};
}

for(const clear of [false,true])test('type clear='+clear+' uses one target-bound evaluator, never global native keyboard input',async t=>{
  const fixture=cachedTarget(t);
  const result=await browserAction({endpoint:fixture.endpoint,target_id:fixture.targetId,
    action:'type',selector:'#field',text:'QA',clear});
  const receipt=result.structuredContent.result;
  assert.equal(receipt.verified,true);assert.equal(receipt.trusted_input,false);
  assert.equal(receipt.application_acceptance,'unverified');assert.equal(Object.hasOwn(receipt,'value'),false);
  assert.deepEqual(fixture.calls.map(x=>x.method),['Runtime.evaluate','Runtime.evaluate','Runtime.evaluate']);
  assert.equal(fixture.calls[0].expression,'location.href');
  assert.match(fixture.calls[1].expression,/synthetic_dom/);
  assert.match(fixture.calls[1].expression,clear?/"QA",true\]/:/"QA",false\]/);
  assert.equal(fixture.calls[2].expression,'location.href');
});

test('wrong expected origin is rejected before the text evaluator',async t=>{
  const fixture=cachedTarget(t);
  await assert.rejects(browserAction({endpoint:fixture.endpoint,target_id:fixture.targetId,
    action:'type',selector:'#field',text:'QA',expected_origin:'https://other.example'}),/type target origin changed/);
  assert.equal(fixture.calls.filter(x=>x.expression?.includes("input_method:'synthetic_dom'")).length,0);
  assert.equal(fixture.calls.some(x=>x.method==='Input.insertText'),false);
});

test('internal text helpers are not exposed as public browser_action choices',()=>{
  const tool=extendedToolDefinitions.find(item=>item.name==='browser_action');
  assert.ok(tool);assert.equal(tool.inputSchema.properties.action.enum.includes('type_clear'),false);
  assert.equal(tool.inputSchema.properties.action.enum.includes('synthetic_dom'),false);
});
