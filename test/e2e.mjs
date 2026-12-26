// End-to-end test: loads the unpacked extension into a throwaway headless
// Brave/Chrome profile, opens the real popup through Extensions.triggerAction
// (which grants activeTab like a toolbar click), clicks each capture mode and
// checks the pixels of the image the viewer tab shows.
//
//   node test/e2e.mjs [path-to-browser-binary]
//
// test/run.mjs runs its groups side by side; PAGESNAP_ONLY=edit,share runs
// those alone.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readdir, rm, readFile, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const BROWSER = process.argv[2] || process.env.BROWSER || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const ROOT = resolve(import.meta.dirname, '..');
// PAGESNAP_DPR=1.5 exercises fractional pixel ratios, where frame seams show up.
const DPR = Number(process.env.PAGESNAP_DPR || 2);
// PAGESNAP_WIDE=1 plays a wide-gamut display, as Macs have, whose captures come
// in the display's own colours.
const WIDE = process.env.PAGESNAP_WIDE === '1';
// PAGESNAP_HEADED=1 runs a visible window, which also exercises Window capture:
// the picker is answered by a flag that selects this test's own window by
// title, so nothing else on screen is ever captured.
const HEADED = process.env.PAGESNAP_HEADED === '1';
const WINDOW_TITLE = 'PageCensor window target';
const W = 1000;
const H = 700;
const BANDS = ['#1e88e5', '#43a047', '#fdd835', '#8e24aa', '#00acc1', '#f4511e', '#6d4c41', '#3949ab', '#c0ca33', '#d81b60', '#00897b', '#5e35b1'];
const HEADER = '#ff0000';

const bands = (n, h) => BANDS.slice(0, n).map((c) => `<div style="height:${h}px;background:${c}"></div>`).join('');
const PAGES = {
  // Document scroll with a fixed header that must appear once, at the top.
  '/long': `<body style="margin:0"><div style="position:fixed;top:0;left:0;right:0;height:60px"><div style="visibility:visible;height:60px;background:${HEADER}"></div></div>${bands(12, 500)}</body>`,
  // App-style layout: the body never scrolls, an inner pane does.
  '/inner': `<body style="margin:0;height:100vh;overflow:hidden"><div style="height:50px;background:${HEADER}"></div>
    <div id="pane" style="position:absolute;top:50px;bottom:0;left:0;right:0;overflow:auto">${bands(8, 400)}</div></body>`,
};

PAGES['/sticky'] = `<body style="margin:0">
  <div id="nav" style="height:40px;background:#ff00ff"></div>
  <div style="height:1000px;background:${BANDS[0]}"></div>
  <div style="position:sticky;top:0;height:80px;background:#00ff00"></div>
  ${bands(6, 500)}
  <script>
    // A header that a scroll handler pins, as many sites do.
    addEventListener('scroll', () => {
      const pin = scrollY > 100;
      nav.style.cssText = 'height:40px;background:#ff00ff;' + (pin ? 'position:fixed;top:0;left:0;right:0' : '');
      document.body.style.paddingTop = pin ? '40px' : '';
    });
  </script></body>`;
PAGES['/wintarget'] = `<title>${WINDOW_TITLE}</title><body style="margin:0;height:3000px;background:#00ff00"></body>`;
// Taller than Chromium's canvas side limit at DPR 2, so the result must be scaled.
PAGES['/tall'] = `<body style="margin:0">${bands(10, 2000)}</body>`;

// Default 8px body margin: the document overflows by 16px, yet the pane is what scrolls.
PAGES['/inner-margin'] = `<body style="height:100vh;overflow:hidden"><div style="height:50px;background:${HEADER}"></div>
  <div id="pane" style="position:absolute;top:50px;bottom:0;left:0;right:0;overflow:auto">${bands(8, 400)}</div></body>`;
// A web component whose fixed header lives in its shadow root.
PAGES['/shadow'] = `<body style="margin:0"><x-app>${bands(8, 500)}</x-app><script>
  customElements.define('x-app', class extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: 'open' }).innerHTML =
        '<div style="position:fixed;top:0;left:0;right:0;height:60px;background:${HEADER}"></div><slot></slot>';
    }
  });</script></body>`;
// Wider than the viewport, with a marker column at the left edge.
// Snaps back from anything below 1500 px, as scroll-jacking pages do.
PAGES['/stuck'] = `<body style="margin:0">${bands(10, 500)}<script>addEventListener('scroll', () => { if (scrollY > 1500) scrollTo(0, 1500); });</script></body>`;
// Wider than one 16384-pixel render at 2x: the right edge must be real content.
PAGES['/verywide'] = `<body style="margin:0;width:9000px;height:600px;background:${BANDS[0]}"><div style="position:absolute;left:8800px;top:0;width:200px;height:600px;background:#ff00ff"></div></body>`;
PAGES['/wide'] = `<body style="margin:0;width:3000px"><div style="position:absolute;left:0;top:0;width:200px;height:3000px;background:#ff00ff"></div>${bands(6, 500)}</body>`;

PAGES['/snap'] = `<style>html { scroll-snap-type: y mandatory } div { scroll-snap-align: start }</style><body style="margin:0">${bands(12, 400)}</body>`;
// Scrollbars inside the page: plain, styled the WebKit way, styled both ways
// (the standard one wins), and a WebKit one inside a plain one.
PAGES['/bars'] = `<style>.w::-webkit-scrollbar { width: 24px } .w::-webkit-scrollbar-thumb { background: #ff00ff } .s { scrollbar-color: #ff00ff #00ff00 }
  .p { width: 400px; height: 120px; overflow-y: scroll; background: ${BANDS[1]} }</style><body style="margin:0;background:${BANDS[0]}">
  ${['p', 'p w', 'p w s'].map((c) => `<div class="${c}"><div style="height:2000px"></div></div>`).join('')}
  <div class="p" style="height:150px"><div class="p w"><div style="height:2000px"></div></div><div style="height:2000px"></div></div></body>`;
// <body> as its own scroller, not the window's.
PAGES['/bodybar'] = `<style>html { overflow: hidden; height: 100% } body { margin: 0; height: 100%; overflow-y: scroll; background: ${BANDS[0]} }</style><body><div style="height:3000px"></div></body>`;
// Without a doctype <html>'s client size is its own box; the window is wider.
PAGES['/quirks'] = `<style>html { width: 600px } body { margin: 0 }</style><body><div style="width:900px;height:3000px;background:${BANDS[0]}"></div></body>`;
// Right-aligned content, on a page with a window scrollbar and one without.
for (const [path, height] of [['/right', 3000], ['/right-short', 300]]) {
  PAGES[path] = `<!doctype html><body style="margin:0;height:${height}px;background:${BANDS[0]}"><div style="position:absolute;right:0;top:0;width:100px;height:200px;background:#ff00ff"></div></body>`;
}
PAGES['/modal'] = `<body style="margin:0;background:${BANDS[0]}"><dialog id="d" style="width:600px;height:400px;padding:0;border:0;background:${BANDS[1]}"></dialog><script>d.showModal()</script></body>`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (msg.method) this.onEvent?.(msg);
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      msg.error ? p.reject(new Error(`${p.method}: ${msg.error.message}`)) : p.resolve(msg.result);
    };
    this.ready = new Promise((r, j) => { this.ws.onopen = r; this.ws.onerror = j; });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
  }
}

async function waitFor(fn, what, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// The name of a finished download in `dir`. The browser first puts an empty
// file under the final name; read, it is no picture, and once removed, the real
// one still arrives.
const downloaded = (dir, ending) => waitFor(async () => {
  for (const name of await readdir(dir)) if (ending.test(name) && (await stat(join(dir, name)).catch(() => null))?.size) return name;
  return null;
}, `a ${ending.source} download`);

// A solid-colour PNG, built by hand so the test needs no image library.
function png(width, height, [r, g, b]) {
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const LAZY = '#00c853';
// Served slowly, as a real network image would be.
const lazyPng = png(400, 300, [0x00, 0xc8, 0x53]);
// Below the fold, so a one-pass render without scrolling sees a blank.
PAGES['/lazy'] = `<body style="margin:0"><div style="height:5000px;background:${BANDS[0]}"></div>
  <img loading="lazy" src="/lazy.png" width="400" height="300" style="display:block">
  <div style="height:1000px;background:${BANDS[1]}"></div></body>`;

// Lazy images that never load, as they are never on screen: one in a closed menu
// and one further along a carousel.
PAGES['/lazy-hidden'] = `<body style="margin:0"><div style="display:none"><img loading="lazy" src="/lazy.png"></div>
  <div style="overflow:hidden;white-space:nowrap;height:100px"><div style="display:inline-block;width:9000px"></div><img loading="lazy" src="/lazy.png" width="400" height="100"></div>
  ${bands(4, 500)}</body>`;

// Images a script fills in on the way down: one page through an observer, one
// through a scroll handler that runs at most every 60 ms.
const lazyRows = `${Array.from({ length: 12 }, () => `<div style="height:900px;background:${BANDS[0]}"></div><img data-src="/lazy.png" width="400" height="100" style="display:block">`).join('')}`;
PAGES['/lazy-observer'] = `<body style="margin:0">${lazyRows}<script>
  const seen = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting) e.target.src = e.target.dataset.src; });
  document.querySelectorAll('img').forEach((i) => seen.observe(i));</script></body>`;
PAGES['/lazy-handler'] = `<body style="margin:0">${lazyRows}<script>
  let due;
  const fill = () => { due = null; for (const i of document.querySelectorAll('img')) { const r = i.getBoundingClientRect(); if (r.bottom > 0 && r.top < innerHeight) i.src = i.dataset.src; } };
  addEventListener('scroll', () => { due ??= setTimeout(fill, 60); });</script></body>`;

PAGES['/lazy-pane'] = `<body style="margin:0;height:100vh;overflow:hidden"><div id="pane" style="position:absolute;inset:0;overflow:auto"><div style="height:2000px;background:${BANDS[0]}"></div>
  <script>pane.addEventListener('scroll', () => { if (pane.scrollTop > 1400 && !i.src) i.src = '/lazy.png'; });</script>
  <img id="i" width="400" height="300" style="display:block"><div style="height:1000px;background:${BANDS[1]}"></div></div></body>`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/lazy.png') {
    await sleep(300);
    res.writeHead(200, { 'content-type': 'image/png' });
    return res.end(lazyPng);
  }
  if (pathname.startsWith('/share/')) {
    const file = pathname === '/share/' ? 'index.html' : pathname.slice('/share/'.length);
    if (!/^(fonts\/)?[\w.-]+$/.test(file)) return res.writeHead(404).end();
    try {
      const body = await readFile(join(EXT, 'share', file));
      res.writeHead(200, { 'content-type': TYPES[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream' });
      return res.end(body);
    } catch {
      return res.writeHead(404).end();
    }
  }
  const page = PAGES[pathname];
  res.writeHead(page ? 200 : 404, { 'content-type': 'text/html' });
  res.end(page || 'not found');
});

// A minimal WebTorrent-style tracker (the same announce/offer/answer relay the
// public trackers run), so the share test needs no network. It records every
// relayed message so the test can check nothing readable passed through it.
const relayed = [];
const swarms = new Map();
// The same socket server is a Nostr relay at /relay. Each kind can be made to
// accept and then say nothing, so a share is held to the other one. Refusing
// instead would have the browser slow every later socket from these tabs.
const silent = { tracker: false, relay: true };
const listeners = new Map();

// BIP 340 verification, and the checks a public relay makes of an event.
const P = 2n ** 256n - 2n ** 32n - 977n;
const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
const mod = (a, m = P) => ((a % m) + m) % m;
const power = (base, exponent) => {
  let r = 1n;
  for (let b = mod(base), e = exponent; e; e >>= 1n, b = mod(b * b)) if (e & 1n) r = mod(r * b);
  return r;
};
const inverse = (a) => {
  let [r, next, x, y] = [P, mod(a), 0n, 1n];
  while (next) [r, next, x, y] = [next, r % next, y, x - y * (r / next)];
  return mod(x);
};
const plus = (a, b) => {
  if (!a || !b) return a ?? b;
  if (a[0] === b[0] && a[1] !== b[1]) return null;
  const slope = a[0] === b[0] ? 3n * a[0] * a[0] * inverse(2n * a[1]) : (b[1] - a[1]) * inverse(b[0] - a[0]);
  const x = mod(slope * slope - a[0] - b[0]);
  return [x, mod(slope * (a[0] - x) - a[1])];
};
const times = (point, n) => {
  let r = null;
  for (let p = point, k = n; k; k >>= 1n, p = plus(p, p)) if (k & 1n) r = plus(r, p);
  return r;
};
const sha = (...parts) => parts.reduce((h, p) => h.update(p), createHash('sha256')).digest();
function refusal({ id, pubkey, created_at, kind, tags, content, sig }) {
  // Relays differ in how they escape anything else when they hash an event.
  if (!/^[ -~]*$/.test(content)) return 'invalid: bad event id';
  if (sha(JSON.stringify([0, pubkey, created_at, kind, tags, content])).toString('hex') !== id) return 'invalid: bad event id';
  const tag = sha('BIP0340/challenge');
  const e = BigInt(`0x${sha(tag, tag, Buffer.from(sig.slice(0, 64) + pubkey + id, 'hex')).toString('hex')}`) % ORDER;
  const x = BigInt(`0x${pubkey}`);
  const root = power(x ** 3n + 7n, (P + 1n) / 4n);
  const r = plus(times(G, BigInt(`0x${sig.slice(64)}`)), times([x, root % 2n ? P - root : root], ORDER - e));
  return r && r[1] % 2n === 0n && r[0] === BigInt(`0x${sig.slice(0, 64)}`) ? '' : 'invalid: bad signature';
}
const tracker = createServer();
tracker.on('upgrade', (req, socket) => {
  const isRelay = req.url === '/relay';
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const send = (obj) => {
    const data = Buffer.from(JSON.stringify(obj));
    const head = data.length < 126 ? Buffer.from([0x81, data.length])
      : data.length < 65536 ? Buffer.from([0x81, 126, data.length >> 8, data.length & 255])
      : Buffer.concat([Buffer.from([0x81, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(data.length)); return b; })()]);
    if (!socket.destroyed) socket.write(Buffer.concat([head, data]));
  };
  let buffer = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const op = buffer[0] & 15;
      let len = buffer[1] & 127;
      let at = 2;
      if (len === 126) { len = buffer.readUInt16BE(2); at = 4; } else if (len === 127) { len = Number(buffer.readBigUInt64BE(2)); at = 10; }
      if (buffer.length < at + 4 + len) return;
      const mask = buffer.subarray(at, at + 4);
      const payload = Buffer.from(buffer.subarray(at + 4, at + 4 + len)).map((b, i) => b ^ mask[i % 4]);
      buffer = buffer.subarray(at + 4 + len);
      if (op === 8) return socket.end();
      if (op !== 1 || silent[isRelay ? 'relay' : 'tracker']) continue;
      const msg = JSON.parse(payload.toString());
      if (isRelay) {
        const [type, body, filter] = msg;
        if (type === 'REQ') {
          listeners.set(send, { name: body, room: filter['#x'][0], kind: filter.kinds[0] });
          send(['EOSE', body]);
        } else if (type === 'EVENT') {
          const why = refusal(body);
          send(['OK', body.id, !why, why]);
          if (why) continue;
          relayed.push(JSON.parse(Buffer.from(body.content, 'base64url').toString()));
          for (const [deliver, { name, room, kind }] of listeners) if (kind === body.kind && body.tags.some(([k, v]) => k === 'x' && v === room)) deliver(['EVENT', name, body]);
        }
        continue;
      }
      relayed.push(msg);
      const swarm = swarms.get(msg.info_hash) ?? new Map();
      swarms.set(msg.info_hash, swarm);
      if (msg.event === 'stopped') { swarm.delete(msg.peer_id); continue; }
      swarm.set(msg.peer_id, send);
      if (msg.answer) {
        swarm.get(msg.to_peer_id)?.({ action: 'announce', info_hash: msg.info_hash, peer_id: msg.peer_id, offer_id: msg.offer_id, answer: msg.answer });
      }
      // One offer to one peer, as the public trackers do, though they pick at
      // random: here the latest arrivals come first, so a recipient's offer
      // reaches the sender only if there are enough to go round.
      const others = [...swarm].filter(([peer]) => peer !== msg.peer_id).reverse().slice(0, msg.numwant);
      others.forEach(([, deliver], i) => {
        const offer = msg.offers?.[i];
        if (offer) deliver({ action: 'announce', info_hash: msg.info_hash, peer_id: msg.peer_id, offer_id: offer.offer_id, offer: offer.offer });
      });
    }
  });
  socket.on('close', () => listeners.delete(send));
  socket.on('error', () => {}); // a browser closing its tab drops the socket
});
await new Promise((r) => tracker.listen(0, '127.0.0.1', r));
const trackerUrl = `ws://127.0.0.1:${tracker.address().port}`;
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

