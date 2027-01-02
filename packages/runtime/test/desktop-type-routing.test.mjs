import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {routeComputerType,hasExplicitBrowserTypeTarget,isTerminalBrowserTypeError} from '../src/extended/desktop-type-routing.mjs';
import {applySchemaRules} from '../src/extended/catalog-rules.mjs';

const ok={structuredContent:{result:{verified:true,trusted_input:false,input_method:'synthetic_dom'}}};
function scene(args,options={}){
  const calls=[];
  const target=args.target||args.target_type||'auto';
  const hasUi=Boolean(args.label!=null||args.id||args.name||args.role||args.automation_id||args.automationId);
  const pinnedUi=target==='auto'&&Boolean(args.id||args.automation_id||args.automationId);
  const hasBrowser=Boolean(args.selector||args.browser_text||args.name);
  const deps={
    target,hasUi,pinnedUi,hasBrowser,
    typeNative:async params=>{calls.push({kind:'native',params});if(options.nativeError&&params.method==='accessibility')throw Error('native semantic unavailable');return {native:true};},
    windowTextArgs:()=>({title:args.title||args.window_title,window_id:args.window_id,text:args.text,window:true}),
    browserAvailable:async()=>{calls.push({kind:'available'});if(options.probeError)throw Error('probe failed');return options.available!==false;},
    typeBrowser:async()=>{calls.push({kind:'browser'});if(options.browserError)throw Error(options.browserError);return Object.hasOwn(options,'result')?options.result:ok;},
    staleUiError:()=>Error('pinned UI target stale'),
  };
  return {calls,run:()=>routeComputerType(args,deps),deps};
}
const kinds=s=>s.calls.map(x=>x.kind);
const terminal=err=>isTerminalBrowserTypeError(err)&&/no native fallback/.test(err.message);
test('auto title+CSS selector pins browser before any native action',async()=>{
  const s=scene({title:'QA Tab',selector:'#message',text:'QA'});assert.deepEqual(await s.run(),ok);
  assert.deepEqual(kinds(s),['available','browser']);
});
for(const msg of ['Browser safety guard failed: page prevented synthetic beforeinput','Browser safety guard failed: type outcome may be partial','Browser safety guard failed: rich contenteditable is unsupported']){
  test('pinned browser error is terminal: '+msg,async()=>{
    const s=scene({title:'QA Tab',selector:'#message',text:'QA'},{browserError:msg});
    await assert.rejects(s.run(),err=>terminal(err)&&err.message.includes(msg));
    assert.deepEqual(kinds(s),['available','browser']);
  });
}
for(const result of [{isError:true},null,undefined])test('failed or missing browser result never replays to native: '+String(result),async()=>{
  const s=scene({title:'QA Tab',selector:'#message',text:'QA'},{result});
  await assert.rejects(s.run(),terminal);assert.deepEqual(kinds(s),['available','browser']);
});
test('pinned browser unavailable has no native/window fallback',async()=>{
  const s=scene({title:'QA Tab',selector:'#message',text:'QA'},{available:false});
  await assert.rejects(s.run(),err=>terminal(err)&&/unavailable/.test(err.message));
  assert.deepEqual(kinds(s),['available']);
});
test('pinned browser capability exception is terminal before native input',async()=>{
  const s=scene({selector:'#message',title:'QA Tab',text:'QA'},{probeError:true});
  await assert.rejects(s.run(),terminal);assert.deepEqual(kinds(s),['available']);
});
for(const [field,value] of [['expected_origin','https://qa.example'],['target_id','page-id'],['endpoint','http://127.0.0.1:9222'],['url_contains','/form'],['browser_text','Message']]){
  test(field+' explicitly pins browser even with shared name',async()=>{
    const s=scene({title:'QA Tab',name:'Message',text:'QA',[field]:value});
    assert.deepEqual(await s.run(),ok);assert.deepEqual(kinds(s),['available','browser']);
  });
}
test('pinned browser without element locator rejects before endpoint probe',async()=>{
  const s=scene({title:'QA Tab',expected_origin:'https://qa.example',text:'QA'});
  await assert.rejects(s.run(),err=>terminal(err)&&/requires a CSS selector/.test(err.message));assert.deepEqual(s.calls,[]);
});
for(const [field,value] of [
  ['id','ui-element'],['automation_id','native-edit'],['automationId','native-edit'],['label',0],
  ['role','textbox'],['pid',100],['app','native-app'],['window_title','native-window'],
  ['window_id','native-window-id'],['ocr_text','native word'],['x',10],['y',20],
  ['backend','portal'],['method','keys'],['press_enter',true],['caret_position','start'],
]){
  test('explicit browser and native scope conflict: '+field,async()=>{
    const s=scene({selector:'#message',title:'QA Tab',text:'QA',[field]:value});
    await assert.rejects(s.run(),err=>terminal(err)&&/conflicts/.test(err.message));assert.deepEqual(s.calls,[]);
  });
}
for(const target of ['ui','ui_element','window','ocr','coordinates'])test('explicit '+target+' with browser selector rejected before any action',async()=>{
  const s=scene({target,selector:'#message',text:'QA'});await assert.rejects(s.run(),terminal);assert.deepEqual(s.calls,[]);
});
test('conflicting target aliases fail closed',async()=>{
  const s=scene({target:'auto',target_type:'browser',selector:'#message',text:'QA'});
  await assert.rejects(s.run(),err=>terminal(err)&&/Conflicting/.test(err.message));assert.deepEqual(s.calls,[]);
});
test('explicit browser keeps direct CDP path and actual error is terminal',async()=>{
  const s=scene({target:'browser',selector:'#message',text:'QA'},{browserError:'partial browser edit'});
  await assert.rejects(s.run(),terminal);assert.deepEqual(kinds(s),['browser']);
});
test('legacy unpinned shared name still tries native first but browser error is terminal',async()=>{
  const s=scene({name:'Message',title:'QA Tab',text:'QA'},{nativeError:true,browserError:'partial browser edit'});
  await assert.rejects(s.run(),terminal);assert.deepEqual(kinds(s),['native','available','browser']);
  assert.equal(s.calls[0].params.method,'accessibility');
});
test('legacy unpinned shared name may use its old window path only when there was no browser attempt',async()=>{
  const s=scene({name:'Message',title:'QA Tab',text:'QA'},{nativeError:true,available:false});
  assert.deepEqual(await s.run(),{native:true});assert.deepEqual(kinds(s),['native','available','native']);
  assert.equal(s.calls[2].params.window,true);
});
test('legacy name with pinned native process/window scope never reinterprets browser',async()=>{
  const s=scene({name:'Message',pid:42,window_id:'native-window',text:'QA'},{nativeError:true});
  assert.deepEqual(await s.run(),{native:true});assert.deepEqual(kinds(s),['native','native']);
});
test('legacy pinned native element errors require refresh, not browser',async()=>{
  const s=scene({id:'stale',name:'Message',title:'Native',text:'QA'},{nativeError:true});
  await assert.rejects(s.run(),/pinned UI target stale/);assert.deepEqual(kinds(s),['native']);
});
test('ordinary explicit native UI and window actions are unchanged',async()=>{
  const ui=scene({target:'ui',id:'native',text:'QA'});
  assert.deepEqual(await ui.run(),{native:true});assert.deepEqual(kinds(ui),['native']);assert.equal(ui.calls[0].params.method,'accessibility');
  const win=scene({target:'window',window_id:'native-window',text:'QA'});
  assert.deepEqual(await win.run(),{native:true});assert.deepEqual(kinds(win),['native']);assert.equal(win.calls[0].params.window,true);
});
test('auto title alone still routes native window, not browser',async()=>{
  const s=scene({title:'Native title',text:'QA'});assert.deepEqual(await s.run(),{native:true});assert.deepEqual(kinds(s),['native']);
});
test('browser-only pin classification keeps desktop requirement for ordinary native actions',()=>{
  assert.equal(hasExplicitBrowserTypeTarget({selector:'#x'}),true);
  assert.equal(hasExplicitBrowserTypeTarget({target_id:'page'}),true);
  assert.equal(hasExplicitBrowserTypeTarget({expected_origin:'https://qa.example'}),true);
  assert.equal(hasExplicitBrowserTypeTarget({name:'native',title:'Native'}),false);
  assert.equal(hasExplicitBrowserTypeTarget({window_id:'native',text:'QA'}),false);
});

