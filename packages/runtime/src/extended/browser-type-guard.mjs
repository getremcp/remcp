import {PAGE_TEXT_TARGET} from './browser-text-target.mjs';

export const PAGE_TYPE_ACTION = `function(selector, needle, origin, text, clear) {
  class GuardRefusal extends Error {}
  const fail=reason=>{throw new GuardRefusal(reason);};
  let writeStarted=false;
  try {
    if(typeof text!=='string'||typeof clear!=='boolean'||typeof origin!=='string') fail('invalid_request');
    if(location.origin!==origin) fail('origin_changed');
    const resolve=()=>{
      if(selector){
        const matches=document.querySelectorAll(selector);
        if(matches.length!==1) fail('locator_not_unique');
        return matches[0];
      }
      try{return (${PAGE_TEXT_TARGET})(needle,'type');}
      catch{fail('locator_not_unique');}
    };
    const kindOf=el=>{
      if(!el||el.ownerDocument!==document||el.isConnected!==true||el.disabled||el.readOnly||el.matches?.(':disabled')||
         el.getAttribute?.('aria-disabled')==='true'||el.getAttribute?.('aria-readonly')==='true'||
         el.closest?.('[hidden],[inert],[aria-hidden="true"]')||!el.getClientRects?.().length) fail('not_editable');
      const bounds=el.getBoundingClientRect();
      if(!(bounds.width>0&&bounds.height>0))fail('not_visible');
      const style=getComputedStyle(el);
      if(style.visibility==='hidden'||style.visibility==='collapse'||style.display==='none') fail('not_visible');
      const tag=String(el.tagName||'').toLowerCase();
      if(tag==='textarea')return 'textarea';
      if(tag==='input'&&['text','search','tel','url','email','password','number'].includes(String(el.type||'text').toLowerCase()))return 'input';
      if(el.isContentEditable&&!el.parentElement?.isContentEditable)return 'contenteditable';
      fail('not_editable');
    };
    const el=resolve(),kind=kindOf(el);
    const nativeProto=kind==='contenteditable'?null:kind==='textarea'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    const valueDescriptor=nativeProto?Object.getOwnPropertyDescriptor(nativeProto,'value'):null;
    const startGetter=nativeProto?Object.getOwnPropertyDescriptor(nativeProto,'selectionStart')?.get:null;
    const endGetter=nativeProto?Object.getOwnPropertyDescriptor(nativeProto,'selectionEnd')?.get:null;
    const setRange=nativeProto?.setSelectionRange;
    const dispatch=EventTarget.prototype.dispatchEvent;
    const dataGetter=kind==='contenteditable'?Object.getOwnPropertyDescriptor(CharacterData.prototype,'data')?.get:null;
    const replaceData=kind==='contenteditable'?CharacterData.prototype.replaceData:null;
    const appendChild=kind==='contenteditable'?Node.prototype.appendChild:null;
    if(nativeProto&&(typeof valueDescriptor?.get!=='function'||typeof valueDescriptor?.set!=='function'||
       typeof startGetter!=='function'||typeof endGetter!=='function'))fail('unsupported_native_setter');
    // Flat plain contenteditable only: never rewrite rich markup or infer an
    // insertion position across nodes, frames, or editing hosts.
    const plainNode=()=>{
      const children=Array.from(el.childNodes||[]);
      if(children.length>1||(children.length===1&&(children[0].nodeType!==3||children[0].parentNode!==el)))
        fail('unsupported_rich_contenteditable');
      return children[0]||null;
    };
    if(kind==='contenteditable')plainNode();
    const focused=()=>{
      if(location.origin!==origin||resolve()!==el||kindOf(el)!==kind||document.activeElement!==el)
        fail('target_changed');
    };
    const capture=()=>{
      if(kind==='contenteditable'){
        const node=plainNode(),value=node?String(dataGetter.call(node)):'';
        const selection=document.getSelection();
        if(!selection||selection.rangeCount!==1)fail('unsupported_selection');
        const range=selection.getRangeAt(0);
        const offset=(container,n)=>{
          if(!Number.isInteger(n)||n<0)fail('unsupported_selection');
          if(node&&container===node&&n<=value.length)return n;
          if(container===el&&n===0)return 0;
          if(node&&container===el&&n===1)return value.length;
          fail('unsupported_selection');
        };
        const start=offset(range.startContainer,range.startOffset),end=offset(range.endContainer,range.endOffset);
        if(start>end)fail('unsupported_selection');
        return {node,value,start,end};
      }
      const value=String(valueDescriptor.get.call(el));
      const start=startGetter.call(el),end=endGetter.call(el);
      if(start==null&&end==null)return {node:null,value,start:null,end:null};
      if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>value.length)
        fail('unsupported_selection');
      return {node:null,value,start,end};
    };
    const same=(left,right)=>left.node===right.node&&left.value===right.value&&left.start===right.start&&left.end===right.end;
    const normalize=value=>String(value).split(String.fromCharCode(13,10)).join(String.fromCharCode(10)).split(String.fromCharCode(13)).join(String.fromCharCode(10));
    el.scrollIntoView({block:'center',inline:'center'});
    if(document.activeElement!==el)el.focus({preventScroll:true});
    focused();
    const before=capture();
    if(!clear&&before.start===null&&before.value!=='')fail('unsupported_selection');
    const entered=kind==='textarea'?normalize(text):text;
    const start=clear?0:(before.start??0),end=clear?before.value.length:(before.end??0);
    const expected=before.value.slice(0,start)+entered+before.value.slice(end),caret=start+entered.length;
    let setter=null;
    if(kind==='contenteditable'){
      if(expected.includes(String.fromCharCode(10))||expected.includes(String.fromCharCode(13)))
        fail('unsupported_multiline_contenteditable');
      if(typeof dataGetter!=='function'||typeof replaceData!=='function'||typeof appendChild!=='function')fail('unsupported_native_setter');
      if(typeof document.createTextNode!=='function'||typeof document.createRange!=='function')fail('unsupported_selection');
    }else{
      setter=valueDescriptor.set;
      if(before.start!==null&&typeof setRange!=='function')fail('unsupported_selection');
      if(Number.isInteger(el.maxLength)&&el.maxLength>=0&&expected.length>el.maxLength)fail('maxlength_exceeded');
      // A detached native control checks browser normalization before touching
      // the selected field (e.g. number, email or newline sanitization).
      const probe=Document.prototype.createElement.call(document,kind==='textarea'?'textarea':'input');
      if(kind==='input')probe.type=el.type;
      probe.value=expected;
      if(String(probe.value)!==expected)fail('value_not_representable');
    }
    if(typeof InputEvent!=='function')fail('synthetic_event_unavailable');
    const inputType=clear?'insertReplacementText':'insertText';
    const beforeEvent=new InputEvent('beforeinput',{data:entered,inputType,bubbles:true,cancelable:true,composed:true});
    const inputEvent=new InputEvent('input',{data:entered,inputType,bubbles:true,cancelable:false,composed:true});
    if(!dispatch.call(el,beforeEvent)||beforeEvent.defaultPrevented)fail('beforeinput_prevented');
    // Script may synchronously move focus, change selection, modify the value
    // or swap the node inside beforeinput. Never write after such a change.
    focused();
    if(!same(before,capture()))fail('target_changed_before_write');
    writeStarted=true;
    let writtenNode=before.node;
    if(kind==='contenteditable'){
      if(writtenNode)replaceData.call(writtenNode,0,before.value.length,expected);
      else{
        writtenNode=document.createTextNode(expected);
        appendChild.call(el,writtenNode);
      }
      const range=document.createRange(),selection=document.getSelection();
      range.setStart(writtenNode,caret);range.collapse(true);
      selection.removeAllRanges();selection.addRange(range);
    }else{
      // Exactly this element object receives the mutation. Do not send a
      // global native keyboard action, even if the page redirects focus.
      setter.call(el,expected);
      if(before.start!==null)setRange.call(el,caret,caret);
    }
    focused();
    dispatch.call(el,inputEvent);
    focused();
    const after=capture();
    if(after.value!==expected||(kind==='contenteditable'&&after.node!==writtenNode)||
       ((kind==='contenteditable'||before.start!==null)&&(after.start!==caret||after.end!==caret)))
      fail('readback_mismatch');
    const b=el.getBoundingClientRect();
    return {status:'verified',verified:true,changed:expected!==before.value,tag:String(el.tagName).toLowerCase(),
      input_method:'synthetic_dom',trusted_input:false,application_acceptance:'unverified',value_redacted:true,
      x:b.x,y:b.y,width:b.width,height:b.height};
  }catch(error){
    const reason=error instanceof GuardRefusal?error.message:'preflight_or_edit_failed';
    return {status:writeStarted?'uncertain':'not_applied',verified:false,reason};
  }
}`;

