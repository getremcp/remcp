// A CDP discovery record can advertise a URL before the page's JS context
// commits navigation. Bind actions to the origin actually discovered, not a
// transient about:blank or an unrelated replacement page.
export function assertLiveTargetOrigin(discoveredUrl, liveUrl) {
  let expected;
  let actual;
  try {
    expected=new URL(discoveredUrl);
    actual=new URL(liveUrl);
  } catch {
    throw new Error('Browser target URL could not be verified before action');
  }
  if (expected.origin !== actual.origin ||
      (expected.protocol === 'about:' && discoveredUrl !== liveUrl)) {
    throw new Error('Browser target origin changed before action; refresh tabs');
  }
}


// Composite desktop snapshots are scoped to a specific discovered page, not
// merely an origin. Keep ordinary explicit browser operations unchanged.
export async function readBrowserTargetUrl(session,target,evaluate,requireUnique=false) {
  if (!requireUnique) return evaluate(session,'location.href');
  const live=await evaluate(session,'({url:location.href,title:document.title})');
  if (typeof live?.url!=='string'||typeof live.title!=='string'||typeof target.title!=='string'||
      live.url!==target.url||live.title.trim().toLowerCase()!==target.title.trim().toLowerCase())
    throw new Error('Browser target identity changed during scoped snapshot; refresh tabs');
  return live.url;
}
