import { isTerminalPointerError, isNoInputTarget, uncertainPointerError } from './windows-checked-pointer.mjs';

// Each callback is selected internally by computerAction, not by MCP input.
// A backend that may have delivered the click is terminal, even if its reply
// is lost. Preserve fallback only when no click was started/confirmed possible.
export async function routeAutomaticClick({nativeWindows,clickUi,staleUiError,browserAvailable,clickBrowser,clickOcr,clickCoordinates}) {
  const failures=[];
  if(clickUi){
    try{return await clickUi();}
    catch(error){
      if(isTerminalPointerError(error))throw error;
      if(staleUiError)throw staleUiError();
      if(nativeWindows&&!isNoInputTarget(error))throw uncertainPointerError();
      failures.push(`accessibility: ${String(error?.message||error).slice(0,300)}`);
    }
  }
  if(clickBrowser){
    if(await browserAvailable()){
      try{return await clickBrowser();}
      catch(error){if(isTerminalPointerError(error))throw error;throw uncertainPointerError();}
    }else{
      failures.push('browser DOM: no local CDP endpoint is available');
    }
  }
  if(clickOcr){
    try{return await clickOcr();}
    catch(error){
      // clickOcrText wraps failures after its pointer dispatch in a typed
      // terminal input error. Discovery/capture errors are pre-dispatch only.
      if(isTerminalPointerError(error))throw error;
      failures.push(`OCR: ${String(error?.message||error).slice(0,300)}`);
    }
  }
  if(clickCoordinates)return clickCoordinates();
  if(failures.length)throw new Error(`computer_action click targeting failed: ${failures.join('; ')}`);
  throw new Error('computer_action click requires a UI/browser/OCR target or x/y coordinates');
}
