import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readFileSync} from 'node:fs';
import {PAGE_TYPE_ACTION,dispatchVerifiedType} from '../src/extended/browser-type-guard.mjs';
import {PAGE_TEXT_TARGET} from '../src/extended/browser-text-target.mjs';

const origin='https://qa.example';
function scene(options={}) {
  const calls=[], events=[];
  const location={origin},style={display:'block',visibility:'visible'};
  const other={tagName:'INPUT',value:'untouched'};
  const textNode=value=>({nodeType:3,__data:String(value),parentNode:null,get data(){return this.__data;},set data(v){this.__data=String(v);},
    replaceData(start,end,next){events.push('target-text-write');this.__data=this.__data.slice(0,start)+String(next)+this.__data.slice(start+end);}});
  let activeRange=null;
  const selection={rangeCount:0,getRangeAt(){return activeRange;},removeAllRanges(){this.rangeCount=0;},
    addRange(r){activeRange=r;this.rangeCount=1;}};
  const doc={activeElement:other,target:null,querySelectorAll:()=>[doc.target],getSelection:()=>selection,
    createRange(){return {setStart(node,n){this.startContainer=node;this.startOffset=n;},collapse(){this.endContainer=this.startContainer;this.endOffset=this.startOffset;}};},
    createTextNode:textNode,createElement(tag){
      let type='text',value='';
      return {get type(){return type},set type(v){type=v},get value(){return value},set value(v){
        const s=String(v);
        value=tag==='textarea'?s.replace(/\r\n?/g,'\n'):type==='number'&&!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s)&&s!==''?'':type==='email'?s.trim():s.replace(/[\r\n]/g,'');
      }};
    }};
  const setRange=(node,start,end=start)=>selection.addRange({startContainer:node,endContainer:node,startOffset:start,endOffset:end});
  const state={value:options.value??'old'};
  const tag=options.kind==='contenteditable'?'DIV':options.kind==='textarea'?'TEXTAREA':'INPUT';
  const noSelection=options.noSelection||['email','number'].includes(options.type);
  const proto={get selectionStart(){return this.__start;},set selectionStart(v){this.__start=v;},get selectionEnd(){return this.__end;},set selectionEnd(v){this.__end=v;},get value(){return state.value;},set value(v){
    events.push('target-value-write');state.value=String(v);
    if(!noSelection)this.selectionStart=this.selectionEnd=state.value.length;
    if(options.redirectDuringSetter)doc.activeElement=other;
  }};
  const el=Object.assign(Object.create(proto),{
    tagName:tag,type:options.type||'text',ownerDocument:doc,isConnected:true,isContentEditable:tag==='DIV',
    parentElement:null,disabled:!!options.disabled,readOnly:!!options.readOnly,
    maxLength:options.maxLength??-1,childNodes:tag==='DIV'?(options.rich?[{nodeType:1}]:
      options.emptyHost?[]:[textNode(state.value)]):[],
    selectionStart:noSelection?null:(options.start??state.value.length),selectionEnd:noSelection?null:(options.end??state.value.length),
    scrollIntoView(){events.push('scroll');},
    focus(){events.push('focus');if(!options.noFocus){doc.activeElement=this;if(tag==='DIV'){
      if(!options.noRange){
        const node=options.crossSelection?other:(el.childNodes[0]||el);
        setRange(node,options.emptyHost?0:options.start??state.value.length,options.emptyHost?0:options.end??state.value.length);
      }} }},
    setSelectionRange(start,end){events.push('set-caret');this.selectionStart=start;this.selectionEnd=end;},
    appendChild(node){events.push('target-text-write');node.parentNode=this;this.childNodes.push(node);},
    getClientRects(){return options.hidden?[]:[{}];},getBoundingClientRect(){return {x:0,y:0,width:options.zeroBounds?0:80,height:25};},
    getAttribute(name){return name==='aria-disabled'&&options.ariaDisabled?'true':name==='placeholder'?'Field':null;},
    matches(selector){return selector===':disabled'?!!options.fieldsetDisabled:false;},
    closest(){return options.inert?{}:null;},
    dispatchEvent(event){
      events.push(event.type);assert.equal(event.isTrusted,false);
      if(event.type==='beforeinput'){
        if(options.requireTrusted||options.preventBeforeInput)event.preventDefault();
        if(options.redirectBeforeWrite)doc.activeElement=other;
        if(options.replaceBeforeWrite){doc.target={...el};}
        if(options.modifyBeforeWrite)state.value='app-modified-before';
        if(options.moveCaretBeforeWrite)el.selectionStart=el.selectionEnd=0;
        if(options.navigateBeforeWrite)location.origin='https://other.example';
      }else if(event.type==='input'){
        if(options.modifyAfterWrite!==undefined){if(tag==='DIV')el.childNodes[0].__data=options.modifyAfterWrite;else state.value=options.modifyAfterWrite;}
        if(options.redirectAfterWrite)doc.activeElement=other;
        if(options.replaceAfterWrite)doc.target={...el};
        if(options.navigateAfterWrite)location.origin='https://other.example';
        if(options.moveCaretAfterWrite)el.selectionStart=el.selectionEnd=0;
        if(options.richAfterWrite)el.childNodes.push({nodeType:1});
      }
      return !event.defaultPrevented;
    }
  });
  for(const node of el.childNodes)node.parentNode=el;
  doc.target=el;
  proto.setSelectionRange=el.setSelectionRange;
  const nativeDispatch=el.dispatchEvent,nativeAppend=el.appendChild;
  const CharacterData={prototype:{get data(){return this.__data;},replaceData(start,count,next){events.push('target-text-write');this.__data=this.__data.slice(0,start)+String(next)+this.__data.slice(start+count);}}};
  if(options.ownOverrides){
    Object.defineProperty(el,'value',{get(){return 'spoofed';},set(){other.value='wrong setter';}});
    el.setSelectionRange=()=>{other.value='wrong caret';};
    el.dispatchEvent=()=>{other.value='wrong dispatch';return true;};
    el.appendChild=()=>{other.value='wrong append';};
    for(const node of el.childNodes)node.replaceData=()=>{other.value='wrong text setter';};
  }
  const context={document:doc,location,HTMLInputElement:{prototype:proto},HTMLTextAreaElement:{prototype:proto},
    CharacterData,Node:{prototype:{appendChild:nativeAppend}},Document:{prototype:{createElement:doc.createElement}},
    EventTarget:{prototype:{dispatchEvent:nativeDispatch}},getComputedStyle:()=>style,InputEvent:class{
    constructor(type,opts){this.type=type;Object.assign(this,opts);this.isTrusted=false;this.defaultPrevented=false;}
    preventDefault(){if(this.cancelable)this.defaultPrevented=true;}
  }};
  const session={async send(){calls.push('native-cdp');throw Error('must never send global native input');}};
  async function evaluatePage(declaration,args){
    calls.push('page-evaluate');
    if(options.transportFailure)throw Error('synthetic transport loss');
    return runInNewContext('('+declaration+')(...args)',{...context,args});
  }
  const run=(text='QA',clear=false,selector='#field',needle=null)=>dispatchVerifiedType(session,{selector,needle,origin,text,clear},evaluatePage);
  const value=()=>tag==='DIV'?el.childNodes[0]?.data??'':state.value;
  return {run,calls,events,value,other,doc,el};
}

