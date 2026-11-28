function normalizedTitle(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function desktopNodeWindowTitle(node) {
  if (typeof node?.window === 'string' && node.window.trim()) return node.window.trim();
  if (/frame|window|dialog/i.test(String(node?.role || '')) && typeof node.name === 'string') return node.name.trim();
  return '';
}

export function matchActiveDesktopWindow(windowRows, activeNode) {
  if (!activeNode || !Array.isArray(windowRows)) return null;
  const rows = windowRows.filter(row => row && typeof row === 'object');
  const pid = Number(activeNode.pid);
  const knownPid = Number.isSafeInteger(pid) && pid > 0;
  const title = normalizedTitle(desktopNodeWindowTitle(activeNode));
  const samePid = row => knownPid && Number(row.pid) === pid;
  const unique = matches => matches.length === 1 ? matches[0] : null;
  if (!title) return knownPid ? unique(rows.filter(samePid)) : null;

  const exact = rows.filter(row => normalizedTitle(row.title) === title);
  const exactPid = exact.filter(samePid);
  if (exactPid.length) return unique(exactPid);
  // XWayland may omit the window PID. Permit a unique exact title only
  // when no known PID conflicts with the accessibility identity.
  const unknownPid = row => !(Number.isSafeInteger(Number(row.pid)) && Number(row.pid) > 0);
  if (knownPid && exact.some(row => !unknownPid(row))) return null;
  return unique(exact);
}


// Native inventories can contain background windows. Only explicit focus or
// active top-level evidence may scope a composite desktop/browser snapshot.
export function selectActiveDesktopNode(nodes) {
  const rows = Array.isArray(nodes) ? nodes.filter(node => node && typeof node === 'object') : [];
  const active = rows.filter(node => node.active === true &&
    /frame|window|dialog/i.test(String(node.role || '')) && desktopNodeWindowTitle(node) &&
    !/desktop icons/i.test(desktopNodeWindowTitle(node)));
  if (active.length) return active.length === 1 ? active[0] : null;
  const focusedNodes = rows.filter(node => node.focused === true);
  if (!focusedNodes.length) return null;
  // Conflicting focus identities are not a trustworthy active application.
  const identities = new Set(focusedNodes.map(node => JSON.stringify([
    Number(node.pid) || null, normalizedTitle(node.app), normalizedTitle(desktopNodeWindowTitle(node))
  ])));
  if (identities.size !== 1) return null;
  const focusScore = node => {
    const app = String(node.app || '').toLowerCase();
    const windowName = String(node.window || '').trim();
    const role = String(node.role || '').toLowerCase();
    let score = 0;
    if (windowName) score += 100;
    if (app && app !== 'gnome-shell') score += 40;
    if (node.name) score += 15;
    if (!['window','filler','panel'].includes(role)) score += 15;
    if (Number(node.width) >= 100 && Number(node.height) >= 100) score += 10;
    if (/desktop icons/i.test(windowName)) score -= 80;
    if (app === 'gnome-shell' && !windowName) score -= 120;
    return score;
  };
  return focusedNodes.sort((a,b) => focusScore(b)-focusScore(a))[0];
}