// PAGESNAP_LIVE=1 shares through the real public tracker, relays and STUN servers.
// PAGESNAP_PUBLISHED=1 goes further and changes nothing at all, so the shipped
// receiver page, tracker, relays and STUN servers are exactly what is tested.
// Otherwise everything stays on this machine. The addresses are patched into a
// throwaway copy, so the product carries no test switch; a patch that no longer
// matches throws, which also catches a server its two policies do not allow.
const PUBLISHED = process.env.PAGESNAP_PUBLISHED === '1';
const LIVE = PUBLISHED || process.env.PAGESNAP_LIVE === '1';
const EXT = await mkdtemp(join(tmpdir(), 'pagesnap-ext-'));
for (const part of ['manifest.json', 'icons', 'share', 'src']) await cp(join(ROOT, part), join(EXT, part), { recursive: true });
async function patch(file, from, to) {
  const text = await readFile(join(EXT, file), 'utf8');
  if (!text.includes(from)) throw new Error(`${file} no longer contains ${from}`);
  await writeFile(join(EXT, file), text.replace(from, to));
}
if (!PUBLISHED) await patch('src/config.js', 'https://abhijeet34.github.io/pagesnap/', `${origin}/share/`);
if (!LIVE) {
  const source = await readFile(join(EXT, 'share/p2p.js'), 'utf8');
  const [trackers, relays] = ['TRACKERS', 'RELAYS'].map((name) => source.match(new RegExp(`^const ${name} = \\[(.+)\\];$`, 'm'))[1]);
  const hosts = `${trackers} ${relays}`.replaceAll(/[',]/g, '');
  await patch('share/p2p.js', trackers, `'${trackerUrl}'`);
  await patch('share/p2p.js', relays, `'${trackerUrl}/relay'`);
  await patch('share/p2p.js', (await readFile(join(EXT, 'share/p2p.js'), 'utf8')).match(/^const ICE = .+$/m)[0], 'const ICE = [];');
  await patch('share/index.html', `connect-src ${hosts};`, `connect-src ${trackerUrl};`);
  await patch('manifest.json', `connect-src data: ${hosts};`, `connect-src data: ${trackerUrl};`);
}

const profile = await mkdtemp(join(tmpdir(), 'pagesnap-e2e-'));
const browser = spawn(BROWSER, [
  // A visible window is colour-managed to the display's profile; sRGB keeps the
  // exact colour checks meaningful.
  ...(HEADED ? [`--auto-select-desktop-capture-source=${WINDOW_TITLE}`, '--force-color-profile=srgb'] : ['--headless=new']), `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--enable-unsafe-extension-debugging',
  '--no-first-run', ...(WIDE ? ['--force-color-profile=display-p3-d65'] : []), `--window-size=${W},${H}`, `--force-device-scale-factor=${DPR}`, 'about:blank',
], { stdio: 'ignore' });

const ONLY = process.env.PAGESNAP_ONLY?.split(',');
const want = (group) => !ONLY || ONLY.includes(group);

let failures = 0;
let ran = 0;
function check(name, ok, detail = '') {
  ran++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}

try {
  const port = await waitFor(async () => {
    try { return (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; } catch { return null; }
  }, 'browser start');
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const cdp = new CDP(webSocketDebuggerUrl);
  await cdp.ready;
  // The service worker's console goes into failure messages.
  const workerLog = [];
  cdp.onEvent = (msg) => {
    if (msg.method === 'Target.attachedToTarget' && msg.params.targetInfo.type === 'service_worker') {
      cdp.send('Runtime.enable', {}, msg.params.sessionId);
      cdp.send('Runtime.runIfWaitingForDebugger', {}, msg.params.sessionId);
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      workerLog.push(`${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`.slice(0, 400));
      if (workerLog.length > 20) workerLog.shift();
    }
  };
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'service_worker' }] });
  const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: EXT, enableInIncognito: true });
  // A trigger sent before the service worker registers opens the popup but
  // grants no activeTab, so wait for the worker first.
  await waitFor(async () => (await cdp.send('Target.getTargets')).targetInfos
    .some((t) => t.type === 'service_worker' && t.url.includes(extId)), 'service worker');

  const targets = async () => (await cdp.send('Target.getTargets')).targetInfos;
  const attach = async (targetId) => (await cdp.send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  const evaluate = async (session, expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  // Reads the toolbar title, where the extension reports errors, from one of
  // its own pages, so it works while the service worker is asleep.
  const extensionError = async () => {
    const { targetId } = await cdp.send('Target.createTarget', { url: `chrome-extension://${extId}/src/viewer.html#none`, background: true });
    try {
      const session = await attach(targetId);
      return await waitFor(() => evaluate(session, 'chrome.action?.getTitle({})').catch(() => null), 'extension page', 5000);
    } finally {
      await cdp.send('Target.closeTarget', { targetId });
    }
  };

  // PAGESNAP_SHOTS=<dir> saves the popup and viewer as PNGs for a visual check;
  // PAGESNAP_SCHEME=light|dark shoots them in that colour scheme.
  const shoot = async (session, name) => {
    if (!process.env.PAGESNAP_SHOTS) return;
    const scheme = process.env.PAGESNAP_SCHEME;
    if (scheme) await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }, session);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, session);
    await writeFile(join(process.env.PAGESNAP_SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
  };

  // Clicking the popup the instant it opens can beat the activeTab grant, which
  // no person can do. The popup can read the active tab's URL only once the
  // grant has landed, so wait for exactly that.
  const granted = (popupSession, path) => waitFor(
    () => evaluate(popupSession, `chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => t?.url === ${JSON.stringify(path)})`),
    `activeTab grant on ${path}`, 3000,
  ).catch(async (e) => {
    const seen = await evaluate(popupSession, 'chrome.tabs.query({}).then((ts) => ts.map((t) => [t.id, t.active, t.url ?? "-"]))');
    throw new Error(`${e.message}; popup sees ${JSON.stringify(seen)}`);
  });

  // Every tab gets a unique URL, so the tab to trigger is never confused with
  // an earlier tab of the same page.
  let opened = 0;
  const unique = (path) => `${origin}${path}?tab=${++opened}`;
  // Opens a page in a new tab, opens the real popup on it, and waits for the
  // activeTab grant to land.
  async function openPopup(path, setup) {
    const url = unique(path);
    const { targetId } = await cdp.send('Target.createTarget', { url });
    const page = await attach(targetId);
    await evaluate(page, 'new Promise((r) => document.readyState === "complete" ? r() : addEventListener("load", r))');
    if (setup) await setup(page);
    const tab = await waitFor(async () => (await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] }))
      .targetInfos.find((t) => t.url === url), `tab ${url}`);
    const seen = new Set((await targets()).map((t) => t.targetId));
    // Headless Brave now and then opens the popup without granting activeTab
    // to the tab; a person re-clicking the toolbar button is the same remedy.
    for (let attempt = 1; ; attempt++) {
      const before = new Set((await targets()).map((t) => t.targetId));
      await cdp.send('Extensions.triggerAction', { id: extId, targetId: tab.targetId });
      const popup = await waitFor(async () => (await targets()).find((t) => !before.has(t.targetId) && t.url.endsWith('/src/popup.html')), 'popup');
      const popupSession = await attach(popup.targetId);
      // Module scripts attach their listeners after the buttons exist; wait
      // for the load to finish so the click is not lost.
      await waitFor(() => evaluate(popupSession, 'document.readyState === "complete"'), 'popup ready');
      try {
        await granted(popupSession, url);
        for (const id of before) seen.add(id);
        seen.add(popup.targetId);
        return { targetId, page, popupSession, seen };
      } catch (e) {
        if (attempt === 3) throw e;
        await cdp.send('Target.closeTarget', { targetId: popup.targetId });
      }
    }
  }

  // The viewer tab that was not there before, and a page's area selection.
  const made = (seen) => async () => (await targets()).find((t) => !seen.has(t.targetId) && t.url.includes('/src/viewer.html#'));
  const overlay = (page) => waitFor(() => evaluate(page, 'document.documentElement.lastElementChild.tagName === "DIV"'), 'area overlay');

  // Clicks a mode in the real popup and returns the session of the viewer tab it opens.
  async function capture(path, mode, beforeViewer, setup) {
    const { page, popupSession, seen } = await openPopup(path, setup);
    await shoot(popupSession, `popup-${mode}`);
    // Stitched scrolling has no popup button; it is a shortcut-only mode, and
    // the popup sends the same request its shortcut does.
    await evaluate(popupSession, `(() => {
      const button = document.querySelector('[data-mode="${mode}"]');
      if (button) return button.click();
      chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => chrome.runtime.sendMessage({ type: 'capture', mode: '${mode}', tabId: t.id }));
    })()`);
    // Samples what the popup shows while the capture runs.
    const progress = [];
    let watching = true;
    const watcher = (async () => {
      while (watching) {
        // A closed popup never answers, so each poll gives up after a moment.
        const seenNow = await Promise.race([
          evaluate(popupSession, `(() => { const p = document.querySelector('.progress'); return p && !p.hidden ? p.querySelector('.progress-label').textContent + ' ' + p.querySelector('.progress-value').textContent : null; })()`).catch(() => null),
          sleep(300).then(() => null),
        ]);
        if (seenNow && progress.at(-1) !== seenNow) {
          progress.push(seenNow);
          if (/\d+%/.test(seenNow) && progress.length === 3) await shoot(popupSession, `popup-progress-${mode}`).catch(() => {});
        }
        await sleep(40);
      }
    })();
    const started = performance.now();
    if (beforeViewer) await beforeViewer(page);
    const viewer = await waitFor(made(seen), 'viewer')
      .catch(async (e) => {
        const popupState = await evaluate(popupSession, 'document.querySelector(".status").textContent + " | disabled=" + document.querySelector("button").disabled').catch((err) => `popup gone (${err.message.slice(0, 40)})`);
        throw new Error(`${e.message}; badge: ${await extensionError()}; popup: ${popupState}; worker log:\n  ${workerLog.join('\n  ')}`);
      });
    const took = performance.now() - started;
    if (!beforeViewer) console.log(`     ${path} ${mode} took ${(took / 1000).toFixed(1)} s`);
    const viewerSession = await attach(viewer.targetId);
    await waitFor(() => evaluate(viewerSession, 'document.querySelector("main img")?.complete && document.querySelector("main img").naturalWidth > 0'), 'image');
    await shoot(viewerSession, `viewer-${mode}`);
    watching = false;
    await watcher;
    const state = await evaluate(page, `({ y: scrollY, pane: document.getElementById('pane')?.scrollTop ?? 0 })`);
    return { viewer: viewerSession, page: { ...state, session: page }, progress, took };
  }

  // Returns [width, height, hex at each [x, y] in image pixels].
  // The way to the display's colours and back rounds by a few units, so there a
  // colour that close to one the pages use counts as it. An unconverted one is
  // tens of units off.
  const CLOSEST = `const closest = (hex) => ${WIDE ? `${JSON.stringify([...BANDS, HEADER, LAZY, '#ff00ff', '#00ff00'])}.find((c) => [1, 3, 5].every((i) => Math.abs(parseInt(c.slice(i, i + 2), 16) - parseInt(hex.slice(i, i + 2), 16)) <= 8)) ?? ` : ''}hex;`;
  const sample = (session, points) => evaluate(session, `(async () => {
    const img = document.querySelector('main img');
    const c = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    ${CLOSEST}
    const hex = ([x, y]) => closest('#' + [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)].map((v) => v.toString(16).padStart(2, '0')).join(''));
    return [img.naturalWidth, img.naturalHeight, ${JSON.stringify(points)}.map(hex)];
  })()`);

  // Counts pixels down one column that are not one of the expected colours:
  // a seam between frames shows up as a transparent or stale row.
  const strays = (session, x, palette) => evaluate(session, `(async () => {
    const img = document.querySelector('main img');
    const c = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(${x}, 0, 1, img.naturalHeight).data;
    const ok = new Set(${JSON.stringify(palette)});
    const bad = [];
    ${CLOSEST}
    for (let i = 0; i < data.length; i += 4) {
      const hex = closest('#' + [data[i], data[i + 1], data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join(''));
      if (data[i + 3] !== 255 || !ok.has(hex)) bad.push(\`y=\${i / 4} \${hex}/\${data[i + 3]}\`);
    }
    return bad;
  })()`);

  // Full page and scrolling capture of the document-scroll page.
  if (want('pages')) for (const mode of ['full', 'scroll']) {
    const { viewer, page } = await capture('/long', mode);
    const points = [[20, 30 * DPR], ...BANDS.map((_, i) => [20, (i * 500 + 250) * DPR]), [20, 1030 * DPR], [20, 5530 * DPR]];
    const [w, h, colors] = await sample(viewer, points);
    check(`${mode}: height covers the whole page`, h === 6000 * DPR, `${w}x${h}`);
    check(`${mode}: fixed header at the top`, colors[0] === HEADER, colors[0]);
    check(`${mode}: every band at its offset`, BANDS.every((c, i) => colors[i + 1] === c), colors.slice(1, 13).join(' '));
    check(`${mode}: fixed header not repeated`, colors[13] !== HEADER && colors[14] !== HEADER, `${colors[13]} ${colors[14]}`);
    check(`${mode}: page scroll restored`, page.y === 0, `scrollY=${page.y}`);
    const bad = await strays(viewer, 20, [HEADER, ...BANDS]);
    check(`${mode}: no seams between frames`, bad.length === 0, `${bad.length} stray px ${bad.slice(0, 6).join(', ')}`);
  }

  // Full page from a scrolled position still starts at the top of the document.
  if (want('pages')) {
    const { viewer, page } = await capture('/long', 'full', null, (p) => waitFor(() => evaluate(p, 'scrollTo(0, 2000), scrollY === 2000'), 'setup scroll'));
    const [w, h, colors] = await sample(viewer, [[20, 30 * DPR], ...BANDS.map((_, i) => [20, (i * 500 + 250) * DPR])]);
    check('full from scrolled page: whole page', h === 6000 * DPR && colors[0] === HEADER && BANDS.every((c, i) => colors[i + 1] === c), `${w}x${h} ${colors.join(' ')}`);
    check('full from scrolled page: scroll position kept', page.y === 2000, `scrollY=${page.y}`);
  }

  // Full page on an app-style page falls back to the inner pane.
  if (want('pages')) {
    const { viewer } = await capture('/inner', 'full');
    const [w, h, colors] = await sample(viewer, BANDS.slice(0, 8).map((_, i) => [20, (i * 400 + 200) * DPR]));
    check('full inner pane: falls back to the pane content', h === 3200 * DPR && BANDS.slice(0, 8).every((c, i) => colors[i] === c), `${w}x${h}`);
  }

  // Sticky bars stay in place, and a header pinned on scroll appears once.
  if (want('pages')) {
    const { viewer } = await capture('/sticky', 'scroll');
    const stickyAt = 1040;
    const [w, h, colors] = await sample(viewer, [[20, 20 * DPR], [20, (stickyAt + 40) * DPR], ...[1, 2, 3, 4].map((k) => [20, (stickyAt + 80 + k * 600 + 20) * DPR])]);
    check('sticky: page height', h === (40 + 1000 + 80 + 3000) * DPR, `${w}x${h}`);
    check('sticky: pinned header at the top', colors[0] === '#ff00ff', colors[0]);
    check('sticky: sticky bar at its place', colors[1] === '#00ff00', colors[1]);
    check('sticky: neither repeats further down', colors.slice(2).every((c) => c !== '#ff00ff' && c !== '#00ff00'), colors.slice(2).join(' '));
  }

  // Pages past the canvas limit come out scaled to fit, not cut off or failed.
  if (want('pages')) for (const mode of ['full', 'scroll']) {
    const { viewer } = await capture('/tall', mode);
    const [w, h, colors] = await sample(viewer, [[5, 5], [5, 0]]);
    const scale = h / (20000 * DPR);
    const bandColors = await sample(viewer, BANDS.slice(0, 10).map((_, i) => [5, Math.round((i * 2000 + 1000) * DPR * scale)]));
    const natural = 20000 * DPR;
    check(`${mode} tall: fits the canvas limit`, natural <= 32767 ? h === natural : h <= 32767 && h > 32000, `${w}x${h}`);
    check(`${mode} tall: every band at its scaled offset`, BANDS.slice(0, 10).every((c, i) => bandColors[2][i] === c), bandColors[2].join(' '));
    // Unscaled, every row is exactly one band colour; a gap between render
    // tiles or stitched frames shows up as a stray row.
    if (natural <= 32767) {
      const bad = await strays(viewer, 5, BANDS.slice(0, 10));
      check(`${mode} tall: no seams`, bad.length === 0, bad.slice(0, 3).join(', ') || 'none');
    }
  }

  // Right-aligned content keeps its place: the render itself has no scrollbar,
  // which would otherwise lay the page out wider than it was measured.
  if (want('layouts')) for (const path of ['/right', '/right-short']) {
    const { viewer } = await capture(path, 'full');
    const [w] = await sample(viewer, []);
    const [, , colors] = await sample(viewer, [[w - 1, 50], [Math.ceil(w - 100 * DPR) + 2, 50], [Math.floor(w - 100 * DPR) - 3, 50]]);
    check(`full ${path}: right-aligned content is whole`, colors.join(' ') === `#ff00ff #ff00ff ${BANDS[0]}`, `${w} wide, ${colors.join(' ')}`);
  }

  // Full page wider than one render: the far right is the page's own content.
  if (want('layouts')) {
    const { viewer } = await capture('/verywide', 'full');
    const [w, h, colors] = await sample(viewer, [[5, 5], [Math.round(8900 * DPR), 5], [Math.round(8900 * DPR), Math.round(590 * DPR)]]);
    check('full very wide: whole width', w === 9000 * DPR, `${w}x${h}`);
    check('full very wide: right edge is real content', colors[1] === '#ff00ff' && colors[2] === '#ff00ff', colors.join(' '));
  }

  // Scrolling capture follows an inner scroll pane.
  if (want('layouts')) {
    const { viewer, page } = await capture('/inner', 'scroll');
    const points = BANDS.slice(0, 8).map((_, i) => [20, (i * 400 + 200) * DPR]);
    const [w, h, colors] = await sample(viewer, points);
    check('scroll inner pane: height is the pane content', h === 3200 * DPR, `${w}x${h}`);
    check('scroll inner pane: every band at its offset', BANDS.slice(0, 8).every((c, i) => colors[i] === c), colors.join(' '));
    check('scroll inner pane: pane scroll restored', page.pane === 0, `scrollTop=${page.pane}`);
  }

  // Inner pane found even when the document overflows by its body margin.
  if (want('layouts')) for (const mode of ['full', 'scroll']) {
    const { viewer } = await capture('/inner-margin', mode);
    const [w, h] = await sample(viewer, []);
    check(`${mode} inner pane with body margin: pane content`, h === 3200 * DPR, `${w}x${h}`);
  }

  // Fixed header inside a shadow root appears once.
  if (want('layouts')) {
    const { viewer } = await capture('/shadow', 'scroll');
    const [w, h, colors] = await sample(viewer, [[20, 30 * DPR], ...[1, 2, 3, 4, 5, 6, 7].map((i) => [20, (i * 500 + 30) * DPR])]);
    check('shadow DOM: header at the top', colors[0] === HEADER, colors[0]);
    check('shadow DOM: header not repeated', colors.slice(1).every((c) => c !== HEADER), colors.slice(1).join(' '));
  }

  // Horizontal scroll position does not shift the capture.
  if (want('layouts')) {
    // A tab that has only just loaded can drop a scroll, so retry until it holds.
    const { viewer, page } = await capture('/wide', 'scroll', null, (p) => waitFor(() => evaluate(p, 'scrollTo(500, 0), scrollX === 500'), 'setup scroll'));
    const [w, h, colors] = await sample(viewer, [[20, 100 * DPR], [20, 2500 * DPR]]);
    check('wide: starts at the left edge', colors.every((c) => c === '#ff00ff'), colors.join(' '));
    const x = await evaluate(page.session, 'scrollX');
    check('wide: horizontal position restored', x === 500, `scrollX=${x}`);
  }

  // Switching tabs mid-capture never puts another tab into the image, and leaves
  // the page as it was. Stitching always stops with an error. A Full page may
  // also finish, as Chrome can keep drawing a tab it is capturing: then the
  // picture has to be right from top to bottom.
  if (want('layouts')) for (const mode of ['scroll', 'full']) {
    const { targetId, page, popupSession, seen } = await openPopup('/tall');
    await evaluate(popupSession, `chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => { chrome.runtime.sendMessage({ type: 'capture', mode: '${mode}', tabId: t.id }); })`);
    await sleep(mode === 'full' ? 800 : 1500);
    const other = await cdp.send('Target.createTarget', { url: origin + '/wide' });
    const finished = async () => (await targets()).find((t) => !seen.has(t.targetId) && t.url.includes('/src/viewer.html#') && !t.url.endsWith('#none'));
    const error = await waitFor(async () => {
      const title = await extensionError();
      return title !== 'PageCensor' ? title : (await finished()) && 'finished';
    }, 'capture error', 20_000).catch(() => 'no error reported');
    const viewer = await finished();
    if (viewer && mode === 'full') {
      const session = await attach(viewer.targetId);
      await waitFor(() => evaluate(session, 'document.querySelector("main img")?.naturalWidth > 0'), 'the picture');
      const height = await evaluate(session, 'document.querySelector("main img").naturalHeight');
      const [, , colors] = await sample(session, BANDS.slice(0, 10).map((_, i) => [20, Math.round((i + 0.5) * height / 10)]));
      check('tab switch, full: finished with the right tab throughout', colors.every((c, i) => c === BANDS[i]), colors.join(' '));
      await cdp.send('Target.closeTarget', { targetId: viewer.targetId });
    } else {
      check(`tab switch, ${mode}: capture aborted with an error`, !viewer && /switched|hidden/i.test(error), error);
    }
    await cdp.send('Target.activateTarget', { targetId });
    await sleep(500);
    const left = await evaluate(page, `({ marks: document.querySelectorAll('[data-pagesnap-hide],[data-pagesnap-unstick]').length, y: scrollY })`);
    check(`tab switch, ${mode}: page restored`, left.marks === 0 && left.y === 0, JSON.stringify(left));
    await cdp.send('Target.closeTarget', { targetId: other.targetId });
  }

  // Window capture, headed only: picks this test's window through the flag.
  if (HEADED && want('modes')) {
    const { popupSession, seen } = await openPopup('/wintarget');
    await evaluate(popupSession, `document.querySelector('[data-mode="window"]').click()`);
    const viewer = await waitFor(async () => (await targets()).find((t) => !seen.has(t.targetId) && t.url.includes('/src/viewer.html#') && !t.url.endsWith('#none')), 'window viewer')
      .catch(async (e) => {
        const picker = (await targets()).find((t) => t.url.endsWith('/src/window.html'));
        const status = picker ? await evaluate(await attach(picker.targetId), 'document.querySelector("[role=status]").textContent') : 'picker closed';
        throw new Error(`${e.message}; picker: ${status}`);
      });
    const session = await attach(viewer.targetId);
    await waitFor(() => evaluate(session, 'document.querySelector("main img")?.complete && document.querySelector("main img").naturalWidth > 0'), 'window image');
    const [w, h] = await sample(session, []);
    const [, , colors] = await sample(session, [[Math.round(w / 2), Math.round(h / 2)]]);
    // Window capture travels as a video frame, whose colour conversion is off
    // by a unit or so; every other mode is compared exactly.
    const near = (hex, want) => [1, 3, 5].every((i) => Math.abs(parseInt(hex.slice(i, i + 2), 16) - parseInt(want.slice(i, i + 2), 16)) <= 4);
    const [, , [edge]] = await sample(session, [[w - 8, Math.round(h / 2)]]);
    check('window: no page scrollbar in the picture', near(edge, '#00ff00'), edge);
    check('window: captured the target window', w > 200 && h > 200 && near(colors[0], '#00ff00'), `${w}x${h} centre ${colors[0]}`);
    const pickerLeft = (await targets()).some((t) => t.url.endsWith('/src/window.html'));
    check('window: picker window closed', !pickerLeft);
  }

  // Full page loads lazy images before rendering, and the popup shows real
  // progress while it does.
  if (want('layouts')) {
    const { viewer, progress, page } = await capture('/lazy', 'full');
    const lazyState = await evaluate(page.session, '(() => { const i = document.querySelector("img"); return `complete=${i.complete} natural=${i.naturalWidth}`; })()');
    const [w, h, colors] = await sample(viewer, [[200 * DPR, 5150 * DPR], [20, 100 * DPR]]);
    check('lazy: below-the-fold image loaded in the capture', colors[0] === LAZY, `${w}x${h} ${colors[0]} page img ${lazyState}`);
    const percents = progress.map((p) => Number(p.match(/(\d+)%/)?.[1])).filter(Number.isFinite);
    check('progress: popup showed rising percentages', percents.length >= 2 && percents.at(-1) > percents[0], progress.join(' | '));
  }

  if (want('layouts')) {
    const { took } = await capture('/lazy-hidden', 'full');
    check('lazy, never on screen: not waited for', took < 3000, `${Math.round(took)} ms`);
  }

  if (want('layouts')) for (const path of ['/lazy-observer', '/lazy-handler']) {
    const { viewer } = await capture(path, 'full');
    const [, , colors] = await sample(viewer, Array.from({ length: 12 }, (_, i) => [200 * DPR, (i * 1000 + 950) * DPR]));
    check(`${path}: every image a script loads on the way down is in the capture`, colors.every((c) => c === LAZY), `${colors.filter((c) => c === LAZY).length} of 12`);
  }

  // Stitching waits for an image that is still loading when it scrolls into view.
  if (want('layouts')) {
    const { viewer } = await capture('/lazy-pane', 'full');
    const [w, h, colors] = await sample(viewer, [[200 * DPR, 2150 * DPR]]);
    check('lazy in an inner pane: image loaded in the capture', colors[0] === LAZY, `${w}x${h} ${colors[0]}`);
  }

  // Viewer: 100% is one image pixel per device pixel, Fit never enlarges, and
  // both download formats keep the full resolution.
  if (want('edit')) {
    const { viewer } = await capture('/long', 'visible');
    const [nw, nh] = await sample(viewer, []);
    // The format menu's two-line items must each get their own room.
    await evaluate(viewer, 'document.querySelector("#formats").showPopover()');
    await shoot(viewer, 'viewer-menu');
    const menu = await evaluate(viewer, `(() => {
      const m = document.querySelector('#formats');
      const [a, b] = [...m.querySelectorAll('button')].map((x) => x.getBoundingClientRect());
      const fits = [...m.querySelectorAll('button')].every((x) => x.scrollHeight <= x.clientHeight);
      return { apart: a.bottom <= b.top + 0.05, fits, scrolls: m.scrollHeight > m.clientHeight };
    })()`);
    await evaluate(viewer, 'document.querySelector("#formats").hidePopover()');
    const press = (session, key) => cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key }, session);
    await evaluate(viewer, 'document.querySelector("#formats").showPopover()');
    await waitFor(() => evaluate(viewer, 'document.activeElement.dataset.format === "png"'), 'menu focus');
    await press(viewer, 'ArrowDown');
    const reached = await evaluate(viewer, 'document.activeElement.dataset.format');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 600, deviceScaleFactor: DPR, mobile: false }, viewer);
    await sleep(300);
    await shoot(viewer, 'viewer-menu-narrow');
    const narrow = await evaluate(viewer, '(({ left, right }) => ({ left, right, width: innerWidth }))(document.querySelector("#formats").getBoundingClientRect())');
    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, viewer);
    await evaluate(viewer, 'document.querySelector("#formats").hidePopover()');
    check('viewer menu: arrow keys move through it', reached === 'jpeg', reached);
    check('viewer menu: stays on screen in a narrow window', narrow.left >= 0 && narrow.right <= narrow.width, JSON.stringify(narrow));
    check('viewer menu: items neither overlap nor scroll', menu.apart && menu.fits && !menu.scrolls, JSON.stringify(menu));
    const css = (q) => evaluate(viewer, `(() => { const i = document.querySelector('main img'); return ${q}; })()`);
    // In a window as wide as the capture both sizes are the same picture, so the
    // choice is offered only where it changes something.
    const offered = () => css('document.querySelector(".zoom").checkVisibility()');
    const whole = !(await waitFor(async () => !(await offered()), 'one size in a wide window', 5000).catch(() => false));
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 600, height: 600, deviceScaleFactor: DPR, mobile: false }, viewer);
    const squeezed = await waitFor(offered, 'the two sizes in a narrow window', 5000).catch(() => false);
    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, viewer);
    check('viewer: Fit and 100% are offered only where they differ', !whole && squeezed, `whole ${whole}, squeezed ${squeezed}`);
    await evaluate(viewer, 'document.querySelector("[data-zoom=actual]").click()');
    const actual = await css('[i.getBoundingClientRect().width * devicePixelRatio, document.querySelector("[data-zoom=actual]").getAttribute("aria-pressed")]');
    check('viewer 100%: one image pixel per device pixel', Math.abs(actual[0] - nw) <= 1 && actual[1] === 'true', `${actual[0]} device px for ${nw} px`);
    await evaluate(viewer, 'document.querySelector("[data-zoom=fit]").click()');
    // A click to zoom keeps what was clicked under the pointer. The window is low
    // enough for the page to scroll that far.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 600, height: 400, deviceScaleFactor: DPR, mobile: false }, viewer);
    await waitFor(offered, 'the two sizes again', 5000);
    const drift = await css(`(() => {
      const at = () => { const r = i.getBoundingClientRect(); return [(300 - r.left) / r.width, (200 - r.top) / r.height]; };
      const was = at();
      i.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 300, clientY: 200 }));
      const now = at(), r = i.getBoundingClientRect();
      const drifted = Math.max(Math.abs(now[0] - was[0]) * r.width, Math.abs(now[1] - was[1]) * r.height);
      document.querySelector('[data-zoom=fit]').click();
      return drifted;
    })()`);
    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, viewer);
    check('viewer: a click to zoom keeps its place', drift < 2, `${drift} px off`);
    // The stage's own box, not clientWidth: at 1.5x it is 1478 device px, or
    // 985.33 css px, which clientWidth rounds to an integer, 985, just below the image
    // that exactly fills it. The stage has no side padding, so its box is
    // the width max-width: 100% resolves against.
    const fit = await css('[i.getBoundingClientRect().width, document.querySelector(".stage").getBoundingClientRect().width]');
    check('viewer Fit: within the window, never enlarged', fit[0] <= fit[1] && fit[0] * DPR <= nw + 1, `${fit[0]} of ${fit[1]} css px`);
    // A full page is as wide as the window it came from; at Fit it must stay
    // pixel for pixel, since even a 3% shrink resamples and blurs the text.
    {
      const { viewer: full } = await capture('/long', 'full');
      const [fw] = await sample(full, []);
      const shown = await evaluate(full, 'document.querySelector("main img").getBoundingClientRect().width * devicePixelRatio');
      check('viewer Fit: a window-wide capture shows pixel for pixel', Math.abs(shown - fw) <= 1, `${shown} device px for ${fw} px`);
    }

    const downloads = await mkdtemp(join(tmpdir(), 'pagesnap-downloads-'));
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await evaluate(viewer, 'document.querySelector(".download").click()');
    const pngName = await downloaded(downloads, /\.png$/);
    const pngFile = await readFile(join(downloads, pngName));
    check('file name: product, date, time, site and kind', /^pagecensor_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d_127\.0\.0\.1-\d+_visible-area\.png$/.test(pngName), pngName);
    const phys = pngFile.indexOf('pHYs');
    const dpi = phys > 0 ? pngFile.readUInt32BE(phys + 4) * 0.0254 : 0;
    check('download PNG: says its resolution', Math.abs(dpi - 72 * DPR) < 0.1 && pngFile.readUInt32BE(phys + 13) === crc32(pngFile.subarray(phys, phys + 13)), `${dpi.toFixed(1)} dpi`);
    check('download PNG: no display colour profile', !pngFile.includes('iCCP'));
    const pngDims = [pngFile.readUInt32BE(16), pngFile.readUInt32BE(20)];
    check('download PNG: full resolution', pngDims[0] === nw && pngDims[1] === nh, pngDims.join('x'));
    await evaluate(viewer, 'document.querySelector(".more").click(); document.querySelector(\'[data-format="jpeg"]\').click()');
    const jpg = await readFile(join(downloads, await downloaded(downloads, /\.jpg$/)));
    check('download JPG: says its resolution', jpg[13] === 1 && jpg.readUInt16BE(14) === 72 * DPR, `${jpg.readUInt16BE(14)} dpi`);
    // Width and height sit in the first SOF marker of a JPEG.
    let jpgDims = null;
    for (let i = 2; i < jpg.length - 9 && !jpgDims;) {
      const marker = jpg[i + 1];
      if (marker >= 0xc0 && marker <= 0xc3) jpgDims = [jpg.readUInt16BE(i + 7), jpg.readUInt16BE(i + 5)];
      i += 2 + jpg.readUInt16BE(i + 2);
    }
    check('download JPG: full resolution', jpgDims?.[0] === nw && jpgDims?.[1] === nh, String(jpgDims));
    await rm(downloads, { recursive: true, force: true });
  }

  // Marking up: what is drawn over the image is in every copy that leaves.
  if (want('edit')) {
    const { viewer } = await capture('/long', 'visible');
    const $ = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
    const click = (selector) => evaluate(viewer, `${$(selector)}.click()`);
    const drag = async (x0, y0, x1, y1) => {
      const at = await evaluate(viewer, '(({ left, top }) => ({ left, top }))(document.querySelector("main img").getBoundingClientRect())');
      const mouse = (type, x, y, buttons) => cdp.send('Input.dispatchMouseEvent', { type, x: at.left + x, y: at.top + y, button: 'left', buttons, clickCount: 1 }, viewer);
      await mouse('mousePressed', x0, y0, 1);
      await mouse('mouseMoved', (x0 + x1) / 2, (y0 + y1) / 2, 1);
      await mouse('mouseMoved', x1, y1, 1);
      await mouse('mouseReleased', x1, y1, 0);
    };
    const press = (key, modifiers = 0) => cdp.send('Input.dispatchKeyEvent', { type: key === 'Enter' ? 'keyDown' : 'rawKeyDown', key, code: key, windowsVirtualKeyCode: { Enter: 13, Escape: 27, ArrowRight: 39, Delete: 46, z: 90 }[key], modifiers, ...(key === 'Enter' ? { text: '\r' } : {}) }, viewer);
    const slide = (value) => evaluate(viewer, `(() => { const el = ${$('.opacity input')}; el.value = ${value}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const marks = () => evaluate(viewer, 'document.querySelectorAll(".marks canvas").length');
    const open = async () => {
      await click('.markup');
      await waitFor(() => evaluate(viewer, `!${$('.tools')}.hidden`), 'the tools');
    };
    const leave = async () => {
      await click('.done');
      await waitFor(() => evaluate(viewer, `${$('.tools')}.hidden && !${$('.marks canvas, .marks .cropped-off')}`), 'the marked picture');
    };
    const out = await mkdtemp(join(tmpdir(), 'pagesnap-marked-'));
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: out });
    const READ = `const read = (bitmap, points) => {
      const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      return points.map(([x, y]) => [...ctx.getImageData(x * ${DPR}, y * ${DPR}, 1, 1).data.slice(0, 3)].map((v) => v.toString(16).padStart(2, '0')).join(''));
    };`;
    // Decodes a saved file in the viewer, which may read only data: URLs.
    const saved = async (format, points, then = '') => {
      await evaluate(viewer, `${$(`[data-format="${format}"]`)}.click(); ${then}`);
      const name = await downloaded(out, /\.(png|jpg)$/);
      const bytes = (await readFile(join(out, name))).toString('base64');
      await rm(join(out, name));
      return evaluate(viewer, `(async () => { ${READ} return read(await createImageBitmap(new Blob([Uint8Array.from(atob('${bytes}'), (c) => c.charCodeAt(0))])), ${JSON.stringify(points)}); })()`);
    };
    const onShow = (points) => evaluate(viewer, `(async () => { ${READ} return read(await createImageBitmap(${$('main img')}), ${JSON.stringify(points)}); })()`);
    const near = (a, b, by = 4) => [0, 2, 4].every((i) => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) <= by);
    // The four shades a redaction may be made of, on a page this colour.
    const coverOn = (page, opacity = 1) => [0.16, 0.2, 0.24, 0.28].map((by) => {
      const base = [1, 3, 5].map((i) => parseInt(page.slice(i, i + 2), 16));
      const to = base[0] * 0.299 + base[1] * 0.587 + base[2] * 0.114 > 128 ? 0 : 255;
      return base.map((v) => Math.round(v + (to - v) * by * (0.4 + 0.6 * opacity)).toString(16).padStart(2, '0')).join('');
    });
    const covered = (...colors) => colors.every((c) => coverOn(BANDS[0]).includes(c));

    // Across the edge between two bands, so anything let through would show.
    // Each in the middle of a cell, where a JPG is close to exact.
    const inside = [[104, 14], [152, 54], [152, 62], [112, 102], [192, 134]];
    const outside = [[95, 30], [205, 30], [95, 100], [205, 100]];
    const all = [...inside, ...outside];
    const before = await saved('png', all);

    await open();
    // The middle of every cell, first over something else: the same shades in
    // the same places say nothing about what is under them.
    const cells = Array.from({ length: 12 * 16 }, (_, i) => [104 + (i % 12) * 8, 14 + Math.floor(i / 12) * 8]);
    await drag(500, 200, 600, 330);
    const elsewhere = await saved('png', cells.map(([x, y]) => [x + 400, y + 190]));
    await click('.undo');
    await drag(100, 10, 200, 140);
    const solid = await saved('png', all);
    const around = BANDS.find((c) => coverOn(c).includes(solid[0])) ?? BANDS[0];
    // All over it, edges too, not only at a few points.
    const everywhere = Array.from({ length: 40 * 52 }, (_, i) => [100 + (i % 40) * 2.5, 10 + Math.floor(i / 40) * 2.5]);
    const stray = (await saved('png', everywhere)).filter((c) => !coverOn(around).includes(c));
    check('redact: only the shades of its own pattern, nothing of what it covers', !stray.length, `${stray.length} of ${everywhere.length}: ${stray.slice(0, 5).join(' ')}`);
    const here = await saved('png', cells);
    const alike = elsewhere.filter((c, i) => covered(c) && coverOn(BANDS[0]).indexOf(c) === coverOn(around).indexOf(here[i])).length;
    check('redact: the pattern does not depend on what it covers', alike === cells.length, `${alike} of ${cells.length} the same`);
    check('redact: untouched outside it', solid.slice(inside.length).join() === before.slice(inside.length).join());
    const jpg = await saved('jpeg', inside);
    check('redact: JPG too', jpg.every((c, i) => near(c, solid[i], 12)), jpg.join(' '));
    for (const level of [50, 10]) {
      await slide(level);
      const faint = await saved('png', all);
      check(`redact: at ${level}% opacity the content is still gone`, faint.slice(0, inside.length).every((c) => coverOn(around, level / 100).includes(c)), faint.slice(0, inside.length).join(' '));
    }
    await slide(100);
    const raced = await saved('png', inside, `${$('.undo')}.click()`);
    check('redact: Undo during a save does not uncover it', raced.join() === solid.slice(0, inside.length).join(), raced.join(' '));
    await click('.redo');
    await shoot(viewer, 'viewer-markup');
    await leave();
    const shown = await onShow(all);
    check('redact: the picture on show is the redacted one, for Save image and Print', shown.join() === solid.join(), shown.join(' '));

    await open();
    check('mark up: reopening keeps the marks', await marks() === 1);
    while (await evaluate(viewer, `!${$('.undo')}.disabled`)) await click('.undo');
    const undone = await saved('png', all);
    check('mark up: Undo takes everything out', await marks() === 0 && undone.join() === before.join());
    const drawn = {};
    for (const [tool, point] of [['highlight', [350, 100]], ['arrow', [350, 100]], ['box', [300, 100]], ['draw', [350, 100]]]) {
      await click(`[data-tool="${tool}"]`);
      await drag(300, 100 - (tool === 'box' || tool === 'highlight' ? 20 : 0), 400, 100 + (tool === 'box' || tool === 'highlight' ? 20 : 0));
      [drawn[tool]] = await saved('png', [point]);
      await click('.undo');
    }
    const blue = BANDS[0].slice(1);
    check('mark up: arrow, box and drawing are in the file, in the chosen colour', drawn.arrow === drawn.box && near(drawn.box, drawn.draw) && drawn.arrow !== blue, JSON.stringify(drawn));
    check('mark up: a highlight lets the page through', drawn.highlight !== blue && drawn.highlight !== drawn.arrow, drawn.highlight);
    // The page's header is dark, where darkening alone would show nothing.
    const [dark] = await saved('png', [[350, 30]]);
    await click('[data-tool="highlight"]');
    await drag(300, 20, 400, 40);
    const [lit] = await saved('png', [[350, 30]]);
    const light = (c) => [0, 2, 4].reduce((sum, i) => sum + parseInt(c.slice(i, i + 2), 16), 0);
    check('mark up: a highlight shows on a dark page too', light(lit) > light(dark) + 60, `${dark} to ${lit}`);
    await click('.undo');

    await click('[data-tool="text"]');
    await drag(300, 100, 300, 100);
    await cdp.send('Input.insertText', { text: 'Look here' }, viewer);
    // A copy taken while still typing holds the words on the screen.
    const grid = Array.from({ length: 400 }, (_, i) => [300 + (i % 40) * 2, 100 + Math.floor(i / 40) * 2]);
    const typed = await saved('png', grid);
    const saves = await evaluate(viewer, `(() => { const e = new KeyboardEvent('keydown', { key: 's', metaKey: true, repeat: true, bubbles: true, cancelable: true }); (${$('.typing')} ?? document.body).dispatchEvent(e); return e.defaultPrevented; })()`);
    check('mark up: Cmd+S never opens the browser\'s own Save', saves);
    check('mark up: text is in the file, even unfinished', await marks() === 1 && typed.some((c) => c !== blue), `${typed.filter((c) => c !== blue).length} of 400 points`);

    await click('[data-tool="arrow"]');
    await evaluate(viewer, `${$('.marks')}.focus()`);
    await press('Enter');
    const left = () => evaluate(viewer, 'document.querySelector(".marks .selected").getBoundingClientRect().left');
    const was = await left();
    await press('ArrowRight');
    const moved = await left() - was;
    const clear = await evaluate(viewer, `${$('.marks .selected')}.getBoundingClientRect().top - ${$('header')}.getBoundingClientRect().bottom`);
    check('mark up: a mark moved by keyboard is not under the bar', clear >= 0, `${clear} px below it`);
    await press('Delete');
    check('mark up: places, moves and deletes from the keyboard', Math.abs(moved - 10) < 1 && await marks() === 1, `moved ${moved}`);
    await evaluate(viewer, 'scrollTo(0, 0)');
    await click('[data-tool="select"]');
    await drag(305, 110, 405, 160);
    const at = await evaluate(viewer, `${$('.marks .selected')}.getBoundingClientRect().left - ${$('main img')}.getBoundingClientRect().left`);
    check('mark up: Select drags a mark', at > 390 && at < 405, `${at}`);
    await press('z', 4);
    // The first lets go of the mark, the second leaves.
    await press('Escape');
    await press('Escape');
    await waitFor(() => evaluate(viewer, `${$('.tools')}.hidden`), 'Esc to leave');

    // Interrupted halfway: nothing throws, and what is on screen is what is saved.
    await open();
    while (await evaluate(viewer, `!${$('.undo')}.disabled`)) await click('.undo');
    await click('[data-tool="box"]');
    const half = async (then) => {
      const at = await evaluate(viewer, '(({ left, top }) => ({ left, top }))(document.querySelector("main img").getBoundingClientRect())');
      const mouse = (type, x, y, buttons) => cdp.send('Input.dispatchMouseEvent', { type, x: at.left + x, y: at.top + y, button: 'left', buttons, clickCount: 1 }, viewer);
      await mouse('mousePressed', 100, 100, 1);
      await mouse('mouseMoved', 200, 160, 1);
      await then();
      await mouse('mouseMoved', 220, 180, 1);
      await mouse('mouseReleased', 220, 180, 0);
    };
    await half(() => click('.remove'));
    check('mark up: deleting in the middle of a drag removes the mark', await marks() === 0);
    await drag(100, 100, 200, 160);
    await click('.undo');
    await drag(300, 200, 300, 200);
    check('mark up: a click that draws nothing keeps Redo', await evaluate(viewer, `!${$('.redo')}.disabled`));
    await click('.redo');
    check('mark up: Redo brings the mark back', await marks() === 1);
    await evaluate(viewer, `${$('#formats')}.showPopover()`);
    await press('Escape');
    await sleep(300);
    check('mark up: Esc in the format menu leaves the marks alone', await evaluate(viewer, `!${$('.tools')}.hidden && !!${$('.marks canvas')}`));
    await evaluate(viewer, `${$('#formats')}.hidePopover()`);
    await click('[data-tool="redact"]');
    await drag(800, 300, 960, 340);
    await click('[data-tool="select"]');
    const top = () => evaluate(viewer, `${$('main img')}.getBoundingClientRect().top`);
    const still = await top();
    await drag(880, 320, 980, 320);
    check('mark up: picking a mark does not move the picture', await top() === still, `${still} to ${await top()}`);
    const edge = await saved('png', [[970, 320], [980, 305]]);
    check('redact: half off the edge keeps the shade of the page', covered(edge[0]) || coverOn(around).includes(edge[0]), edge.join(' '));
    const { data: pdf } = await cdp.send('Page.printToPDF', { printBackground: true }, viewer);
    if (process.env.PDF) await writeFile(process.env.PDF, Buffer.from(pdf, 'base64'));
    check('redact: printing before Done gives out no picture', !Buffer.from(pdf, 'base64').includes('/Subtype /Image'), `${pdf.length} bytes`);
    while (await evaluate(viewer, `!${$('.undo')}.disabled`)) await click('.undo');
    await leave();

    // Sizing with the mouse: the corner pulled moves, the opposite one stays.
    await open();
    await click('[data-tool="redact"]');
    await drag(100, 100, 200, 160);
    await drag(214, 174, 260, 200);
    check('mark up: drawing from beside where a mark ends starts a new one', await marks() === 2);
    await click('.undo');
    const pull = async (handle, dx, dy) => {
      const [x, y] = await evaluate(viewer, `(() => { const a = ${$('main img')}.getBoundingClientRect(); const b = document.querySelector('.marks [data-handle="${handle}"]').getBoundingClientRect(); return [b.x + b.width / 2 - a.x, b.y + b.height / 2 - a.y]; })()`);
      await drag(x, y, x + dx, y + dy);
    };
    await click('[data-tool="select"]');
    await drag(150, 130, 150, 130);
    // A second cover begun just below a picked one leaves the first in place.
    await click('[data-tool="redact"]');
    await drag(100, 300, 200, 320);
    await drag(110, 324, 190, 340);
    const lines = await saved('png', [[150, 304], [150, 336]]);
    check('redact: starting the next line does not move the last cover', await marks() === 3 && covered(...lines), `${await marks()} marks ${lines.join(' ')}`);
    await press('.');
    const first = await evaluate(viewer, `[${$('.note')}.textContent, ${$('.marks .selected')}.hidden].join('|')`);
    await press(',');
    const last = await evaluate(viewer, `${$('.note')}.textContent`);
    check('mark up: marks are picked in turn from the keyboard', first.startsWith('Redact, 1 of 3.') && first.endsWith('false') && last.startsWith('Redact, 3 of 3.'), `${first} / ${last}`);
    await click('.undo');
    await click('.undo');
    await click('[data-tool="select"]');
    await drag(150, 130, 150, 130);
    await pull('se', 100, 60);
    const grown = await saved('png', [[104, 104], [296, 216], [304, 150], [150, 224]]);
    check('mark up: a corner sizes a redaction', covered(grown[0], grown[1]) && grown[2] === blue && grown[3] === blue, grown.join(' '));
    await pull('nw', 100, 60);
    const trimmed = await saved('png', [[196, 156], [204, 164], [296, 216]]);
    check('mark up: the opposite corner stays put', trimmed[0] === blue && covered(trimmed[1], trimmed[2]), trimmed.join(' '));
    await click('.undo');
    await click('.undo');
    const back = await saved('png', [[196, 156], [204, 164]]);
    check('mark up: each sizing is one step to undo', covered(back[0]) && back[1] === blue, back.join(' '));
    await drag(150, 130, 150, 130);
    await pull('se', -100, -60);
    const kept = await saved('png', [[110, 110]]);
    check('mark up: a redaction sized down to nothing comes back', await marks() === 1 && covered(kept[0]), kept.join());
    await click('.undo');
    await click('[data-tool="redact"]');
    await drag(100, 100, 118, 118);
    await click('[data-tool="select"]');
    await drag(109, 109, 109, 109);
    await drag(109, 109, 159, 109);
    const carried = await evaluate(viewer, `(() => { const r = ${$('.marks canvas')}.getBoundingClientRect(); return [Math.round(r.left - ${$('main img')}.getBoundingClientRect().left), Math.round(r.width)]; })()`);
    check('mark up: a small mark still moves when selected', Math.abs(carried[0] - 150) <= 1 && Math.abs(carried[1] - 18) <= 1, carried.join());
    for (let i = 0; i < 4; i++) await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37, modifiers: 8 }, viewer);
    const shrunkBy = await evaluate(viewer, `(() => { const r = ${$('.marks canvas')}.getBoundingClientRect(); return [Math.round(r.left - ${$('main img')}.getBoundingClientRect().left), Math.round(r.width)]; })()`);
    check('mark up: shrinking by keyboard stops instead of turning over', Math.abs(shrunkBy[0] - 150) <= 1 && Math.abs(shrunkBy[1] - 8) <= 1, shrunkBy.join());
    while (await evaluate(viewer, `!${$('.undo')}.disabled`)) await click('.undo');
    await click('[data-tool="arrow"]');
    await drag(300, 100, 400, 100);
    await click('[data-tool="select"]');
    await drag(350, 100, 350, 100);
    await pull('to', 0, 80);
    const turned = await saved('png', [[350, 140], [350, 100]]);
    check('mark up: an arrow is turned by its end', turned[0] !== blue && turned[1] === blue, turned.join(' '));
    await click('.undo');
    await click('.undo');
    const size = () => evaluate(viewer, `(() => { const r = ${$('.marks canvas')}.getBoundingClientRect(); return [r.width, r.height]; })()`);
    await click('[data-tool="text"]');
    await drag(300, 100, 300, 100);
    await cdp.send('Input.insertText', { text: 'Look' }, viewer);
    await press('Enter');
    const small = await size();
    await click('[data-tool="select"]');
    await drag(310, 110, 310, 110);
    const frame = await evaluate(viewer, `(({ width, height }) => [width, height])(${$('.marks .selected')}.getBoundingClientRect())`);
    await pull('se', ...frame);
    const large = await size();
    check('mark up: text grows in proportion', Math.abs(large[0] / small[0] - 2) < 0.1 && Math.abs(large[1] / small[1] - 2) < 0.1, `${small} to ${large}`);
    while (await evaluate(viewer, `!${$('.undo')}.disabled`)) await click('.undo');
    await click('[data-tool="draw"]');
    await drag(500, 100, 600, 140);
    await click('[data-tool="select"]');
    await drag(550, 120, 550, 120);
    await pull('se', 100, 40);
    const wide = await evaluate(viewer, `${$('.marks .selected')}.getBoundingClientRect().width`);
    check('mark up: a drawing is sized as a whole', wide > 195 && wide < 225, `${wide}`);
    while (await evaluate(viewer, `!${$('.undo')}.disabled`)) await click('.undo');

    // With the tool still on: what was just drawn is moved, sized, turned and
    // deleted without going to Select or Undo.
    const shape = () => evaluate(viewer, `(() => { const a = ${$('main img')}.getBoundingClientRect(); const r = ${$('.marks .selected')}.getBoundingClientRect(); return [r.left - a.left, r.top - a.top, r.width, r.height].map(Math.round); })()`);
    const picked = () => evaluate(viewer, `!${$('.marks .selected')}.hidden`);
    const isNear = (a, b, by = 2) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= by);
    const clean = async () => { while (await evaluate(viewer, `!${$('.undo')}.disabled`)) await click('.undo'); };
    for (const [tool, grip] of [['redact', [350, 130]], ['highlight', [350, 130]], ['box', [350, 100]]]) {
      await click(`[data-tool="${tool}"]`);
      await drag(300, 100, 400, 160);
      await drag(...grip, grip[0] + 50, grip[1] + 40);
      const went = await shape();
      await pull('se', 40, 30);
      const sized = await shape();
      check(`mark up: ${tool} is moved and sized as soon as it is drawn`, await marks() === 1 && isNear(went, [350, 140, 100, 60]) && isNear(sized, [350, 140, 140, 90]), `${went} then ${sized}`);
      await drag(700, 300, 700, 300);
      const dropped = await picked();
      await drag(grip[0] + 50, grip[1] + 40, grip[0] + 50, grip[1] + 40);
      check(`mark up: a click picks a ${tool} again with its own tool on`, !dropped && await picked());
      await press('Delete');
      check(`mark up: Delete takes a picked ${tool} out`, await marks() === 0);
      await clean();
    }
    await click('[data-tool="box"]');
    await drag(300, 100, 500, 240);
    await drag(350, 150, 420, 200);
    check('mark up: a box can be drawn inside another', await marks() === 2);
    await clean();
    await click('[data-tool="arrow"]');
    await drag(300, 100, 400, 100);
    await pull('to', 0, 60);
    await drag(350, 130, 350, 180);
    check('mark up: an arrow is pointed elsewhere and moved as soon as it is drawn', await marks() === 1 && isNear(await shape(), [300, 150, 100, 60], 4), `${await shape()}`);
    await clean();

    await click('[data-tool="draw"]');
    await drag(300, 100, 400, 140);
    await drag(350, 120, 380, 180);
    check('mark up: a stroke can start on the last one', await marks() === 2);
    await click('.remove');
    check('mark up: the bin takes out the stroke just drawn', await marks() === 1);
    await drag(350, 120, 350, 120);
    const byClick = await picked();
    await drag(350, 120, 400, 150);
    check('mark up: a clicked stroke is picked and moves', byClick && await marks() === 1 && isNear(await shape(), [350, 130, 100, 40], 3), `${await shape()}`);
    await clean();

    // Turning: a quarter turn from above to the right, in the file too.
    const bow = async (dx, dy) => pull('turn', dx, dy);
    await click('[data-tool="highlight"]');
    await drag(300, 100, 400, 140);
    const dot = await evaluate(viewer, `(() => { const a = ${$('main img')}.getBoundingClientRect(); const b = ${$('[data-handle="turn"]')}.getBoundingClientRect(); return [b.x + b.width / 2 - a.x, b.y + b.height / 2 - a.y]; })()`);
    const arm = 120 - dot[1];
    await bow(arm, arm);
    check('mark up: the dot turns a mark', isNear(await shape(), [330, 70, 40, 100]), `${await shape()}`);
    const quarter = await saved('png', [[350, 75], [350, 165], [305, 120], [395, 120]]);
    check('mark up: the file has it turned', quarter[0] !== before[0] && near(quarter[2], (await saved('png', [[450, 120]]))[0]) && quarter[0] !== quarter[2] && near(quarter[2], quarter[3]), quarter.join(' '));
    await pull('se', 0, 50);
    const longer = await shape();
    check('mark up: a turned mark is sized along its own sides', isNear([longer[1], longer[3]], [70, 150], 3) && isNear([longer[0], longer[2]], [330, 40], 3), `${longer}`);
    await click('.undo');
    check('mark up: Undo keeps the mark picked', await picked() && isNear(await shape(), [330, 70, 40, 100]));
    await clean();
    await click('[data-tool="redact"]');
    await drag(300, 100, 400, 160);
    check('redact: stays level', await evaluate(viewer, `${$('[data-handle="turn"]')}.hidden`));
    await clean();

    const word = () => evaluate(viewer, `${$('.marks .typing')}?.value`);
    const twice = async (x, y) => {
      const at = await evaluate(viewer, '(({ left, top }) => ({ left, top }))(document.querySelector("main img").getBoundingClientRect())');
      for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: at.left + x, y: at.top + y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount }, viewer);
    };
    await click('[data-tool="text"]');
    await drag(300, 100, 300, 100);
    await cdp.send('Input.insertText', { text: 'Look' }, viewer);
    await press('Enter');
    const short = await shape();
    await drag(310, 110, 360, 140);
    check('mark up: text is moved as soon as it is typed', await marks() === 1 && isNear(await shape(), [350, 130, short[2], short[3]]), `${await shape()}`);
    await twice(360, 140);
    const reopened = await word();
    await cdp.send('Input.insertText', { text: 'Look over here' }, viewer);
    await press('Enter');
    check('mark up: a double-click changes text in place', reopened === 'Look' && await marks() === 1 && (await shape())[2] > short[2] * 1.5, `${reopened}, ${await shape()}`);
    await twice(360, 140);
    await evaluate(viewer, `${$('.marks .typing')}.value = ''`);
    await press('Enter');
    check('mark up: text emptied is gone', await marks() === 0);
    await clean();

    // One key a tool, but not while typing.
    const chosen = () => evaluate(viewer, `${$('.kinds [aria-pressed="true"]')}.dataset.tool`);
    await evaluate(viewer, `${$('.marks')}.focus()`);
    const byLetter = [];
    for (const key of ['v', 'c', 'r', 'h', 'a', 'b', 'd', 'n', 't']) {
      await press(key);
      byLetter.push(await chosen());
    }
    check('keys: each letter picks its tool', byLetter.join(' ') === 'select crop redact highlight arrow box draw step text', byLetter.join(' '));
    await drag(300, 100, 300, 100);
    await press('b');
    check('keys: a letter typed into a text does not', await chosen() === 'text');
    await press('Escape');
    await clean();

    // Numbered steps count up, close the gap one leaves, and are in the file.
    await press('n');
    for (const x of [300, 400, 500]) await drag(x, 200, x, 200);
    const three = await marks();
    const red9 = (await saved('png', [[391, 200]]))[0];
    await drag(300, 200, 300, 200);
    const again1 = await marks();
    await press('Delete');
    await sleep(300);
    const texts = await evaluate(viewer, `import('/src/store.js').then(({ getShot }) => getShot(location.hash.slice(1))).then((s) => s.marks.map((m) => m.text).join(' '))`);
    check('steps: a click places one, a click on one picks it', three === 3 && again1 === 3, `${three}, ${again1}`);
    check('steps: in the file, in the chosen colour', red9 !== blue, red9);
    check('steps: taking one out renumbers the rest', texts === '1 2', texts);
    await click('.undo');
    check('steps: Undo brings it back', await marks() === 3);
    await clean();

    // A heavier line covers more, for the mark that is picked and the next one.
    await press('b');
    await drag(300, 100, 500, 240);
    const beside = [[296, 170], [304, 170]];
    const thin = await saved('png', beside);
    await click('[data-size="2.5"]');
    const thick = await saved('png', beside);
    check('size: Large makes a line heavier', thin.every((c) => c === blue) && thick.every((c) => c !== blue), `${thin} then ${thick}`);
    await clean();
    await drag(300, 100, 500, 240);
    check('size: and the next mark has it too', (await saved('png', beside)).join() === thick.join());
    await clean();
    await click('[data-size="1"]');

    // Done puts the tools away at once, and holds the capture back until the
    // picture with the marks in it is there.
    await press('r');
    await drag(300, 100, 400, 160);
    await evaluate(viewer, `(() => { const p = OffscreenCanvas.prototype; const real = p.convertToBlob; p.convertToBlob = async function (o) { p.convertToBlob = real; await new Promise((r) => setTimeout(r, 1000)); return real.call(this, o); }; })()`);
    await click('.done');
    const during = await evaluate(viewer, `[${$('.tools')}.hidden, !!${$('.shot.unsettled')}, !!${$('.marks canvas')}].join()`);
    await waitFor(() => evaluate(viewer, `!${$('.marks canvas')}`), 'the marked picture');
    const after = await onShow([[304, 104]]);
    check('Done: the tools go at once, the capture stays held back until redacted', during === 'true,true,true' && covered(...after), `${during} ${after}`);
    await press('e');
    await waitFor(() => evaluate(viewer, `!${$('.tools')}.hidden`), 'the tools, by key');
    await clean();

    // The picture stays put whatever is picked, at every width of the window.
    for (const width of [1280, 1000, 760, 480, 320]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: DPR, mobile: false }, viewer);
      await sleep(200);
      const tops = [];
      for (const tool of ['select', 'crop', 'redact', 'highlight', 'arrow', 'box', 'draw', 'step', 'text']) {
        await click(`[data-tool="${tool}"]`);
        tops.push(await top());
        if (tool === 'select' || tool === 'text') continue;
        await drag(60, 60, 140, 120);
        tops.push(await top());
        await click('.undo');
      }
      if (width >= 1000) {
        const rows = await evaluate(viewer, `new Set([...document.querySelectorAll('.dock button')].map((b) => Math.round(b.getBoundingClientRect().top))).size`);
        check(`mark up: the tools take one row, ${width} wide`, rows === 1, `${rows} rows`);
      }
      check(`mark up: the picture stays put, ${width} wide`, new Set(tops).size === 1, [...new Set(tops)].join());
    }
    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, viewer);
    await sleep(200);

    // Done is not final: a click on a mark opens it again, picked.
    await click('[data-tool="box"]');
    await drag(300, 100, 500, 240);
    await leave();
    await drag(400, 100, 400, 100);
    await waitFor(() => evaluate(viewer, `!${$('.tools')}.hidden`), 'the tools again');
    check('mark up: after Done, a click on a mark picks it', await picked() && isNear(await shape(), [300, 100, 200, 140]));
    await press('Delete');
    check('mark up: and Delete takes it out', await marks() === 0);
    await leave();
    check('mark up: the finished picture has it gone', (await onShow(all)).join() === before.join());
    await open();

    // Crop: what is outside is in no copy, and what is inside stays in place.
    const file = async (format) => {
      await evaluate(viewer, `${$(`[data-format="${format}"]`)}.click()`);
      const name = await downloaded(out, /\.(png|jpg|pdf)$/);
      const bytes = await readFile(join(out, name));
      await rm(join(out, name));
      return { name, bytes };
    };
    const dims = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)].join('x');
    await click('[data-tool="redact"]');
    await drag(250, 80, 350, 120);
    await click('[data-tool="crop"]');
    await drag(200, 20, 400, 220);
    const want = `${200 * DPR}x${200 * DPR}`;
    check('crop: the file is the size kept', dims((await file('png')).bytes) === want, want);
    const cut = await saved('png', [[2, 2], [2, 38], [2, 42], [60, 70], [45, 70], [60, 102]]);
    check('crop: what is kept is exact, marks included', covered(cut[3]) && cut.toSpliced(3, 1).join() === ['ff0000', 'ff0000', blue, blue, blue].join(), cut.join(' '));
    await evaluate(viewer, `${$('.marks')}.focus()`);
    await press('Enter');
    check('crop: Enter after cropping keeps that crop', dims((await file('png')).bytes) === want);
    await pull('se', 50, 30);
    check('crop: a corner sizes it', dims((await file('png')).bytes) === `${250 * DPR}x${230 * DPR}`);
    await drag(300, 150, 900, 150);
    check('crop: stops at the edge of the picture', dims((await file('png')).bytes) === `${250 * DPR}x${230 * DPR}` && (await saved('png', [[249, 100]]))[0] === blue);
    await click('.undo');
    await drag(600, 100, 700, 200);
    check('crop: a new one replaces the last', dims((await file('png')).bytes) === `${100 * DPR}x${100 * DPR}`);
    await click('.undo');
    await shoot(viewer, 'viewer-crop');
    await leave();
    const result = await evaluate(viewer, `(() => { const i = ${$('main img')}; return [i.naturalWidth, i.naturalHeight, Math.round(i.getBoundingClientRect().width * ${DPR}), ${$('.meta p')}.textContent].join(' '); })()`);
    check('crop: the viewer shows the cropped picture at its own size', result.startsWith(`${250 * DPR} ${230 * DPR} ${250 * DPR} `) && result.includes(`${250 * DPR} × ${230 * DPR}`), result);
    await shoot(viewer, 'viewer-cropped');

    // PDF: one page as large as the picture on screen, every pixel as it was.
    const { name: pdfName, bytes: doc } = await file('pdf');
    const text = doc.toString('latin1');
    const page = text.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/).slice(1).map(Number);
    check('pdf: one page, 96 pixels to the inch', pdfName.endsWith('.pdf') && Math.abs(page[0] - 187.5) < 0.01 && Math.abs(page[1] - 172.5) < 0.01, `${pdfName} ${page.join('x')} pt`);
    const start = Number(text.match(/startxref\n(\d+)/)[1]);
    const offsets = [...text.slice(start).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
    check('pdf: the table of contents is right', text.startsWith('xref', start) && offsets.length === 5 && text.charCodeAt(10) > 127 && offsets.every((o, i) => text.startsWith(`${i + 1} 0 obj`, o)));
    check('pdf: names no program, author or date', !/Producer|Creator|Author|Title|CreationDate|ModDate/.test(text));
    const head = text.indexOf('/Subtype /Image');
    const from = text.indexOf('stream\n', head) + 7;
    const packed = doc.subarray(from, from + Number(text.slice(head).match(/\/Length (\d+)/)[1]));
    // A PNG around the same packed pixels, so the browser can read them.
    const part = (type, data) => {
      const body = Buffer.concat([Buffer.from(type), data]);
      const frame = Buffer.alloc(8);
      frame.writeUInt32BE(data.length, 0);
      frame.writeUInt32BE(crc32(body), 4);
      return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(250 * DPR, 0);
    ihdr.writeUInt32BE(230 * DPR, 4);
    ihdr.set([8, 2], 8);
    const rebuilt = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), part('IHDR', ihdr), part('IDAT', packed), part('IEND', Buffer.alloc(0))]);
    const same = await evaluate(viewer, `(async () => {
      const data = async (source) => { const b = await createImageBitmap(source); const c = new OffscreenCanvas(b.width, b.height).getContext('2d'); c.drawImage(b, 0, 0); return c.getImageData(0, 0, b.width, b.height).data; };
      const [a, b] = [await data(new Blob([Uint8Array.from(atob('${rebuilt.toString('base64')}'), (c) => c.charCodeAt(0))])), await data(${$('main img')})];
      return a.length === b.length && a.every((v, i) => v === b[i]);
    })()`);
    check('pdf: holds exactly the picture on show', same && inflateSync(packed).length === 230 * DPR * (250 * DPR * 3 + 1));
    await open();
    check('crop: reopening shows the whole picture again', await evaluate(viewer, `${$('main img')}.naturalWidth`) > 250 * DPR);
    while (await evaluate(viewer, `!${$('.undo')}.disabled`)) await click('.undo');
    check('crop: Undo brings the whole picture back', (await saved('png', all)).join() === before.join());
    await evaluate(viewer, `${$('.marks')}.focus()`);
    await click('[data-tool="crop"]');
    await press('Enter');
    await click('[data-tool="box"]');
    await drag(2, 2, 60, 40);
    check('crop: a mark drawn outside it is dimmed too', await evaluate(viewer, `${$('.sheet-of-marks')}.lastElementChild.className`) === 'cropped-off');
    await click('[data-tool="crop"]');
    await evaluate(viewer, `${$('[data-tool="crop"]')}.focus()`);
    await press('Delete');
    check('crop: placed and removed from the keyboard', await evaluate(viewer, `!${$('.marks .cropped-off')}`));
    while (await evaluate(viewer, `!${$('.undo')}.disabled`)) await click('.undo');
    await leave();

    // Copy and the keys: the clipboard is stood in for, never the real one.
    await open();
    await click('[data-tool="redact"]');
    await drag(100, 100, 200, 160);
    await evaluate(viewer, `(() => { navigator.clipboard.write = async ([item]) => { globalThis.copied = await item.getType('image/png'); globalThis.copies = (globalThis.copies ?? 0) + 1; }; })()`);
    const said = (text) => waitFor(() => evaluate(viewer, `${$('.said')}.textContent.includes(${JSON.stringify(text)})`), `"${text}"`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 4 }, viewer);
    await said('Copied');
    const inCopy = await evaluate(viewer, `(async () => { ${READ} return read(await createImageBitmap(copied), [[104, 104], [196, 156], [96, 120]]); })()`);
    check('copy: Cmd+C copies the edited picture and says so', covered(inCopy[0], inCopy[1]) && inCopy[2] === blue, inCopy.join(' '));
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: 4 }, viewer);
    for (let i = 0; i < 5; i++) await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: 4, autoRepeat: true }, viewer);
    await downloaded(out, /\.png$/);
    await sleep(800);
    const byKey = (await readdir(out)).filter((f) => f.endsWith('.png'));
    check('download: Cmd+S held down saves once', byKey.length === 1, `${byKey.length}`);
    for (const f of byKey) await rm(join(out, f));

    // A redaction made while a copy is still under way is in the next copy,
    // and the first one is not reported as if it were the last.
    await evaluate(viewer, `(() => { globalThis.sizes = []; const real = navigator.clipboard.write; navigator.clipboard.write = async (items) => { await new Promise((r) => setTimeout(r, 700)); await real(items); sizes.push(${$('.said')}.textContent); }; })()`);
    await click('.copy');
    await drag(500, 60, 560, 120);
    await click('.copy');
    await waitFor(() => evaluate(viewer, 'sizes.length === 2'), 'both copies');
    await said('Copied');
    const late = await evaluate(viewer, `(async () => { ${READ} return read(await createImageBitmap(copied), [[504, 64]]); })()`);
    check('copy: pressed again after a late redaction, the last copy has it', covered(late[0]), late.join());
    await click('.undo');
    await evaluate(viewer, `navigator.clipboard.write = async ([item]) => { await item.getType('image/png'); copies++; }; copies = 1; 0`);

    // A mark that exists can be given another colour and opacity.
    await click('[data-tool="box"]');
    await drag(300, 60, 400, 120);
    const [red] = await saved('png', [[300, 90]]);
    await click('[data-color="green"]');
    const [green] = await saved('png', [[300, 90]]);
    await slide(40);
    const [pale] = await saved('png', [[300, 90]]);
    check('edit: colour and opacity apply to the mark just drawn', new Set([red, green, pale, blue]).size === 4, [red, green, pale].join(' '));
    await slide(100);

    // When the picture cannot be made, nothing leaves and nothing is lost.
    await evaluate(viewer, `(() => { const p = OffscreenCanvas.prototype; p.real = p.convertToBlob; p.convertToBlob = async () => { throw new Error('no memory'); }; })()`);
    await drag(420, 60, 460, 120);
    for (const format of ['png', 'jpeg', 'pdf']) {
      await evaluate(viewer, `${$(`[data-format="${format}"]`)}.click()`);
      await said('Could not make');
      await evaluate(viewer, `${$('.said')}.textContent = ''`);
    }
    await click('.copy');
    await said('Could not copy');
    await click('.done');
    await sleep(500);
    const outcome = [(await readdir(out)).join(' ') || 'no file', `${await evaluate(viewer, 'copies') - 1} copies`, `${await marks()} marks`, await evaluate(viewer, `${$('.tools')}.hidden`) ? 'not editing' : 'editing'].join(', ');
    check('failure: no file, no copy, and still editing with the marks on', outcome === 'no file, 0 copies, 3 marks, editing', outcome);
    await evaluate(viewer, '(() => { const p = OffscreenCanvas.prototype; p.convertToBlob = p.real; })()');

    // A reload, even in the middle of editing, never brings back what a
    // redaction covers.
    const reload = async () => {
      await sleep(300);
      // The page being left answers until the new one takes over.
      await evaluate(viewer, 'globalThis.left = true');
      await cdp.send('Page.reload', {}, viewer);
      await waitFor(() => evaluate(viewer, `!globalThis.left && document.readyState === 'complete' && ${$('main img')}?.naturalWidth > 0`).catch(() => false), 'the viewer again');
    };
    await reload();
    const again = await onShow([[104, 104], [196, 156], [96, 120], [300, 90]]);
    check('reload: the edited picture is what comes back', covered(again[0], again[1]) && again[2] === blue && again[3] === green, again.join(' '));
    await open();
    check('reload: the marks can still be changed', await marks() === 3);
    await click('[data-tool="select"]');
    for (const [x, y] of [[440, 60], [350, 60], [150, 130]]) {
      await drag(x, y, x, y);
      await press('Delete');
    }
    check('reload: and deleted', await marks() === 0);
    await reload();
    check('reload: deleted marks stay deleted', (await onShow([[104, 104]]))[0] === blue);

    // The same capture open twice: a redaction in one shows in the other, and a
    // stray click there does not undo it.
    const { targetId: twinId } = await cdp.send('Target.createTarget', { url: await evaluate(viewer, 'location.href'), background: true });
    const twin = await attach(twinId);
    await waitFor(() => evaluate(twin, `${$('main img')}?.naturalWidth > 0`), 'the second tab');
    await open();
    await click('[data-tool="redact"]');
    await drag(100, 100, 200, 160);
    // Cannot be read while one picture is swapped for the other, so look again.
    const there = () => evaluate(twin, `(async () => { ${READ} return read(await createImageBitmap(${$('main img')}), [[104, 104]]); })()`).then(([c]) => covered(c), () => false);
    const followed = await waitFor(there, 'the other tab to follow', 5000).catch(() => false);
    check('two tabs: a redaction in one shows in the other', followed);
    await evaluate(twin, `${$('.markup')}.click()`);
    await waitFor(() => evaluate(twin, `!${$('.tools')}.hidden`), 'its tools');
    await evaluate(twin, `(() => { const l = ${$('.marks')}; l.setPointerCapture = () => {}; const r = l.getBoundingClientRect(); for (const t of ['pointerdown', 'pointerup']) l.dispatchEvent(new PointerEvent(t, { clientX: r.left + 400, clientY: r.top + 200, button: 0, pointerId: 1, isPrimary: true })); })()`);
    await sleep(300);
    await cdp.send('Target.closeTarget', { targetId: twinId });
    await reload();
    check('two tabs: a stray click in the other leaves it there', covered(...await onShow([[104, 104]])));
    await open();
    await click('[data-tool="select"]');
    await drag(150, 130, 150, 130);
    await press('Delete');
    await leave();

    // At 100% in a window narrower than the picture, scrolled sideways.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 700, deviceScaleFactor: DPR, mobile: false }, viewer);
    await waitFor(() => evaluate(viewer, 'innerWidth === 800'), 'the narrow window');
    await click('[data-zoom="actual"]');
    await open();
    await evaluate(viewer, 'scrollTo(150, 0)');
    await click('[data-tool="redact"]');
    await drag(400, 100, 500, 160);
    const actual = await saved('png', [[404, 104], [496, 156], [396, 120], [504, 120]]);
    check('edit at 100%, scrolled: lands where it was drawn', covered(actual[0], actual[1]) && actual[2] === blue && actual[3] === blue, actual.join(' '));
    await click('.undo');
    await leave();
    await click('[data-zoom="fit"]');
    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, viewer);
    await waitFor(() => evaluate(viewer, 'innerWidth !== 800'), 'the full window');

    // At 1:1 and at a fraction, a box lands where it was drawn.
    await open();
    await click('[data-tool="redact"]');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 760, height: 700, deviceScaleFactor: DPR, mobile: false }, viewer);
    // The Fit and 100% buttons come a frame after the new width, and make room.
    await waitFor(() => evaluate(viewer, `innerWidth === 760 && ${$('.zoom')}.checkVisibility()`), 'the narrow window');
    const shrunk = await evaluate(viewer, `${$('main img')}.getBoundingClientRect().width / ${$('main img')}.naturalWidth * ${DPR}`);
    await drag(100 * shrunk, 80 * shrunk, 200 * shrunk, 140 * shrunk);
    const scaled = await saved('png', [[103, 83], [197, 137], [97, 100], [203, 100]]);
    check('redact: lands where it was drawn in a shrunk picture', scaled[0] !== blue && scaled[1] !== blue && scaled[2] === blue && scaled[3] === blue, `${shrunk.toFixed(2)}: ${scaled.join(' ')}`);
    for (const width of [760, 560, 400]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor: DPR, mobile: false }, viewer);
      const over = await evaluate(viewer, `[...document.querySelectorAll('header button, header input, .tools button, .tools input')].filter((b) => b.checkVisibility() && (b.getBoundingClientRect().right > innerWidth + 0.5 || b.getBoundingClientRect().left < 0)).length`);
      check(`mark up: every tool on screen at ${width} px`, over === 0, `${over} cut off`);
    }
    await shoot(viewer, 'viewer-markup-narrow');
    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, viewer);
    await rm(out, { recursive: true, force: true });
  }

  // Share: the image goes peer to peer through the local tracker; both sides
  // agree on the code, the bytes arrive intact, nothing readable crosses the
  // tracker, and the key leaves the recipient's address bar.
  if (want('share')) {
    const { viewer } = await capture('/long', 'visible');
    const sender = viewer;
    await waitFor(() => evaluate(sender, '!document.querySelector(".share")?.hidden'), 'share button');
    // With a box drawn, so what arrives must be the redacted copy.
    await evaluate(sender, 'document.querySelector(".markup").click()');
    await waitFor(() => evaluate(sender, '!document.querySelector(".tools").hidden'), 'the tools');
    await evaluate(sender, `(() => {
      const r = document.querySelector('main img').getBoundingClientRect();
      const layer = document.querySelector('.marks');
      layer.setPointerCapture = () => {};
      for (const [type, x, y] of [['pointerdown', 50, 100], ['pointermove', 150, 200], ['pointerup', 150, 200]]) layer.dispatchEvent(new PointerEvent(type, { clientX: r.left + x, clientY: r.top + y, button: 0, pointerId: 1, isPrimary: true }));
      document.querySelector('.done').click();
    })()`);
    await waitFor(() => evaluate(sender, 'document.querySelector(".tools").hidden && !document.querySelector(".marks canvas")'), 'the marked picture');
    const original = await evaluate(sender, `(async () => {
      // The picture on show, which the mark-up test holds to the download.
      const img = document.querySelector('main img');
      const bitmap = await createImageBitmap(img);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      const { withScale } = await import('/src/png.js');
      const { scale } = await (await import('/src/store.js')).getShot(location.hash.slice(1));
      const blob = withScale(await canvas.convertToBlob({ type: 'image/png' }), scale);
      return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('');
    })()`);

    const openShare = async () => {
      await evaluate(sender, 'document.querySelector(".share").click()');
      return waitFor(() => evaluate(sender, 'document.querySelector(".sheet .link").value || null'), 'share link');
    };
    const openReceiver = async (link) => {
      const { targetId } = await cdp.send('Target.createTarget', { url: link });
      const session = await attach(targetId);
      await waitFor(() => evaluate(session, 'document.readyState === "complete"'), 'receiver page');
      return session;
    };

    const link = await openShare();
    await sleep(300);
    await shoot(sender, 'share-waiting');
    const fieldKeepsCopy = await evaluate(sender, `(() => {
      const e = new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true, cancelable: true });
      document.querySelector('.sheet .link').dispatchEvent(e);
      return !e.defaultPrevented;
    })()`);
    const ways = await evaluate(sender, `[...document.querySelectorAll('.sheet button')].filter((b) => b.checkVisibility()).map((b) => b.textContent.trim()).join()`);
    check('share: while waiting, only Copy link and Stop sharing', ways === 'Copy link,Stop sharing', ways);
    check('share: Cmd+C in the link field copies the link, not the image', fieldKeepsCopy);
    check('share: link carries only a 256-bit key in the fragment', /#[A-Za-z0-9_-]{43}$/.test(link), link.replace(/#.*/, '#…'));
    const receiver = await openReceiver(link);
    const cleared = await waitFor(() => evaluate(receiver, 'location.hash === "" && location.href.startsWith("http")'), 'key cleared', 5000).catch(() => false);
    check('share: key removed from the recipient\'s address bar', cleared, await evaluate(receiver, 'location.href.replace(/#.+/, "#…")'));
    const receiverCode = await waitFor(() => evaluate(receiver, 'document.querySelector(".code").textContent || null'), 'receiver code', 20_000);
    await waitFor(() => evaluate(sender, '!document.querySelector(".request").hidden'), 'request', 20_000);
    check('share: the sender is asked for the code, not shown it', /^\d{4}$/.test(receiverCode) && !(await evaluate(sender, `document.querySelector(".sheet").textContent.includes("${receiverCode}")`)), receiverCode);
    const enter = (code) => evaluate(sender, `document.querySelector(".sheet .code").value = "${code}"; document.querySelector(".sheet .send").click()`);
    await enter(receiverCode === '0000' ? '0001' : '0000');
    await sleep(1000);
    check('share: a wrong code sends nothing and says so', await evaluate(receiver, '!document.querySelector(".code-block").hidden && document.querySelector(".result").hidden') && await evaluate(sender, 'document.querySelector(".code-hint").textContent.startsWith("That is not the code")'));
    await shoot(sender, 'share-request');
    await shoot(receiver, 'receiver-code');
    await enter(receiverCode);
    await waitFor(() => evaluate(receiver, '!document.querySelector(".result").hidden'), 'image received', 20_000);
    // The receiver page's CSP rightly blocks fetch(), so the bytes are checked
    // the way a recipient gets them: through its Download link.
    const inbox = await mkdtemp(join(tmpdir(), 'pagesnap-inbox-'));
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: inbox });
    await evaluate(receiver, 'document.querySelector(".result .download").click()');
    const file = await downloaded(inbox, /\.png$/);
    check('share: the received file is named the same way', /^pagecensor_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d_shared\.png$/.test(file), file);
    const received = createHash('sha256').update(await readFile(join(inbox, file))).digest('hex');
    await rm(inbox, { recursive: true, force: true });
    check('share: received bytes identical to the redacted capture', received === original, `${received.slice(0, 12)} / ${original.slice(0, 12)}`);
    await waitFor(() => evaluate(sender, '!document.querySelector(".sent").hidden'), 'sender sees sent');
    await shoot(sender, 'share-sent');
    await shoot(receiver, 'receiver-result');
    const room = await waitFor(() => evaluate(receiver, '(({ naturalWidth: n, width }) => width > 1 && [width, Math.min(n / devicePixelRatio, innerWidth - 120)])(document.querySelector(".result img"))'), 'received picture');
    check('share: the recipient sees the picture as large as their window allows', room[0] >= room[1], `${room[0]} css px of ${room[1]}`);
    check('share: link is one-time', (await evaluate(sender, 'document.querySelector(".sheet .link").value')) === '');
    const plain = relayed.filter((m) => /v=0|a=fingerprint|a=candidate/.test(JSON.stringify(m)));
    if (!LIVE) check('share: tracker never saw a readable connection offer', relayed.some((m) => m.offers?.length) && plain.length === 0, `${relayed.length} messages, ${plain.length} readable`);

    // Decline: a second link, and the recipient is turned away.
    await evaluate(sender, 'document.querySelector(".sheet .stop").click()');
    check('share: closing after it was sent raises no alarm', !(await evaluate(sender, 'document.querySelector(".said").textContent')).startsWith('Sharing stopped'));
    await openShare();
    await evaluate(sender, 'document.querySelector(".sheet .stop").click()');
    const cut = await waitFor(() => evaluate(sender, 'document.querySelector(".said").textContent'), 'a word on it', 3000).catch(() => 'nothing said');
    check('share: closing the dialog says the link is dead', cut.startsWith('Sharing stopped'), cut);
    const secondLink = await openShare();
    const second = await openReceiver(secondLink);
    await waitFor(() => evaluate(sender, '!document.querySelector(".request").hidden'), 'second request', 20_000);
    // A second recipient arriving now must wait its turn, not be dropped.
    const third = await openReceiver(secondLink);
    await waitFor(() => evaluate(third, 'document.querySelector(".status")?.textContent.startsWith("Connected")'), 'third connected', 20_000);
    await evaluate(sender, 'document.querySelector(".sheet .decline").click()');
    const declined = await waitFor(() => evaluate(second, 'document.querySelector("h1").textContent.includes("declined") && document.querySelector("h1").textContent'), 'declined', 10_000);
    check('share: declined recipient receives nothing', declined && (await evaluate(second, 'document.querySelector(".result").hidden')), declined);
    const thirdCode = await waitFor(() => evaluate(third, 'document.querySelector(".code").textContent || null'), 'third code', 20_000);
    const queued = await waitFor(() => evaluate(sender, '!document.querySelector(".request").hidden'), 'queued request', 20_000).catch(() => false);
    await enter(thirdCode);
    const reached = await waitFor(() => evaluate(third, '!document.querySelector(".result").hidden'), 'third receives', 20_000).catch(() => false);
    check('share: a recipient who arrived meanwhile is next, and their code works', queued && reached, thirdCode);

    // Keyless arrivals name their real cause rather than one generic error.
    await evaluate(second, 'location.reload()');
    await sleep(300);
    const reloaded = await waitFor(() => evaluate(second, 'document.readyState === "complete" && document.querySelector("h1").textContent'), 'reloaded page');
    check('share: reloading the receiver explains the key is gone', reloaded === 'This page was reloaded', reloaded);
    const bare = await openReceiver(link.replace(/#.*/, ''));
    // The new tab reports complete for its initial blank document, so wait
    // for the receiver's own verdict instead.
    const keyless = await waitFor(() => evaluate(bare, '(h => h && h !== "Receiving a screenshot" && h)(document.querySelector("h1")?.textContent)'), 'keyless page')
      .catch(() => evaluate(bare, 'document.querySelector("h1")?.textContent'));
    check('share: a link without its key says so', keyless === 'This link is incomplete', keyless);
    await evaluate(bare, `location.hash = '${'B'.repeat(43)}'`);
    const pasted = await waitFor(() => evaluate(bare, 'document.querySelector("h1")?.textContent === "Receiving a screenshot" && location.hash === ""'), 'the pasted link', 5000).catch(() => false);
    check('share: a good link pasted into the same tab opens', pasted);
    await evaluate(sender, 'document.querySelector(".sheet .stop").click()');
    const old = await openReceiver(link.replace(/#.*/, `#${'A'.repeat(22)}`));
    await sleep(500);
    check('share: a 22-character key from an older extension still connects', (await evaluate(old, 'document.querySelector("h1").textContent')) === 'Receiving a screenshot');

    // A recipient whose computer drops off says no goodbye: its tab is killed
    // here. The sender hears of it, and the link still works for the next one.
    if (!LIVE && !PUBLISHED) {
      const lost = await openReceiver(await openShare());
      await waitFor(() => evaluate(sender, '!document.querySelector(".request").hidden'), 'a request', 20_000);
      check('share: the tab calls the sender back for the code', (await evaluate(sender, 'document.title')) === 'Enter the code: PageCensor');
      const at = Date.now();
      cdp.send('Page.crash', {}, lost).catch(() => {}); // a killed tab never answers
      const noticed = await waitFor(() => evaluate(sender, 'document.querySelector(".request").hidden && document.querySelector(".share-status").textContent'), 'the sender to notice', 60_000).catch(() => 'still asking for the code');
      check('share: a recipient that vanishes is noticed', noticed.startsWith('They left'), `${noticed} after ${Math.round((Date.now() - at) / 1000)} s`);
      await evaluate(sender, 'document.querySelector(".sheet .stop").click()');

      // Someone whose network allows no direct connection: their side never
      // takes the answer. Both ends have to hear of it.
      const walled = await attach((await cdp.send('Target.createTarget', { url: 'about:blank' })).targetId);
      await cdp.send('Page.enable', {}, walled);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: 'RTCPeerConnection.prototype.setRemoteDescription = async () => {};' }, walled);
      await cdp.send('Page.navigate', { url: await openShare() }, walled);
      const told = await waitFor(() => evaluate(sender, '(t => t.startsWith("Someone opened the link, but") && t)(document.querySelector(".share-status .text").textContent)'), 'the sender to hear', 45_000).catch(() => 'still waiting');
      const stuck = await waitFor(() => evaluate(walled, '(t => t.startsWith("Couldn") && t)(document.querySelector(".status").textContent)'), 'the recipient to hear', 45_000).catch(() => 'still connecting');
      check('share: with no direct connection, both sides are told', told.startsWith('Someone') && stuck.startsWith('Couldn'), `${told} / ${stuck}`);
      await evaluate(sender, 'document.querySelector(".sheet .stop").click()');

      // The tracker stalls, as the public one does at times: a relay introduces
      // the two instead.
      Object.assign(silent, { tracker: true, relay: false });
      const before = relayed.length;
      const viaRelay = await openReceiver(await openShare());
      const relayCode = await waitFor(() => evaluate(viaRelay, 'document.querySelector(".code")?.textContent || null'), 'a code through the relay', 20_000).catch(() => null);
      if (relayCode) await enter(relayCode);
      const arrived = relayCode && await waitFor(() => evaluate(viaRelay, '!document.querySelector(".result").hidden'), 'the image', 20_000).catch(() => false);
      check('share: arrives through a relay when the tracker is silent', arrived, relayCode ?? 'never connected');
      const events = relayed.slice(before);
      check('share: a relay never saw a readable connection offer', events.some((m) => m.offer) && events.some((m) => m.answer) && !/v=0|a=fingerprint|a=candidate/.test(JSON.stringify(events)), `${events.length} messages`);
      await evaluate(sender, 'document.querySelector(".sheet .stop")?.click()');

      // No introduction server can be reached.
      await evaluate(sender, `globalThis.WebSocket = class extends EventTarget { constructor() { super(); setTimeout(() => this.onclose?.(), 50); } send() {} close() {} }`);
      await openShare();
      const blocked = await waitFor(() => evaluate(sender, '((t) => t.startsWith("Cannot reach") && t)(document.querySelector(".share-status .text").textContent)'), 'the reason', 5000).catch(() => 'nothing said');
      check('share: says so when no introduction server can be reached', blocked.startsWith('Cannot reach'), blocked);
      await evaluate(sender, 'document.querySelector(".sheet .stop").click()');
    }
  }

  // Browser zoom: full resolution, and tiles of a tall page in their places.
  if (want('modes')) for (const [path, zoom, height, n] of [['/long', 1.25, 6000, 12], ['/tall', 0.8, 20000, 10]]) {
    const { page, popupSession, seen } = await openPopup(path);
    const setZoom = (session, z) => evaluate(session, `chrome.tabs.query({}).then((ts) => Promise.all(ts.filter((t) => t.url?.startsWith(${JSON.stringify(origin + path)})).map((t) => chrome.tabs.setZoom(t.id, ${z}))))`);
    await setZoom(popupSession, zoom);
    const dpr = await waitFor(async () => { const d = await evaluate(page, 'devicePixelRatio'); return d !== DPR && d; }, 'zoom');
    await evaluate(popupSession, 'document.querySelector("[data-mode=full]").click()');
    const target = await waitFor(async () => (await targets()).find((t) => !seen.has(t.targetId) && t.url.includes('/src/viewer.html#')), 'zoomed viewer');
    const viewer = await attach(target.targetId);
    await waitFor(() => evaluate(viewer, 'document.querySelector("main img")?.complete && document.querySelector("main img").naturalWidth > 0'), 'image');
    const [w, h] = await sample(viewer, []);
    const [, , colors] = await sample(viewer, BANDS.slice(0, n).map((_, i) => [5, Math.round((i + 0.5) * h / n)]));
    check(`full at ${zoom * 100}% zoom: full resolution`, Math.abs(h - Math.min(height * dpr, 32767)) <= 2, `${w}x${h} at ratio ${dpr}`);
    check(`full at ${zoom * 100}% zoom: every band at its offset`, BANDS.slice(0, n).every((c, i) => colors[i] === c), colors.join(' '));
    await setZoom(viewer, 1).catch(() => {}); // the zoom is per origin, and the next page expects none
    await evaluate(viewer, 'chrome.tabs.query({}).then((ts) => Promise.all(ts.map((t) => chrome.tabs.setZoom(t.id, 1).catch(() => {}))))');
  }

  // Sections shorter than the window that snap into place.
  if (want('modes')) {
    const { viewer, page } = await capture('/snap', 'scroll');
    const [w, h] = await sample(viewer, []);
    const bad = await strays(viewer, 20, BANDS);
    const [, , colors] = await sample(viewer, BANDS.map((_, i) => [20, (i * 400 + 200) * DPR]));
    check('scroll snap: every section, no gaps', h === 4800 * DPR && bad.length === 0 && BANDS.every((c, i) => colors[i] === c), `${w}x${h}, ${bad.length} stray px`);
    check('scroll snap: page style restored', (await evaluate(page.session, 'document.documentElement.getAttribute("style") || ""')) === '');
  }

  // A pinched page shows only its magnified part, so stitching it would be wrong.
  if (want('modes')) {
    const { popupSession } = await openPopup('/long', (p) => cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 }, p));
    const { error } = await evaluate(popupSession, `chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => chrome.runtime.sendMessage({ type: 'capture', mode: 'scroll', tabId: t.id }))`);
    check('scroll while pinch-zoomed: refused with the remedy', /Pinch the page back/.test(error), error);
  }
  if (want('modes')) {
    const { page, popupSession } = await openPopup('/long', (p) => cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 }, p));
    await evaluate(popupSession, 'document.querySelector("[data-mode=area]").click()').catch(() => {}); // the popup closes itself
    await sleep(700);
    const mouse = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1 }, page.session ?? page);
    await mouse('mousePressed', 100, 100);
    await mouse('mouseMoved', 200, 200);
    await mouse('mouseReleased', 200, 200);
    const error = await waitFor(async () => { const t = await extensionError(); return t !== 'PageCensor' && t; }, 'the refusal').catch(() => 'no error reported');
    check('area while pinch-zoomed: refused with the remedy', /Pinch the page back/.test(error), error);
  }

  // Things going wrong at the worst moment, arranged inside the worker.
  if (want('modes')) {
    const worker = await attach((await targets()).find((t) => t.type === 'service_worker' && t.url.includes(extId)).targetId);
    const start = (popupSession) => evaluate(popupSession, `void chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => chrome.runtime.sendMessage({ type: 'capture', mode: 'full', tabId: t.id }))`);

    // The tab closes while its picture is being encoded. A very long page, so
    // it is also scaled down, which the viewer has to say.
    const closing = await openPopup('/tall');
    await evaluate(worker, `(() => { const p = OffscreenCanvas.prototype; const real = p.convertToBlob; p.convertToBlob = async function (o) { p.convertToBlob = real; const [t] = await chrome.tabs.query({ url: '${origin}/tall*' }); await chrome.tabs.remove(t.id); return real.call(this, o); }; })()`);
    await start(closing.popupSession).catch(() => {}); // its popup goes with it
    const target = await waitFor(made(closing.seen), 'a viewer').catch(() => null);
    check('tab closed while saving: the picture is kept', Boolean(target), await extensionError());
    if (target) {
      const viewer = await attach(target.targetId);
      const saved = await waitFor(() => evaluate(viewer, `import('/src/store.js').then(({ getShot }) => getShot(location.hash.slice(1))).then((s) => [s.scale, s.height])`), 'the shot');
      check('tab closed while saving: its real scale is kept', Math.abs(saved[0] - saved[1] / 20000) < 0.01, saved.join(' '));
      const meta = await waitFor(() => evaluate(viewer, 'document.querySelector(".meta p")?.textContent'), 'details');
      check('very long page: says how far it was scaled down', /Scaled to \d+%/.test(meta) === (20000 * DPR > 32767), meta);
    }

    // Cancel on the debugging bar ends it, instead of starting the slow way.
    const cancelling = await openPopup('/long');
    const can = await evaluate(worker, `(() => {
      if (typeof chrome.debugger.onDetach.dispatch !== 'function') return false;
      const real = chrome.debugger.sendCommand;
      chrome.debugger.sendCommand = async (target, method, params) => {
        if (method !== 'Page.captureScreenshot') return real.call(chrome.debugger, target, method, params);
        chrome.debugger.sendCommand = real;
        await chrome.debugger.detach(target);
        chrome.debugger.onDetach.dispatch(target, 'canceled_by_user');
        throw new Error('Detached while handling command.');
      };
      return true;
    })()`);
    if (can) {
      await start(cancelling.popupSession);
      const title = await waitFor(async () => { const t = await extensionError(); return t !== 'PageCensor' && t; }, 'the end').catch(() => 'no error reported');
      const opened = (await targets()).filter((t) => !cancelling.seen.has(t.targetId) && t.url.includes('/src/viewer.html#')).map((t) => t.url.split('#')[1]);
      check('cancelled on the debugging bar: stops there', /cancelled/.test(title) && opened.every((id) => id === 'none'), `${title} viewers opened: ${opened.join(' ') || 'none at all'}`);
      const watched = await waitFor(() => evaluate(cancelling.popupSession, 'document.querySelector(".status").textContent'), 'the popup to say so', 3000).catch(() => '');
      check('cancelled: a popup that was watching says so too', /cancelled/.test(watched), watched);
    } else console.log('     cancel: this browser gives no way to stand in for the bar');

    // The page reloads while it is being rendered: the same address, but not
    // the page that was measured.
    const reloading = await openPopup('/long');
    await evaluate(worker, `(() => {
      const real = chrome.debugger.sendCommand;
      chrome.debugger.sendCommand = async (target, method, params) => {
        const result = await real.call(chrome.debugger, target, method, params);
        if (method !== 'Page.captureScreenshot') return result;
        chrome.debugger.sendCommand = real;
        const loaded = new Promise((r) => chrome.tabs.onUpdated.addListener(function done(id, { status }) { if (id === target.tabId && status === 'complete') { chrome.tabs.onUpdated.removeListener(done); r(); } }));
        await chrome.tabs.reload(target.tabId);
        await loaded;
        return result;
      };
    })()`);
    await start(reloading.popupSession);
    const reloaded = await waitFor(async () => { if (await made(reloading.seen)()) return 'a picture'; const t = await extensionError(); return t !== 'PageCensor' && t; }, 'the end').catch(() => 'no error reported');
    check('page reloaded mid-capture: stops and says so', /navigated away/.test(reloaded), reloaded);

    // A worker killed mid-capture leaves a percentage; the next one clears it.
    const left = await openPopup('/long');
    await evaluate(left.popupSession, `chrome.tabs.query({ active: true, currentWindow: true }).then(async ([t]) => { await chrome.storage.session.set({ ['progress:' + t.id]: { label: 'Capturing', value: 0.4, at: Date.now() } }); await chrome.action.setBadgeText({ tabId: t.id, text: '40%' }); })`);
    await cdp.send('Target.closeTarget', { targetId: (await targets()).find((t) => t.type === 'service_worker' && t.url.includes(extId)).targetId });
    await waitFor(async () => !(await targets()).some((t) => t.type === 'service_worker' && t.url.includes(extId)), 'the worker to stop');
    await evaluate(left.popupSession, `void chrome.runtime.sendMessage({ type: 'none' }).catch(() => {})`);
    // This run's debugger holds a restarted worker until it is told to go on.
    const back = await waitFor(async () => (await targets()).find((t) => t.type === 'service_worker' && t.url.includes(extId)), 'the worker to start again');
    await cdp.send('Runtime.runIfWaitingForDebugger', {}, await attach(back.targetId));
    const cleared = await waitFor(() => evaluate(left.popupSession, `chrome.tabs.query({ active: true, currentWindow: true }).then(async ([t]) => !(await chrome.storage.session.get('progress:' + t.id))['progress:' + t.id] && await chrome.action.getBadgeText({ tabId: t.id }) === '')`), 'the badge to clear', 8000).catch(() => false);
    check('worker killed mid-capture: its percentage goes away', cleared);
  }

  // A browser page: Full page cannot run, and the popup opened next explains a
  // failure it was not there to see. The shown keys are the bound ones.
  if (want('modes')) {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'chrome://version/' });
    const tab = await waitFor(async () => (await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] })).targetInfos.find((t) => /^\w+:\/\/version/.test(t.url)), 'browser page');
    const popupOn = async () => {
      const before = new Set((await targets()).map((t) => t.targetId));
      await cdp.send('Extensions.triggerAction', { id: extId, targetId: tab.targetId });
      const popup = await waitFor(async () => (await targets()).find((t) => !before.has(t.targetId) && t.url.endsWith('/src/popup.html')), 'popup');
      const session = await attach(popup.targetId);
      await waitFor(() => evaluate(session, 'document.readyState === "complete"'), 'popup ready');
      await sleep(300);
      return { session, id: popup.targetId };
    };
    const first = await popupOn();
    const keys = await evaluate(first.session, `chrome.commands.getAll().then((all) => ['full', 'visible', 'area', 'window'].every((m) =>
      document.querySelector('[data-mode=' + m + '] .keys').textContent === (all.find((c) => c.name === m).shortcut || '')))`);
    check('popup: shows the shortcuts that are really bound', keys, await evaluate(first.session, '[...document.querySelectorAll(".keys")].map((k) => k.textContent || "none").join(" ")'));
    const focused = [];
    for (const key of ['ArrowDown', 'ArrowDown', 'End', 'ArrowDown', 'ArrowUp']) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key }, first.session);
      focused.push(await evaluate(first.session, 'document.activeElement.dataset.mode'));
    }
    check('popup: arrow keys move through the modes', focused.join(' ') === 'full visible window full window', focused.join(' '));
    const { error } = await evaluate(first.session, `chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => chrome.runtime.sendMessage({ type: 'capture', mode: 'full', tabId: t.id }))`);
    check('browser page: full page says what still works', /Visible area still works/.test(error), error);
    await cdp.send('Target.closeTarget', { targetId: first.id });
    const second = await popupOn();
    const shown = await evaluate(second.session, 'document.querySelector(".status").textContent');
    check('popup: explains a failure from before it opened', shown === error, shown);
    check('popup: and clears the badge', (await evaluate(second.session, 'chrome.action.getBadgeText({})')) === '');
    const seen = new Set((await targets()).map((t) => t.targetId));
    await evaluate(second.session, 'void document.querySelector("[data-mode=visible]").click()');
    const got = await waitFor(async () => (await targets()).find((t) => !seen.has(t.targetId) && t.url.includes('/src/viewer.html#')), 'viewer', 10_000).catch(() => null);
    check('browser page: visible area works', got);
    await cdp.send('Target.closeTarget', { targetId });
  }

  // Shots expire without PageCensor being opened: an alarm deletes them.
  if (want('modes')) {
    const { viewer } = await capture('/long', 'visible');
    const due = await evaluate(viewer, 'chrome.alarms.get("prune").then((a) => a && (a.scheduledTime - Date.now()) / 3600000)');
    check('expiry: a deletion is scheduled within a day', due > 0 && due <= 24.01, `${due?.toFixed(2)} h`);
    await evaluate(viewer, `import('/src/store.js').then(({ putMarks }) => putMarks(location.hash.slice(1), [{ kind: 'redact' }]))`);
    const left = await evaluate(viewer, `new Promise((resolve) => {
      indexedDB.open('pagesnap').onsuccess = ({ target: { result: db } }) => {
        const count = () => new Promise((r) => { db.transaction('shots').objectStore('shots').count().onsuccess = (e) => r(e.target.result); });
        const store = db.transaction('shots', 'readwrite').objectStore('shots');
        store.openCursor().onsuccess = async ({ target: { result: cursor } }) => {
          if (cursor) { cursor.update({ ...cursor.value, created: Date.now() - 25 * 3600000 }); return cursor.continue(); }
          await chrome.alarms.create('prune', { when: Date.now() + 100 });
          for (let i = 0; i < 100 && await count(); i++) await new Promise((r) => setTimeout(r, 100));
          const marks = await new Promise((r) => { db.transaction('marks').objectStore('marks').count().onsuccess = (e) => r(e.target.result); });
          resolve(await count() + marks);
        };
      };
    })`);
    check('expiry: the alarm deletes old shots, and what was drawn on them', left === 0, `${left} left`);
    // The state only: writing would replace the clipboard of whoever runs this.
    check('viewer: may copy without the clipboard permission', (await evaluate(viewer, 'navigator.permissions.query({ name: "clipboard-write" }).then((p) => p.state)')) === 'granted');
  }

  // Visible area.
  if (want('modes')) {
    // Measured on both sides of the capture: the browser's own bar above the
    // page can close in between, and the window is then taller.
    const sizes = [];
    const measure = async (session) => sizes.push(await evaluate(session, '[document.documentElement.clientWidth, innerHeight]'));
    const { viewer, page } = await capture('/long', 'visible', measure);
    await measure(page.session);
    const [w, h, colors] = await sample(viewer, [[20, 30 * DPR], [20, 300 * DPR]]);
    check('visible: viewport size, without the window scrollbar', sizes.some(([cw, ch]) => Math.abs(w - cw * DPR) <= 1 && Math.abs(h - ch * DPR) <= 1), `${w}x${h} of ${sizes.join(' / ')}`);
    check('visible: content', colors[0] === HEADER && colors[1] === BANDS[0], colors.join(' '));
  }

  // Scrollbars inside the page disappear without moving anything.
  if (want('modes')) for (const mode of ['visible', 'full']) {
    const { viewer, page } = await capture('/bars', mode);
    const bars = await evaluate(page.session, '[...document.querySelectorAll(".p")].map((el) => el.offsetWidth - el.clientWidth)');
    const bad = (await Promise.all([378, 394, 399].map((x) => strays(viewer, x * DPR, [BANDS[0], BANDS[1]])))).flat();
    check(`${mode}: no scrollbars inside the page`, bars[0] > 0 && bars[1] === 24 && bad.length === 0, `bars ${bars} px, ${bad.length} stray px ${bad.slice(0, 2)}`);
    check(`${mode}: page left unmarked`, await evaluate(page.session, 'document.querySelectorAll("[data-pagesnap-bar]").length === 0'));
  }
  // Hiding them must not change their width, which would reflow the text.
  if (want('modes')) {
    const widths = () => [...document.querySelectorAll('.p')].map((el) => el.clientWidth).join(' ');
    const { page, popupSession } = await openPopup('/bars');
    const before = await evaluate(page, `(${widths})()`);
    const during = await evaluate(popupSession, `chrome.tabs.query({ active: true, currentWindow: true }).then(async ([t]) => {
      const target = { tabId: t.id };
      await chrome.scripting.executeScript({ target, files: ['src/page.js'] });
      const [{ result }] = await chrome.scripting.executeScript({ target, func: async () => {
        await globalThis.__pagesnap.bare();
        const now = [...document.querySelectorAll('.p')].map((el) => el.clientWidth).join(' ');
        globalThis.__pagesnap.restore();
        return now;
      } });
      return result;
    })`);
    check('scrollbars keep their room while hidden', before === during, `${before} / ${during}`);
  }
  if (want('modes')) {
    const { viewer } = await capture('/bodybar', 'visible');
    const [w] = await sample(viewer, []);
    const bad = await strays(viewer, w - 4, [BANDS[0]]);
    check('visible: no scrollbar of a scrolling <body>', bad.length === 0, `${bad.length} stray px of ${w} wide`);
  }
  if (want('modes')) for (const mode of ['visible', 'scroll']) {
    const { viewer, page } = await capture('/quirks', mode);
    const [w] = await sample(viewer, []);
    const window = await evaluate(page.session, 'document.scrollingElement.clientWidth');
    check(`${mode}: a narrow <html> without a doctype loses nothing`, window > 900 && Math.abs(w - window * DPR) <= 1, `${w} px for ${window} css px`);
  }

  // Area: drag a rectangle; the overlay must be gone from the crop.
  const drag = async (page) => {
    // The overlay's shadow root is closed, so its arrival shows as a new last child of <html>.
    await waitFor(() => evaluate(page, 'document.documentElement.lastElementChild.tagName === "DIV"'), 'area overlay').catch(async (e) => {
      console.error('page children:', await evaluate(page, '[...document.documentElement.children].map((e) => e.tagName)'), 'badge:', await extensionError());
      throw e;
    });
    const mouse = (type, x, y, buttons) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 }, page);
    await mouse('mousePressed', 100, 100, 1);
    await mouse('mouseMoved', 200, 180, 1);
    await mouse('mouseMoved', 300, 250, 1);
    await mouse('mouseReleased', 300, 250, 0);
  };
  if (want('modes')) {
    const { viewer } = await capture('/long', 'area', drag);
    const [w, h, colors] = await sample(viewer, [[10, 10], [100 * DPR, 75 * DPR], [195 * DPR, 145 * DPR]]);
    check('area: crop size', w === Math.round(200 * DPR) && h === Math.round(150 * DPR), `${w}x${h}`);
    check('area: no overlay tint in the crop', colors.every((c) => c === BANDS[0]), colors.join(' '));
  }

  // An open modal dialog disables everything outside it, so the overlay has to
  // open above it, and the dialog has to survive.
  if (want('modes')) {
    const { viewer, page } = await capture('/modal', 'area', async (p) => {
      await waitFor(() => evaluate(p, 'document.documentElement.children.length > 2'), 'area overlay');
      const mouse = (type, x, y, buttons) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 }, p);
      await mouse('mousePressed', 400, 250, 1);
      await mouse('mouseMoved', 500, 300, 1);
      await mouse('mouseMoved', 600, 350, 1);
      await mouse('mouseReleased', 600, 350, 0);
    });
    const [w, h, colors] = await sample(viewer, [[20, 20]]);
    check('area over a modal dialog: the dialog, without overlay tint', w === 200 * DPR && h === 100 * DPR && colors[0] === BANDS[1], `${w}x${h} ${colors[0]}`);
    check('area over a modal dialog: dialog still open, overlay gone', await evaluate(page.session, 'document.querySelector("#d").matches(":modal") && document.querySelectorAll("dialog").length === 1'));
  }

  // A selection still open when another capture starts is not in the picture.
  if (want('modes')) {
    const { page, popupSession, seen } = await openPopup('/long');
    const send = (code) => evaluate(popupSession, `chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => ${code})`);
    await send("chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['src/area.js'] }).then(() => 1)");
    await overlay(page);
    await send("void chrome.runtime.sendMessage({ type: 'capture', mode: 'visible', tabId: t.id })");
    const target = await waitFor(made(seen), 'viewer');
    const viewer = await attach(target.targetId);
    await waitFor(() => evaluate(viewer, 'document.querySelector("main img")?.naturalWidth > 0'), 'image');
    const [, , colors] = await sample(viewer, [[20, 300 * DPR]]);
    check('visible: an open selection is not in the picture', colors[0] === BANDS[0], colors[0]);
    const lost = await evaluate(viewer, `import('/src/store.js').then(({ putMarks }) => putMarks('gone', [])).then(() => 'stored', () => 'refused')`);
    check('store: marks for a deleted shot are refused, not dropped in silence', lost === 'refused', lost);
  }

  // A page that deletes the overlay must not lock area capture until reload.
  if (want('modes')) {
    const { viewer } = await capture('/long', 'area', async (page) => {
      await overlay(page);
      await evaluate(page, 'document.documentElement.lastElementChild.remove()');
      const url = await evaluate(page, 'location.href');
      const tab = (await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] })).targetInfos.find((t) => t.url === url);
      const before = new Set((await targets()).map((t) => t.targetId));
      await cdp.send('Extensions.triggerAction', { id: extId, targetId: tab.targetId });
      const popup = await waitFor(async () => (await targets()).find((t) => !before.has(t.targetId) && t.url.endsWith('/src/popup.html')), 'second popup');
      const session = await attach(popup.targetId);
      await waitFor(() => evaluate(session, 'document.readyState === "complete"'), 'second popup ready');
      await evaluate(session, 'document.querySelector("[data-mode=area]").click()');
      await drag(page);
    });
    const [w, h] = await sample(viewer, []);
    check('area: works again after the page removed the overlay', w === Math.round(200 * DPR) && h === Math.round(150 * DPR), `${w}x${h}`);
  }

  // A page that will not scroll further says so instead of looking complete.
  if (want('modes')) {
    const { viewer } = await capture('/stuck', 'scroll');
    const detail = await waitFor(() => evaluate(viewer, 'document.querySelector(".meta p")?.textContent'), 'details');
    check('scroll: a stalled page is marked as stopped early', detail.includes('Stopped early'), detail);
  }

  // A mistyped group would otherwise pass without having looked at anything.
  if (!ran) throw new Error(`No checks in the group ${ONLY}`);

  // Every capture above has ended, so none may leave the popup locked.
  {
    const { popupSession } = await openPopup('/long');
    const left = await evaluate(popupSession, 'chrome.storage.session.get().then((all) => Object.keys(all).filter((k) => k.startsWith("progress:")))');
    const disabled = await evaluate(popupSession, 'document.querySelector("button[data-mode]").disabled');
    check('popup: no capture leaves progress behind', left.length === 0 && !disabled, left.join(' ') || 'none');
  }
} catch (e) {
  console.error(e);
  failures++;
} finally {
  // The profile can only be deleted once the browser has let go of it;
  // deleting straight after kill() left a profile behind on every run.
  const exited = browser.exitCode !== null || once(browser, 'exit');
  browser.kill();
  await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
  if (browser.exitCode === null && browser.signalCode === null) browser.kill('SIGKILL');
  server.close();
  tracker.close();
  await rm(EXT, { recursive: true, force: true });
  await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch((e) => console.error(`Could not delete the test profile ${profile}: ${e.message}`));
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
