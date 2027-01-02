// Text mutation has no safe cross-backend replay after a browser attempt.
// In particular, a guarded synthetic DOM edit can have a partial outcome;
// falling back to whole-window/native keyboard input changes target and intent.
const supplied=(args,key)=>Object.hasOwn(args,key)&&args[key]!=null;
const nonEmpty=value=>typeof value==='string'&&value.trim().length>0;
const browserOnlyFields=['selector','browser_text','endpoint','target_id','url_contains','expected_origin'];
const nativeOnlyFields=['id','automation_id','automationId','label','role','pid','app','window_title','window_id','ocr_text','x','y'];

export function hasExplicitBrowserTypeTarget(args={},target='auto'){
  return target==='browser'||args.target==='browser'||args.target_type==='browser'||
    browserOnlyFields.some(field=>supplied(args,field));
}
const nativeConflict=args=>nativeOnlyFields.some(field=>supplied(args,field))||
  (supplied(args,'backend')&&args.backend!=='auto')||
  (supplied(args,'method')&&args.method!=='auto')||
  args.press_enter===true||supplied(args,'caret_position');

export class TerminalBrowserTypeError extends Error {
  constructor(cause){
    const detail=typeof cause?.message==='string'?cause.message.slice(0,600):'browser type failed';
    super(detail+'; no native fallback was attempted',{cause});
    this.name='TerminalBrowserTypeError';
    this.code='BROWSER_TYPE_TERMINAL';
  }
}
export const isTerminalBrowserTypeError=error=>error instanceof TerminalBrowserTypeError;

export async function routeComputerType(args,{
  target,hasUi,pinnedUi,hasBrowser,typeNative,windowTextArgs,browserAvailable,typeBrowser,staleUiError,
}){
  const automatic=target==='auto';
  const pinnedBrowser=hasExplicitBrowserTypeTarget(args,target);
  const terminal=error=>isTerminalBrowserTypeError(error)?error:new TerminalBrowserTypeError(error);
  const fail=message=>{throw terminal(new Error(message));};
  const attemptBrowser=async()=>{
    try{
      const result=await typeBrowser();
      if(!result||result.isError===true)throw new Error('Browser type result was not verified; inspect the page');
      return result;
    }catch(error){throw terminal(error);}
  };
  if(pinnedBrowser){
    if(nonEmpty(args.target)&&nonEmpty(args.target_type)&&args.target!==args.target_type)
      fail('Conflicting computer_action type target scopes');
    if(!['auto','browser'].includes(target)||nativeConflict(args))
      fail('Browser type target conflicts with an explicit native selector or input scope');
    if(![args.selector,args.browser_text,args.name].some(nonEmpty))
      fail('Pinned browser type requires a CSS selector or browser text locator');
    if(automatic){
      let ready;
      try{ready=await browserAvailable();}catch(error){throw terminal(error);}
      if(!ready)fail('Pinned browser type is unavailable: no local CDP endpoint is available');
    }
    return attemptBrowser();
  }

  if(target==='ocr'||target==='coordinates')throw new Error('computer_action type requires a native UI, browser, or window target');
  if(target==='window')return typeNative(windowTextArgs());
  if(!automatic)return typeNative({...args,method:args.method||'accessibility'});

  // Keep the existing native-first resolution for legacy shared names, but
  // once the browser path is actually used, a failed/ambiguous DOM edit is
  // terminal. Only an unpinned name with no browser endpoint can continue to
  // the existing explicit window resolution without a browser mutation.
  const failures=[];
  if(hasUi){
    try{return await typeNative({...args,method:'accessibility'});}
    catch(error){
      if(pinnedUi)throw staleUiError();
      failures.push('accessibility: '+String(error?.message||error).slice(0,300));
    }
  }
  if(hasBrowser&&!nativeConflict(args)){
    if(await browserAvailable())return attemptBrowser();
    failures.push('browser DOM: no local CDP endpoint is available');
  }
  if(args.window_id||args.pid!=null||args.app||args.window_title||args.title){
    try{return await typeNative(windowTextArgs());}
    catch(error){failures.push('window: '+String(error?.message||error).slice(0,300));}
  }
  if(failures.length)throw new Error('computer_action type targeting failed: '+failures.join('; '));
  throw new Error('computer_action type requires a native UI, browser, or window target');
}