function verified(result){
  assert.equal(result.verified,true);assert.equal(result.input_method,'synthetic_dom');
  assert.equal(result.trusted_input,false);assert.equal(result.application_acceptance,'unverified');
  assert.equal(result.value_redacted,true);assert.equal(Object.hasOwn(result,'value'),false);
}
function noToolWrite(s){
  assert.equal(s.events.includes('target-value-write'),false);assert.equal(s.events.includes('target-text-write'),false);
  assert.deepEqual(s.calls,['page-evaluate']);assert.equal(s.other.value,'untouched');
}
test('exact append edits only selected element in a single evaluate, never native input',async()=>{
  const s=scene(),result=await s.run();verified(result);assert.equal(s.value(),'oldQA');
  assert.equal(s.el.selectionStart,5);assert.equal(s.el.selectionEnd,5);
  assert.deepEqual(s.calls,['page-evaluate']);
  assert.deepEqual(s.events,['scroll','focus','beforeinput','target-value-write','set-caret','input']);
  assert.equal(s.other.value,'untouched');
});
test('exact selected range replacement and caret work without existing-value echo',async()=>{
  const s=scene({value:'abcdef',start:2,end:4}),result=await s.run('X');verified(result);
  assert.equal(s.value(),'abXef');assert.equal(s.el.selectionStart,3);assert.equal(s.el.selectionEnd,3);
  assert.doesNotMatch(JSON.stringify(result),/abcdef|abXef/);
});
test('clear:true replaces the full original value atomically, no intermediate clear',async()=>{
  const s=scene(),result=await s.run('QA',true);verified(result);assert.equal(s.value(),'QA');
  assert.equal(s.events.filter(x=>x==='target-value-write').length,1);assert.equal(s.el.selectionStart,2);
});
test('exact empty replacement is a valid verified clear',async()=>{
  const s=scene(),result=await s.run('',true);verified(result);assert.equal(s.value(),'');
});
test('textarea line endings are normalized exactly',async()=>{
  const s=scene({kind:'textarea'}),result=await s.run('A\r\nB',true);verified(result);assert.equal(s.value(),'A\nB');
});
for(const [label,o] of [
  ['disabled',{disabled:true}],['field-set-disabled',{fieldsetDisabled:true}],['read-only',{readOnly:true}],
  ['aria-disabled',{ariaDisabled:true}],['hidden',{hidden:true}],['zero geometry',{zeroBounds:true}],
  ['inert',{inert:true}],['non-text-input',{type:'checkbox'}],['focus-no-op',{noFocus:true}],
])test(label+' refuses before any tool value write',async()=>{
  const s=scene(o);await assert.rejects(s.run('QA',true),/no tool value write/);noToolWrite(s);assert.equal(s.value(),'old');
});
for(const [label,o] of [
  ['prevented beforeinput',{preventBeforeInput:true}],['requires trusted keyboard input',{requireTrusted:true}],
  ['focus redirected inside beforeinput',{redirectBeforeWrite:true}],['selector replacement inside beforeinput',{replaceBeforeWrite:true}],
  ['caret changed inside beforeinput',{moveCaretBeforeWrite:true}],['navigation inside beforeinput',{navigateBeforeWrite:true}],
])test(label+' suppresses write and native fallback',async()=>{
  const s=scene(o);await assert.rejects(s.run('QA',true),/no tool value write/);noToolWrite(s);assert.equal(s.value(),'old');
});
test('beforeinput handler changing value suppresses subsequent tool write',async()=>{
  const s=scene({modifyBeforeWrite:true});await assert.rejects(s.run(),/no tool value write/);noToolWrite(s);assert.equal(s.value(),'app-modified-before');
});
for(const [label,o] of [
  ['arbitrary changed value',{modifyAfterWrite:'NOT_REQUESTED'}],['arbitrary empty value',{modifyAfterWrite:''}],
  ['focus redirect after write',{redirectAfterWrite:true}],['target rerender after write',{replaceAfterWrite:true}],
  ['navigation after write',{navigateAfterWrite:true}],['caret moved after write',{moveCaretAfterWrite:true}],
  ['focus redirected by setter',{redirectDuringSetter:true}],
])test(label+' yields uncertain without native dispatch or replay',async()=>{
  const s=scene(o);await assert.rejects(s.run(),/outcome may be partial/);assert.deepEqual(s.calls,['page-evaluate']);
  assert.equal(s.events.filter(x=>x==='target-value-write').length,1);assert.equal(s.other.value,'untouched');
});
for(const type of ['email','number'])test(type+' without a caret accepts only exact known full replacement',async()=>{
  const s=scene({type,value:type==='email'?'old@example.com':'123'}),next=type==='email'?'new@example.com':'42';
  await assert.rejects(s.run(next),/exact caret/);noToolWrite(s);
  s.calls.length=0;s.events.length=0;
  verified(await s.run(next,true));assert.equal(s.value(),next);assert.equal(s.el.selectionStart,null);
});
test('empty no-caret input has one exact insertion position',async()=>{
  const s=scene({type:'number',value:''});verified(await s.run('42'));assert.equal(s.value(),'42');
});
for(const [label,o,value] of [
  ['unrepresentable number',{type:'number',value:'1'},'abc'],
  ['unrepresentable email normalization',{type:'email',value:'a@b.test'},'  a@b.test  '],
  ['unrepresentable single-line newline',{},'A\nB'],
  ['maxlength exceeded',{maxLength:2},'ABC'],
])test(label+' rejected before synthetic beforeinput',async()=>{
  const s=scene(o);await assert.rejects(s.run(value,true),/no tool value write/);noToolWrite(s);assert.equal(s.events.includes('beforeinput'),false);
});
test('flat plaintext contenteditable exact selected range replacement and caret',async()=>{
  const s=scene({kind:'contenteditable',value:'abcdef',start:2,end:4});
  verified(await s.run('Q'));assert.equal(s.value(),'abQef');
  assert.equal(s.events.filter(x=>x==='target-text-write').length,1);assert.equal(s.other.value,'untouched');
});
test('flat plaintext contenteditable full replacement preserves text-node identity',async()=>{
  const s=scene({kind:'contenteditable'}),node=s.el.childNodes[0];
  verified(await s.run('QA',true));assert.equal(s.value(),'QA');assert.equal(s.el.childNodes[0],node);
});
test('empty plaintext contenteditable receives one exact text node',async()=>{
  const s=scene({kind:'contenteditable',value:'',emptyHost:true});
  verified(await s.run('QA'));assert.equal(s.value(),'QA');assert.equal(s.el.childNodes.length,1);
});
for(const [label,o,value] of [
  ['rich contenteditable',{kind:'contenteditable',rich:true},'QA'],
  ['contenteditable outside selection',{kind:'contenteditable',crossSelection:true},'QA'],
  ['contenteditable missing selection',{kind:'contenteditable',noRange:true},'QA'],
  ['multiline contenteditable',{kind:'contenteditable'},'A\nB'],
])test(label+' refused without rewriting markup or selection',async()=>{
  const s=scene(o);await assert.rejects(s.run(value,true),/no tool value write/);noToolWrite(s);
});
for(const [label,o] of [
  ['contenteditable arbitrary changed text',{kind:'contenteditable',modifyAfterWrite:'arbitrary'}],
  ['contenteditable arbitrary empty text',{kind:'contenteditable',modifyAfterWrite:''}],
  ['contenteditable became rich after input',{kind:'contenteditable',richAfterWrite:true}],
])test(label+' cannot be called verified',async()=>{
  const s=scene(o);await assert.rejects(s.run('QA',true),/outcome may be partial/);assert.deepEqual(s.calls,['page-evaluate']);
  assert.equal(s.other.value,'untouched');
});
test('password and prior content never appear in type results',async()=>{
  const s=scene({type:'password',value:'synthetic-old'}),result=await s.run('synthetic-new',true);
  verified(result);assert.doesNotMatch(JSON.stringify(result),/synthetic-(old|new)/);assert.equal(s.value(),'synthetic-new');
});
test('valid text locator continues to bind exact editable element',async()=>{
  const s=scene();verified(await s.run('QA',false,null,'Field'));assert.equal(s.value(),'oldQA');
});
test('ambiguous selector refuses before mutation',async()=>{
  const s=scene();s.doc.querySelectorAll=()=>[s.el,s.other];await assert.rejects(s.run(),/missing or ambiguous/);noToolWrite(s);
});
test('transport failure cannot be called no-write or retried',async()=>{
  const s=scene({transportFailure:true});await assert.rejects(s.run(),/outcome could not be verified/);
  assert.deepEqual(s.calls,['page-evaluate']);assert.equal(s.events.length,0);
});
test('malformed receipt is ambiguous; even extra page-returned values are never echoed',async()=>{
  const session={send(){assert.fail('native action unexpected');}},args={selector:'#x',needle:null,origin,text:'QA',clear:true};
  let calls=0;
  await assert.rejects(dispatchVerifiedType(session,args,async()=>{calls++;return {status:'verified',verified:true,value:'unexpected'};}),/outcome may be partial/);
  const result=await dispatchVerifiedType(session,args,async()=>{calls++;return {status:'verified',verified:true,changed:true,tag:'input',
    input_method:'synthetic_dom',trusted_input:false,application_acceptance:'unverified',value_redacted:true,x:0,y:0,width:1,height:1,value:'unsafe-echo'};});
  verified(result);assert.doesNotMatch(JSON.stringify(result),/unsafe-echo/);assert.equal(calls,2);
});
test('actual browserAction type branch uses one target-bound evaluator and refuses wrong expected origin',async()=>{
  const source=readFileSync(new URL('../src/extended/browser-actions.mjs',import.meta.url),'utf8');
  const start=source.indexOf("    if (action === 'type') {\n      const origin=new URL(target.url).origin;");
  const end=source.indexOf("\n\n    const pageValue",start);assert.ok(start>=0&&end>start);
  const fn=new Function('args','target','session','selector','needle','value','jsonResult','dispatchVerifiedType','callPageFunction',
    'return (async()=>{const action="type";'+source.slice(start,end)+'})()');
  let calls=0;const session={send(){assert.fail('global native action unexpected');}};
  const dispatch=async(s,options,call)=>{calls++;assert.equal(s,session);assert.deepEqual(options,{selector:'#field',needle:null,origin,text:'QA',clear:true});return {verified:true,application_acceptance:'unverified'};};
  const invoke=args=>fn(args,{id:'exact-target',url:origin+'/form'},session,'#field',null,'QA',v=>v,dispatch,()=>{});
  assert.deepEqual(await invoke({clear:true,expected_origin:origin}),{target_id:'exact-target',action:'type',result:{verified:true,application_acceptance:'unverified'}});
  await assert.rejects(invoke({clear:true,expected_origin:'https://other.example'}),/Browser safety guard failed/);assert.equal(calls,1);
});