const src=readFileSync(new URL('../src/extended/desktop-computer-actions.mjs',import.meta.url),'utf8').replace(/\r\n/g,'\n');
test('actual browserComputerAction adapter forwards exact expected_origin and tab scope',async()=>{
  const a=src.indexOf('export function browserComputerAction('),b=src.indexOf('\n\nexport function computerActionWindowTextArgs',a);assert.ok(a>=0&&b>a);
  const calls=[];
  const build=new Function('browserAction','optionalString',src.slice(a,b).replace('export function','function')+'\nreturn browserComputerAction;');
  const action=build(value=>{calls.push(value);return ok;},value=>typeof value==='string'&&value.trim()||null);
  const args={target_id:'page',title:'QA tab',endpoint:'http://127.0.0.1:9222',url_contains:'/form',selector:'#message',text:'QA',clear:true,expected_origin:'https://qa.example'};
  assert.deepEqual(await action(args,'type'),ok);
  assert.equal(calls.length,1);assert.equal(calls[0].target_id,args.target_id);assert.equal(calls[0].expected_origin,args.expected_origin);
  assert.equal(calls[0].endpoint,args.endpoint);assert.equal(calls[0].url_contains,args.url_contains);assert.equal(calls[0].clear,true);
});
test('actual computerAction and legacy batch stop terminal browser type failure even stop_on_error=false',async()=>{
  const a=src.indexOf('export async function computerAction('),b=src.indexOf('\n\nexport const desktopHandlers',a);assert.ok(a>=0&&b>a);
  const calls=[];
  const deps={
    routeComputerType,isTerminalBrowserTypeError,
    requireEnum(value,name,allowed){assert.ok(allowed.includes(value));return value;},
    optionalString:v=>typeof v==='string'&&v.trim()||null,
    hasPinnedUiElement:a=>Boolean(a.id||a.automation_id||a.automationId),
    stalePinnedUiElement:()=>Error('stale'),
    typeText:async()=>{calls.push('native');return {native:true};},
    computerActionWindowTextArgs:a=>a,
    browserCapabilityAvailable:async()=>{calls.push('available');return true;},
    browserComputerAction:async()=>{calls.push('browser');throw Error('Browser safety guard failed: type outcome may be partial');},
    resultValue:r=>r,jsonResult:r=>r,isTerminalPointerError:()=>false
  };
  const make=new Function(...Object.keys(deps),src.slice(a,b).replace('export async function','async function')+'\nreturn computerAction;');
  const action=make(...Object.values(deps));
  await assert.rejects(action({action:'type',selector:'#message',title:'QA Tab',text:'QA'}),terminal);
  assert.deepEqual(calls,['available','browser']);calls.length=0;
  const result=await action({action:'batch',stop_on_error:false,steps:[
    {action:'type',selector:'#message',title:'QA Tab',text:'QA'},
    {action:'type',target:'window',window_id:'native-window',text:'next'}
  ]});
  assert.equal(result.ok,false);assert.equal(result.stopped_at,0);assert.equal(result.results.length,1);
  assert.deepEqual(calls,['available','browser']);
});
test('actual desktop requirement treats only pinned browser type as CDP-only, keeps native batch safety',()=>{
  const a=src.indexOf('export function computerActionRequiresDesktop('),b=src.indexOf('\n\n// Keep native desktop tools',a);assert.ok(a>=0&&b>a);
  const fn=new Function('hasExplicitBrowserTypeTarget',src.slice(a,b).replace('export function','function')+'\nreturn computerActionRequiresDesktop;')(hasExplicitBrowserTypeTarget);
  assert.equal(fn({action:'type',selector:'#message',title:'QA'}),false);
  assert.equal(fn({action:'type',expected_origin:'https://qa.example',name:'Message'}),false);
  assert.equal(fn({action:'type',target:'window',window_id:'native'}),true);
  assert.equal(fn({action:'type',name:'native'}),true);
  assert.equal(fn({action:'batch',steps:[{action:'type',selector:'#x'},{action:'type',target:'window',window_id:'native'}]}),true);
});

