// Page.navigate may resolve successfully while Chrome explicitly reports a
// navigation error. Treat that as a failed tool call, without echoing CDP's
// errorText (which may contain user data) into diagnostics.
export function requireSuccessfulBrowserNavigation(result) {
  if (typeof result?.errorText === 'string' && result.errorText.trim()) {
    throw new Error('Browser navigation failed: Chrome reported an unsuccessful navigation');
  }
}

// Register before sending the command so a fast page cannot lose its load
// event. Explicit no-wait and same-document navigation never wait for an
// event that will not arrive. Always release the waiter on command failure.
export async function navigateBrowserPage(session,url,{wait=true,timeoutMs=15_000}={}) {
  const controller=new AbortController();
  const loaded=wait===false?null:session.waitFor('Page.loadEventFired',timeoutMs,controller.signal).catch(()=>null);
  try {
    const result=await session.send('Page.navigate',{url},'',timeoutMs);
    requireSuccessfulBrowserNavigation(result);
    if(!result.loaderId)controller.abort();
    if(loaded)await loaded;
    return result;
  } finally {controller.abort();}
}
