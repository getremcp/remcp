import test from 'node:test';
import assert from 'node:assert/strict';
import { encode } from 'uqr';
import { formatPairingQr, printPairingQr } from '../src/cli/pairing-qr.mjs';

const origin = 'https://remcp.site';
const code = 'ABCD-EFGH';
const approvalUrl = `${origin}/device?user_code=${code}`;
const tty = { isTTY: true, columns: 80, rows: 24 };

test('terminal QR uses the exact existing expiring device-approval URL', () => {
  const qr = formatPairingQr({ server: origin, approvalUrl, userCode: code, output: tty, env: {} });
  assert.ok(qr, 'the QR must render on a supported interactive terminal');
  assert.match(qr, /\x1b\[97;40m/);
  const lines = qr.split('\n').map(line => line.replace(/\x1b\[[0-9;]*m/g, ''));
  const matrix = encode(approvalUrl, { ecc: 'M', border: 4 });
  assert.equal(lines.length, Math.ceil(matrix.size / 2));
  assert.equal(lines[0].length, matrix.size);
  assert.ok(lines.every(line => line.length === matrix.size));
  // Check every QR cell survives compact rendering, including the quiet zone.
  for (let row = 0; row < lines.length; row++) {
    for (let col = 0; col < matrix.size; col++) {
      const glyph = lines[row][col];
      const top = glyph === '▄' || glyph === ' ';
      const bottom = glyph === '▀' || glyph === ' ';
      assert.equal(top, matrix.data[row * 2]?.[col] ?? false);
      assert.equal(bottom, matrix.data[row * 2 + 1]?.[col] ?? false);
    }
  }
});

test('QR output never replaces manual code, and has concise safety guidance', () => {
  let text = '';
  const output = { isTTY: true, columns: 90, rows: 24, write: chunk => { text += chunk; } };
  assert.equal(printPairingQr({ server: origin, approvalUrl, userCode: code, output, env: {} }), true);
  assert.match(text, /Scan with your phone/);
  assert.match(text, /Check the computer name before approving/);
  assert.ok(text.includes('\x1b[97;40m'));
});

test('QR is skipped safely when there is no readable interactive terminal', () => {
  for (const options of [
    { output: { isTTY: false, columns: 120 }, env: {} },
    { output: { isTTY: true, columns: 20 }, env: {} },
    { output: tty, env: { TERM: 'dumb' } },
    { output: tty, env: { NO_COLOR: '1' } },
  ]) {
    assert.equal(formatPairingQr({ server: origin, approvalUrl, userCode: code, ...options }), null);
  }
});

test('QR rejects links that could redirect a phone or reveal another code', () => {
  for (const [server, url, userCode] of [
    [origin, 'https://attacker.example/device?user_code=ABCD-EFGH', code],
    [origin, 'http://remcp.site/device?user_code=ABCD-EFGH', code],
    [origin, 'https://remcp.site/device?user_code=ZZZZ-2222', code],
    [origin, 'https://remcp.site/device?user_code=ABCD-EFGH&next=https://bad.example', code],
    [origin, 'https://remcp.site/device?user_code=ABCD-EFGH#fragment', code],
    [origin, 'https://remcp.site/device/other?user_code=ABCD-EFGH', code],
    ['http://localhost:3000', 'http://localhost:3000/device?user_code=ABCD-EFGH', code],
    [origin, approvalUrl, 'abcd-efgh'],
    [origin, approvalUrl, 'ABCD-1234'],
  ]) {
    assert.equal(formatPairingQr({ server, approvalUrl: url, userCode, output: tty, env: {} }), null);
  }
});

test('native Linux console renders solid ANSI backgrounds with no glyph dependency', () => {
  for (const [columns, rows, ecc] of [[170, 48, 'M'], [80, 48, 'L']]) {
    const qr = formatPairingQr({ server: origin, approvalUrl, userCode: code,
      output: { isTTY: true, columns, rows }, env: { TERM: 'linux', LANG: 'en_US.UTF-8' } });
    assert.ok(qr);
    const expected = encode(approvalUrl, { ecc, border: 4 });
    const cells = qr.split('\n').map(line => {
      assert.match(line, /^(?:\x1b\[(?:40|47)m(?:  )+)+\x1b\[0m$/);
      return [...line.matchAll(/\x1b\[(40|47)m((?:  )+)/g)]
        .flatMap(([, color, spaces]) => Array(spaces.length / 2).fill(color === '40'));
    });
    assert.deepEqual(cells, expected.data);
    assert.ok(cells.every(row => row.length * 2 < columns));
    assert.ok(cells.length + 3 <= rows);
  }
});

test('native VT aliases and non-UTF locales avoid block glyphs', () => {
  for (const env of [{ TERM: 'linux-16color' }, { TERM: 'vt100' },
    { TERM: 'xterm', LC_ALL: 'C', LANG: 'en_US.UTF-8' }]) {
    const qr = formatPairingQr({ server: origin, approvalUrl, userCode: code,
      output: { isTTY: true, columns: 170, rows: 48 }, env });
    assert.ok(qr);
    assert.doesNotMatch(qr, /[^\x00-\x7f]/);
  }
});

test('QR never wraps or overflows short terminals, manual pairing remains available', () => {
  for (const [env, columns, rows] of [[{ TERM: 'linux' }, 80, 24],
    [{ TERM: 'linux' }, 74, 48], [{ TERM: 'xterm' }, 80, 18]]) {
    let text = '';
    assert.equal(printPairingQr({ server: origin, approvalUrl, userCode: code,
      output: { isTTY: true, columns, rows, write: chunk => { text += chunk; } }, env }), false);
    assert.equal(text, '');
  }
});

test('compact rendering honors high-contrast terminal color capabilities', () => {
  for (const [env, paint] of [[{ TERM: 'xterm-256color' }, '\x1b[38;5;231;48;5;16m'],
    [{ COLORTERM: 'truecolor' }, '\x1b[38;2;255;255;255;48;2;0;0;0m']]) {
    const qr = formatPairingQr({ server: origin, approvalUrl, userCode: code, output: tty, env });
    assert.ok(qr?.startsWith(paint));
  }
});

test('Apple Terminal prefers solid cells and uses verified compact fallback in small UTF-8 windows', () => {
  const env = { TERM_PROGRAM: 'Apple_Terminal', TERM: 'xterm-256color' };
  const args = { server: origin, approvalUrl, userCode: code, env };
  const small = formatPairingQr({ ...args, output: { isTTY: true, columns: 80, rows: 24 } });
  assert.ok(small?.startsWith('\x1b[38;5;16m\x1b[48;5;231m'));
  assert.doesNotMatch(small,/█/);
  assert.ok(small.split('\n').length + 3 <= 24);
  assert.equal(formatPairingQr({ ...args, env: {...env,LC_ALL:'C'}, output: { isTTY: true, columns: 80, rows: 24 } }), null);
  const qr = formatPairingQr({ ...args, output: { isTTY: true, columns: 170, rows: 48 } });
  assert.ok(qr);
  assert.doesNotMatch(qr, /[^\x00-\x7f]/);
  const cells = qr.split('\n').map(line =>
    [...line.matchAll(/\x1b\[48;5;(16|231)m  /g)].map(([,color])=>color==='16'));
  assert.deepEqual(cells, encode(approvalUrl,{ecc:'M',border:4}).data);
});

test('unknown TTY dimensions and explicit plain mode fail closed', () => {
  for (const [output, env] of [[{isTTY:true,columns:80}, {}],
    [{isTTY:true,rows:24}, {}], [tty,{REMCP_INSTALL_PLAIN:'1'}]]) {
    assert.equal(formatPairingQr({server:origin,approvalUrl,userCode:code,output,env}),null);
  }
});

test('native Linux console prefers ECC M, uses L only when it fits, and fails closed otherwise', () => {
  const parse = qr => qr.split('\n').map(line => {
    assert.match(line, /^(?:\x1b\[(?:40|47)m  )+\x1b\[0m$/);
    return [...line.matchAll(/\x1b\[(40|47)m  /g)].map(([, color]) => color === '40');
  });
  const render = (columns, rows) => formatPairingQr({ server: origin, approvalUrl, userCode: code,
    output: { isTTY: true, columns, rows }, env: { TERM: 'linux', LC_ALL: 'C' } });
  const m = encode(approvalUrl, { ecc: 'M', border: 4 });
  const l = encode(approvalUrl, { ecc: 'L', border: 4 });
  assert.ok(m.size > l.size);
  const wide = parse(render(83, 48));
  assert.deepEqual(wide, m.data);
  assert.equal(wide[0].length, m.size);
  const narrow = parse(render(82, 48));
  assert.deepEqual(narrow, l.data);
  assert.equal(narrow[0].length, l.size);
  assert.deepEqual(parse(render(83, 43)), l.data);
  assert.deepEqual(parse(render(75, 40)), l.data);
  for (const [columns, rows] of [[74, 48], [83, 39], [82, 39], [66, 80], [0, 80]]) {
    assert.equal(render(columns, rows), null, `${columns}x${rows}`);
  }
  for (let row = 0; row < 4; row++) {
    assert.ok(l.data[row].every(cell => cell === false), 'four-module quiet zone top');
    assert.ok(l.data[l.size - 1 - row].every(cell => cell === false), 'four-module quiet zone bottom');
  }
  for (const row of l.data) {
    assert.ok(row.slice(0, 4).every(cell => cell === false), 'four-module quiet zone left');
    assert.ok(row.slice(-4).every(cell => cell === false), 'four-module quiet zone right');
  }
});

test('native Linux console keeps manual fallback with no color, plain mode or unknown dimensions', () => {
  for (const [output, env] of [
    [{ isTTY: false, columns: 170, rows: 48 }, { TERM: 'linux' }],
    [{ isTTY: true, columns: 170, rows: 48 }, { TERM: 'linux', NO_COLOR: '1' }],
    [{ isTTY: true, columns: 170, rows: 48 }, { TERM: 'linux', REMCP_INSTALL_PLAIN: '1' }],
    [{ isTTY: true, columns: 170, rows: 48 }, { TERM: 'dumb' }],
    [{ isTTY: true, columns: 170 }, { TERM: 'linux' }],
    [{ isTTY: true, rows: 48 }, { TERM: 'linux' }],
  ]) {
    assert.equal(formatPairingQr({ server: origin, approvalUrl, userCode: code, output, env }), null);
  }
});
