import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { routeComputerType } from '../src/extended/desktop-type-routing.mjs';
import { routeAutomaticClick } from '../src/extended/desktop-click-routing.mjs';
import { hasPinnedUiElement } from '../src/extended/desktop-computer-actions.mjs';

test('only native UI element ids pin the locator to the accessibility tree', () => {
  for (const args of [
    { id:'linux:42:node-8' }, { id:'mac:AXUIElement:some-id', name:'Save' },
    { automation_id:'SubmitButton' }, { automationId:'control-42' },
  ]) assert.equal(hasPinnedUiElement(args),true,JSON.stringify(args));
  for (const args of [
    {}, { name:'Save' }, { label:'Continue' }, { role:'button' },
    { target_id:'CDP_TAB_7', selector:'#save' }, { window_id:'window-8' },
    { x:10,y:20 }, { ocr_text:'Save' },
  ]) assert.equal(hasPinnedUiElement(args),false,JSON.stringify(args));
});

test('auto actions refuse cross-target fallback for an old pinned UI reference', () => {
  const source=readFileSync(new URL('../src/extended/desktop-computer-actions.mjs',import.meta.url),'utf8');
  assert.match(source,/const pinnedUi = automatic && hasPinnedUiElement\(args\)/);
  const stableError='if (pinnedUi) throw stalePinnedUiElement();';
  const guards=source.split(stableError).length-1;
  assert.equal(guards,2,'scroll and UI action fail closed on an expired UI id');
  const route=readFileSync(new URL('../src/extended/desktop-click-routing.mjs',import.meta.url),'utf8');
  assert.match(source,/return routeAutomaticClick\(\{[\s\S]*?staleUiError:pinnedUi\?stalePinnedUiElement:null/);
  assert.match(route,/if\(staleUiError\)throw staleUiError\(\);/);
  assert.ok(route.indexOf('if(staleUiError)')<route.indexOf('if(clickBrowser)'),'click pin guard before any different target');
  assert.match(source,/No browser, OCR, window or coordinate fallback was attempted/);
  assert.match(source,/use ui_snapshot and ui_find to refresh its ID/);
  const start=source.indexOf("if (action === 'scroll')");
  assert.ok(start>0,'missing scroll handling');
  assert.ok(source.slice(start,start+2600).includes(stableError),'scroll fail-closed');
  const type=source.slice(source.indexOf("if (action === 'type')"),start);
  assert.match(type,/routeComputerType\(args,\{\s*target,hasUi,pinnedUi,hasBrowser,/);
  assert.match(type,/staleUiError:stalePinnedUiElement/);
});

test('expired accessibility target cannot redirect typing to a window or browser',async()=>{
  const args={id:'win:42.1769530',name:'Editor',window_title:'Editor',text:'fixture'};
  const calls=[];
  const stale=new Error('Expired element');
  await assert.rejects(routeComputerType(args,{
    target:'auto',hasUi:true,pinnedUi:hasPinnedUiElement(args),hasBrowser:true,
    typeNative:async input=>{calls.push([input.method,input.id]);throw new Error('Element unavailable');},
    windowTextArgs:()=>{calls.push('window');return {};},
    browserAvailable:()=>{calls.push('probe');return true;},
    typeBrowser:()=>{calls.push('browser');return {};},
    staleUiError:()=>stale,
  }),error=>error===stale);
  assert.deepEqual(calls,[['accessibility',args.id]]);
});

test('pinned target errors stop automatic click before browser, OCR or coordinates', async()=>{
 const noDispatch=()=>assert.fail('stale UI target must not fall through');
 await assert.rejects(()=>routeAutomaticClick({
   nativeWindows:false,clickUi:async()=>{throw Error('control missing')},
   staleUiError:()=>Error('pinned UI target expired'),
   browserAvailable:noDispatch,clickBrowser:noDispatch,clickOcr:noDispatch,clickCoordinates:noDispatch,
 }),/pinned UI target expired/);
});