// The Chromium Input domain dispatches to global focus and cannot atomically
// bind a target element. Instead perform a target-bound synchronous DOM edit
// in one trusted internal page evaluation. This is deliberately not trusted
// keyboard input and cannot prove that a page's framework accepted the edit.
const refusals=Object.freeze({
  invalid_request:'invalid text request',
  origin_changed:'type target origin changed',
  locator_not_unique:'type target missing or ambiguous',
  not_editable:'type target is not an available editable control',
  not_visible:'type target is not visible',
  target_changed:'type target changed or is not the focused control',
  unsupported_selection:'type target has no supported exact caret/selection',
  unsupported_rich_contenteditable:'rich contenteditable is unsupported',
  unsupported_multiline_contenteditable:'multiline contenteditable is unsupported',
  unsupported_native_setter:'type target has no supported exact setter',
  maxlength_exceeded:'requested text exceeds field maximum length',
  value_not_representable:'field cannot represent the exact requested value',
  synthetic_event_unavailable:'synthetic input events are unavailable',
  beforeinput_prevented:'page prevented synthetic beforeinput',
  target_changed_before_write:'field or caret changed during beforeinput',
  preflight_or_edit_failed:'type preflight failed',
});
export async function dispatchVerifiedType(_session, {selector,needle,origin,text,clear}, evaluatePage){
  let receipt;
  try{receipt=await evaluatePage(PAGE_TYPE_ACTION,[selector,needle,origin,text,clear]);}
  catch(cause){throw new Error('Browser safety guard failed: type outcome could not be verified; inspect the page before retrying',{cause});}
  if(receipt?.status==='verified'&&receipt.verified===true&&typeof receipt.changed==='boolean'&&
     typeof receipt.tag==='string'&&/^[a-z][a-z0-9-]{0,31}$/.test(receipt.tag)&&
     receipt.input_method==='synthetic_dom'&&receipt.trusted_input===false&&
     receipt.application_acceptance==='unverified'&&receipt.value_redacted===true&&
     ['x','y','width','height'].every(k=>Number.isFinite(receipt[k]))){
    // A type receipt never echoes any field content, including a previous
    // value, password, OTP or an arbitrarily injected page result property.
    return {verified:true,changed:receipt.changed,tag:receipt.tag,input_method:'synthetic_dom',
      trusted_input:false,application_acceptance:'unverified',value_redacted:true,
      x:receipt.x,y:receipt.y,width:receipt.width,height:receipt.height};
  }
  if(receipt?.status==='not_applied'&&receipt.verified===false&&typeof receipt.reason==='string'&&Object.hasOwn(refusals,receipt.reason))
    throw new Error('Browser safety guard failed: '+refusals[receipt.reason]+'; no tool value write; inspect page');
  throw new Error('Browser safety guard failed: type outcome may be partial; inspect the page before retrying');
}