test('non-type browser element receipts redact tokenized case-insensitive autocomplete credentials',()=>{
  const source=readFileSync(new URL('../src/extended/browser-actions.mjs',import.meta.url),'utf8');
  const template=source.match(/export const PAGE_ELEMENT_ACTION = `[\s\S]*?\n\}`;/);
  assert.ok(template);
  const declaration=runInNewContext(template[0].replace('export const PAGE_ELEMENT_ACTION =','const PAGE_ELEMENT_ACTION =')+'\nPAGE_ELEMENT_ACTION',{PAGE_TEXT_TARGET});
  for(const token of ['section-a CURRENT-PASSWORD','section-b new-password','SECTION-OTP ONE-TIME-CODE webauthn']){
    const el={tagName:'INPUT',value:'synthetic-secret',focus(){},getAttribute(name){return name==='autocomplete'?token:null;},
      matches(){return false;},getBoundingClientRect(){return {x:0,y:0,width:1,height:1};}};
    const result=runInNewContext('('+declaration+')("#field",null,"focus","")',{document:{querySelectorAll:()=>[el]}});
    assert.equal(result.value,'');assert.doesNotMatch(JSON.stringify(result),/synthetic-secret/);
  }
});

test('per-element overridden value setter/getter, caret and dispatch do not steer the native DOM primitives',async()=>{
  const s=scene({ownOverrides:true}),result=await s.run('QA',true);
  verified(result);assert.equal(s.value(),'QA');assert.equal(s.other.value,'untouched');
  assert.equal(s.events.filter(x=>x==='target-value-write').length,1);
});
test('per-node replaceData override is not invoked for plain contenteditable',async()=>{
  const s=scene({kind:'contenteditable',ownOverrides:true}),result=await s.run('QA',true);
  verified(result);assert.equal(s.value(),'QA');assert.equal(s.other.value,'untouched');
});
test('per-element appendChild override is not invoked for empty contenteditable',async()=>{
  const s=scene({kind:'contenteditable',value:'',emptyHost:true,ownOverrides:true}),result=await s.run('QA');
  verified(result);assert.equal(s.value(),'QA');assert.equal(s.other.value,'untouched');
});
