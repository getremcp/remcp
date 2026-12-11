import { encode, renderUnicode, renderUnicodeCompact, renderSVG } from 'uqr';

const USER_CODE_PATTERN = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/;

// A QR is a shortcut to the existing device review screen, not a login token.
// Only encode the same-origin HTTPS /device URL containing this exact short-lived code.
export function formatPairingQr({ server, approvalUrl, userCode, output = process.stdout, env = process.env }) {
  if (!USER_CODE_PATTERN.test(String(userCode))) return null;

  let origin;
  let url;
  try {
    origin = new URL(server);
    url = new URL(approvalUrl);
  } catch { return null; }
  if (origin.protocol !== 'https:' || url.protocol !== 'https:' || url.origin !== origin.origin ||
    url.username || url.password || url.hash || url.pathname !== '/device' ||
    url.searchParams.size !== 1 || url.searchParams.get('user_code') !== userCode) return null;

  return formatTerminalQr(url.href, output, env);
}

const DASHBOARD_URL = 'https://remcp.site/app';

function formatTerminalQr(payload, output, env) {
  if (!output?.isTTY || env.TERM === 'dumb' || env.NO_COLOR || env.REMCP_INSTALL_PLAIN === '1') return null;
  const columns = terminalSize(output.columns);
  const height = terminalSize(output.rows);
  const backgroundOnly = needsBackgroundQr(env);
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG;
  const appleCompact = env.TERM_PROGRAM === 'Apple_Terminal' &&
    /^xterm-256color$/i.test(env.TERM || '') && (!locale || /utf-?8/i.test(locale));
  // Prefer solid cells on Apple Terminal, but a verified UTF-8/256-color
  // compact fallback fits ordinary 80x24 windows without resizing them.
  const modes = backgroundOnly ? (appleCompact ? [true, false] : [true]) : [false];
  // Four light modules on every edge; leave room for guidance and polling.
  for (const full of modes) {
    for (const ecc of ['M', 'L']) {
      let matrix;
      try { matrix = encode(payload, { ecc, border: 4 }); }
      catch { return null; }
      const width = matrix.size * (full ? 2 : 1);
      const rows = full ? matrix.size : Math.ceil(matrix.size / 2);
      if (width >= columns || rows + 3 > height) continue;
      const options = { ecc, border: 4 };
      return full ? renderBackgroundQr(payload, options, env) : renderCompactQr(payload, options, matrix.size, env);
    }
  }
  return null;
}

function terminalSize(value) {
  return Number.isInteger(value) && value > 0 ? value : 0;
}

function needsBackgroundQr(env) {
  const term = String(env.TERM || '');
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG;
  // Linux VT fonts can replace Unicode blocks with hash glyphs even in UTF-8.
  return env.TERM_PROGRAM === 'Apple_Terminal' || /^(linux|cons25|vt[0-9]+|ansi)(?:$|[-.])/i.test(term) ||
    Boolean(locale && !/utf-?8/i.test(locale));
}

function renderBackgroundQr(payload, options, env) {
  // uqr's renderANSI uses ideographic spaces. Two ASCII spaces are safer for
  // legacy console fonts, ambiguous-width locales and Apple Terminal.
  const apple = env.TERM_PROGRAM === 'Apple_Terminal' && /256color/i.test(env.TERM || '');
  const blackChar = apple ? '\x1b[48;5;16m  ' : '\x1b[40m  ';
  const whiteChar = apple ? '\x1b[48;5;231m  ' : '\x1b[47m  ';
  return renderUnicode(payload, { ...options, blackChar, whiteChar })
    .split('\n').map(line => line + '\x1b[0m').join('\n');
}

function renderCompactQr(payload, options, size, env) {
  const paint = /truecolor|24bit/i.test(env.COLORTERM || '') ?
    '\x1b[38;2;255;255;255;48;2;0;0;0m' :
    /256color/i.test(env.TERM || '') ? '\x1b[38;5;231;48;5;16m' : '\x1b[97;40m';
  const lines = renderUnicodeCompact(payload, options).split('\n');
  // uqr 0.1.3 treats the nonexistent lower half of an odd-height matrix as
  // black. The final real row is entirely quiet zone, so pad it with white.
  if (size % 2) lines[lines.length - 1] = '█'.repeat(size);
  if (env.TERM_PROGRAM === 'Apple_Terminal') {
    // Apple Terminal can leave interline gaps around full-block glyphs.
    // Paint solid modules as background cells; use glyphs only for mixed pairs.
    const white = '\x1b[48;5;231m', black = '\x1b[48;5;16m';
    return lines.map(line => '\x1b[38;5;16m' + [...line.matchAll(/([█▄▀ ])\1*/g)].map(([run, glyph]) => {
      const character = glyph === '▄' ? '▀' : glyph === '▀' ? '▄' : ' ';
      return (glyph === ' ' ? black : white) + character.repeat(run.length);
    }).join('') + '\x1b[0m').join('\n');
  }
  return lines.map(line => paint + line + '\x1b[0m').join('\n');
}

export function printDashboardQr({ output = process.stdout, env = process.env, svg = false } = {}) {
  if (svg) {
    output.write(renderSVG(DASHBOARD_URL, { ecc: 'M', border: 4 }) + '\n');
    return;
  }
  const qr = formatTerminalQr(DASHBOARD_URL, output, env);
  if (!qr) {
    output.write('Open https://remcp.site/app to view your dashboard.\n');
    if (output?.isTTY && env.TERM !== 'dumb' && !env.NO_COLOR && env.REMCP_INSTALL_PLAIN !== '1') {
      output.write('For a QR code, enlarge your terminal and run remcp dashboard-qr, or save an image: remcp dashboard-qr --svg > remcp-dashboard.svg\n');
    }
    return;
  }
  output.write('Scan to open the dashboard\n' + qr + '\n');
}

export function printPairingQr({ server, approvalUrl, userCode, output = process.stdout, env = process.env }) {
  const qr = formatPairingQr({ server, approvalUrl, userCode, output, env });
  if (!qr) return false;
  output.write('Scan with your phone to review this computer:\n');
  output.write(qr + '\n');
  output.write('Check the computer name before approving.\n');
  return true;
}