// Evaluate the exact conditional subset generated by applySchemaRules without
// a package install. Production's full JSON-schema suite remains a CI gate.
function matches(schema,args){
  if(schema.required&&!schema.required.every(x=>Object.hasOwn(args,x)))return false;
  for(const [key,rule] of Object.entries(schema.properties||{}))if(Object.hasOwn(args,key)){
    if(Object.hasOwn(rule,'const')&&args[key]!==rule.const)return false;
    if(rule.enum&&!rule.enum.includes(args[key]))return false;
  }
  if(schema.anyOf&&!schema.anyOf.some(x=>matches(x,args)))return false;
  if(schema.allOf&&!schema.allOf.every(x=>matches(x,args)))return false;
  if(schema.not&&matches(schema.not,args))return false;
  if(schema.if&&matches(schema.if,args)&&schema.then&&!matches(schema.then,args))return false;
  return true;
}
test('runtime type schema pins browser origin/locator and rejects mixed native scopes',()=>{
  const schema=applySchemaRules('computer_action',{properties:{},required:['action']});
  assert.equal(matches(schema,{action:'type',selector:'#x',title:'QA',expected_origin:'https://qa.example',text:'QA'}),true);
  assert.equal(matches(schema,{action:'type',expected_origin:'https://qa.example',name:'Message',text:'QA'}),true);
  assert.equal(matches(schema,{action:'type',target:'browser',selector:'#x',id:'native',text:'QA'}),false);
  assert.equal(matches(schema,{action:'type',selector:'#x',window_id:'native',text:'QA'}),false);
  assert.equal(matches(schema,{action:'type',selector:'#x',backend:'portal',text:'QA'}),false);
  assert.equal(matches(schema,{action:'type',target:'window',selector:'#x',window_id:'native',text:'QA'}),false);
  assert.equal(matches(schema,{action:'type',target_id:'page',title:'QA',text:'QA'}),false);
  assert.equal(matches(schema,{action:'type',target:'window',window_id:'native',text:'QA'}),true);
  assert.equal(matches(schema,{action:'type',target:'ui',id:'native',text:'QA'}),true);
  assert.equal(matches(schema,{action:'click',selector:'#x',expected_origin:'https://qa.example'}),false);
});
