import { explain } from './errors.js';
import { pngSize, profileOf, withProfile, withScale } from './png.js';
import { armArea, PRUNE_ALARM, pruneShots, putShot, takeArea } from './store.js';

// captureVisibleTab is limited to 2 calls per second per extension.
const CAPTURE_GAP_MS = 550;
// Chromium refuses canvases past 32767 px on a side or 268M px in area.
const MAX_SIDE = 32767;
const MAX_AREA = 16384 * 16384;
// Page.captureScreenshot repeats content past this many output pixels on
// either side, so larger full-page shots are taken in tiles.
const MAX_TILE = 16384;
const MAX_FRAMES = 200;
// Bounds on the lazy-load pass before a full-page render.
const WARM_STEPS = 60;
const WARM_SETTLE_MS = 3000;
// The debugging bar resizes the viewport about 150 ms after attach on Linux;
// the wait covers a slow machine. It is spent in full when the bar is already
// up from a capture a moment ago.
const BAR_WAIT_MS = 1000;
const BAR_POLL_MS = 50;
const MODES = ['visible', 'full', 'scroll', 'area', 'window'];
const PINCHED = 'Pinch the page back to its normal size, then capture again.';
const EXTENSION_ORIGIN = chrome.runtime.getURL('');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Two captures on one tab would scroll it against each other.
const busy = new Set();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  // Capture requests come only from the extension's own popup; a content
  // script, which shares a process with the web page, cannot start one.
  if (msg?.type === 'capture' && !sender.tab && sender.url?.startsWith(EXTENSION_ORIGIN)) {
    run(msg.mode, msg.tabId).then(() => sendResponse({ ok: true }), (e) => sendResponse({ error: fail(e) }));
    return true;
  }
  if (msg?.type === 'area-selected' && sender.tab && sender.frameId === 0) {
    captureArea(sender.tab, msg.rect, msg.viewportWidth).catch(fail);
    // Answer so the sender's promise settles instead of rejecting on a closed port.
    sendResponse({});
  }
});

chrome.commands.onCommand.addListener((command, tab) => {
  run(command, tab?.id).catch(fail);
});

// Shots expire on time even if PageCensor is never opened again. A browser may
// drop alarms when it restarts, so a start prunes and sets the next one too.
const prune = () => pruneShots().catch((e) => console.error('PageCensor: could not delete old screenshots', e));
chrome.alarms.onAlarm.addListener(({ name }) => { if (name === PRUNE_ALARM) return prune(); });
chrome.runtime.onStartup.addListener(prune);
chrome.runtime.onInstalled.addListener(prune);

// The popup is usually closed by the time a capture fails, so the error also
// goes on the toolbar badge where the user can still see it.
function fail(e) {
  const message = explain(e);
  console.error('PageCensor:', e);
  chrome.action.setBadgeBackgroundColor({ color: '#c62828' });
  chrome.action.setBadgeText({ text: '!' });
  chrome.action.setTitle({ title: `PageCensor: ${message}` });
  return message;
}

function clearError() {
  chrome.action.setBadgeText({ text: '' });
  chrome.action.setTitle({ title: 'PageCensor' });
}

async function run(mode, tabId) {
  if (!MODES.includes(mode)) throw new Error(`Unknown capture mode: ${mode}`);
  clearError();
  if (mode === 'window') {
    await chrome.windows.create({ url: `src/window.html#${tabId ?? ''}`, type: 'popup', width: 440, height: 300 });
    return;
  }
  const tab = await chrome.tabs.get(tabId);
  if (busy.has(tab.id)) throw new Error('A capture is already running on this tab.');
  if (mode === 'area') {
    await armArea(tab.id);
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/area.js'] });
    return;
  }
  busy.add(tab.id);
  try {
    tab.scale = await displayScale(tab);
    await { visible: captureVisible, full: captureFull, scroll: captureScroll }[mode](tab);
  } finally {
    busy.delete(tab.id);
    await endProgress(tab);
  }
}

// A worker that died mid-capture could not clear what it was showing.
const started = Date.now();
chrome.storage.session.get(null).then(async (all) => {
  const left = Object.keys(all).filter((key) => key.startsWith('progress:') && all[key].at < started);
  if (!left.length) return;
  await chrome.storage.session.remove(left);
  for (const key of left) await chrome.action.setBadgeText({ tabId: Number(key.slice(9)), text: null }).catch(() => {}); // best effort: the tab may have closed
}).catch((e) => console.error('PageCensor: could not clear old progress', e));

// Cancel on the browser's debugging bar. It only arrives as an event; the
// command under way just fails, like any other.
const cancelled = new Set();
chrome.debugger.onDetach.addListener(({ tabId }, reason) => { if (reason === 'canceled_by_user') cancelled.add(tabId); });

// Progress lives in session storage, so a popup opened mid-capture picks it
// up, and on the tab's badge, which shows it when no popup is open. `value`
// is 0..1, or null while the length of a step is unknown.
const PROGRESS_STEP_MS = 150;
const lastProgress = new Map();

async function progress(tab, label, value = null) {
  const now = Date.now();
  // Badge and storage writes are cheap but not free; a few per second is plenty.
  if (value !== null && value < 1 && now - (lastProgress.get(tab.id) ?? 0) < PROGRESS_STEP_MS) return;
  lastProgress.set(tab.id, now);
  await chrome.storage.session.set({ [`progress:${tab.id}`]: { label, value, at: now } });
  // The tab may close while its finished picture is still being saved.
  await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#1c1c1e' }).catch(() => {});
  await chrome.action.setBadgeText({ tabId: tab.id, text: value === null ? '…' : `${Math.round(value * 100)}%` }).catch(() => {});
}

async function endProgress(tab) {
  lastProgress.delete(tab.id);
  await chrome.storage.session.remove(`progress:${tab.id}`);
  // null hands the badge back to the global one, which carries any error.
  await chrome.action.setBadgeText({ tabId: tab.id, text: null }).catch(() => {}); // best effort: the tab may have closed
}

// captureVisibleTab grabs whatever tab is showing in the window, so every grab
// is bracketed by a check that it is still the tab being captured.
async function ensureShowing(tab) {
  const now = await chrome.tabs.get(tab.id).catch(() => null);
  if (!now || !now.active || now.windowId !== tab.windowId) {
    throw new Error('Capture stopped: the tab was switched or closed.');
  }
}

// The quota is per extension, not per capture, so every grab shares one clock.
let lastGrab = 0;

async function grabBlob(tab) {
  for (let attempt = 1; ; attempt++) {
    // Taken before waiting, so captures in two windows get a turn each.
    const turn = Math.max(Date.now(), lastGrab + CAPTURE_GAP_MS);
    lastGrab = turn;
    await sleep(turn - Date.now());
    await ensureShowing(tab);
    try {
      const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      await ensureShowing(tab);
      return (await fetch(url)).blob();
    } catch (e) {
      // A restarted worker has lost the clock above; one wait covers that.
      if (attempt > 1 || !/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/.test(e.message)) throw e;
      await sleep(1000);
    }
  }
}

async function grab(tab) {
  return createImageBitmap(await grabBlob(tab));
}

// The same pixels cut to size and in sRGB, the one colour space every app
// reads alike, whatever display they came from.
async function redraw(blob, w, h) {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    return await encode(canvas);
  } finally {
    bitmap.close();
  }
}

// Image pixels per point on the tab's display: browser zoom is the page's own.
// Asked before capturing, as the tab may be gone by the time it is saved. Null
// for a page extensions cannot run in.
async function displayScale(tab) {
  try {
    return await inPage(tab.id, () => devicePixelRatio) / await chrome.tabs.getZoom(tab.id);
  } catch {
    return null;
  }
}

// `fitted` is how far the picture was scaled down to be possible at all.
async function save(tab, mode, { blob, width, height, note = '', fitted = 1 }) {
  await progress(tab, 'Saving');
  // Where extensions cannot run only Visible area works, and it is as wide as
  // the tab.
  const scale = (tab.scale ?? (mode === 'visible' && tab.width ? width / tab.width : 1)) * fitted;
  if (fitted < 1) note = [`Scaled to ${Math.round(fitted * 100)}%: the page is larger than the biggest image the browser can make.`, note].filter(Boolean).join(' ');
  const id = await putShot(withScale(blob, scale), { mode, scale, width, height, note, title: tab.title || '', url: tab.url || '' });
  const url = `src/viewer.html#${id}`;
  // Beside the page, or anywhere if that tab or window has closed since.
  await chrome.tabs.create({ url, index: tab.index + 1, openerTabId: tab.id, windowId: tab.windowId }).catch(() => chrome.tabs.create({ url }));
}

function fit(width, height) {
  return Math.min(1, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_AREA / (width * height)));
}

async function encode(canvas) {
  return canvas.convertToBlob({ type: 'image/png' });
}

// One grab with the page's scrollbars out of the picture. `view` is null where
// extensions cannot run, such as browser pages; those are taken as they are.
async function grabBare(tab) {
  let view = null;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/page.js'] });
    view = await inPage(tab.id, () => globalThis.__pagesnap.bare());
  } catch (e) {
    console.info('PageCensor: capturing without preparing the page', e);
  }
  try {
    return { blob: await grabBlob(tab), view };
  } finally {
    if (view) await inPage(tab.id, () => globalThis.__pagesnap.restore()).catch(() => {}); // best effort: page.js restores itself on a timer too
  }
}

async function captureVisible(tab) {
  const { blob, view } = await grabBare(tab);
  const [width, height] = await pngSize(blob);
  // A pinched page has no window scrollbar in view to cut off.
  const barless = !view || view.pinch > 1.01 || (view.width >= view.viewportWidth && view.height >= view.viewportHeight);
  if (barless) return save(tab, 'visible', { blob: await profileOf(blob) ? await redraw(blob, width, height) : blob, width, height });
  const ratio = width / view.viewportWidth;
  // simplified: assumes the window's bar is on the right, as stitching does too;
  // a browser running in a right-to-left language puts it on the left.
  const w = Math.min(width, Math.round(view.width * ratio));
  const h = Math.min(height, Math.round(view.height * ratio));
  await save(tab, 'visible', { blob: await redraw(blob, w, h), width: w, height: h });
}

async function captureArea(tab, rect, viewportWidth) {
  // Only a selection the user armed from the popup or a shortcut counts.
  if (!(await takeArea(tab.id))) return;
  const numbers = [rect?.x, rect?.y, rect?.w, rect?.h, viewportWidth];
  if (!numbers.every(Number.isFinite) || viewportWidth <= 0 || rect.w < 1 || rect.h < 1) return;
  if (busy.has(tab.id)) throw new Error('A capture is already running on this tab.');
  clearError();
  busy.add(tab.id);
  let bitmap;
  try {
    tab.scale = await displayScale(tab);
    const { blob, view } = await grabBare(tab);
    // The selection is in the page's measure, the picture in the magnified one.
    if (view?.pinch > 1.01) throw new Error(PINCHED);
    bitmap = await createImageBitmap(blob);
    const ratio = bitmap.width / viewportWidth;
    const sx = Math.min(Math.max(0, Math.round(rect.x * ratio)), bitmap.width - 1);
    const sy = Math.min(Math.max(0, Math.round(rect.y * ratio)), bitmap.height - 1);
    const w = Math.max(1, Math.min(Math.round(rect.w * ratio), bitmap.width - sx));
    const h = Math.max(1, Math.min(Math.round(rect.h * ratio), bitmap.height - sy));
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext('2d').drawImage(bitmap, sx, sy, w, h, 0, 0, w, h);
    await save(tab, 'area', { blob: await encode(canvas), width: w, height: h });
  } finally {
    bitmap?.close();
    busy.delete(tab.id);
    await endProgress(tab);
  }
}

async function inPage(tabId, func, args = []) {
  const [result] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return result.result;
}

// Full page renders the whole document through the DevTools protocol, the
// same path as DevTools' "Capture full size screenshot". Page measurements
// come from the extension's isolated world, never from page script. When the
// real scroller is an inner pane, that pane is stitched from DevTools frames,
// which have no rate limit. Both fall back to captureVisibleTab frames when
// another debugger holds the tab or the render fails.
async function captureFull(tab) {
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/page.js'] });
  const probe = await inPage(tab.id, () => globalThis.__pagesnap.probe());
  const target = { tabId: tab.id };
  cancelled.delete(tab.id);
  let shot = null;
  let attached = false;
  try {
    const height = await inPage(tab.id, () => visualViewport.height);
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    const { os } = await chrome.runtime.getPlatformInfo();
    const barBy = Date.now() + (os === 'mac' ? 0 : BAR_WAIT_MS);
    const send = (method, params) => chrome.debugger.sendCommand(target, method, params);
    // The lazy-load pass runs while the debugging bar settles, so a long page
    // does not wait for the two in turn.
    const loaded = probe.inner || await warm(tab, await heedsScroll(send));
    await waitForDebugBar(send, height, barBy);
    if (probe.inner) {
      shot = await stitch(tab, async () => createImageBitmap(await screenshot(send, { optimizeForSpeed: true })));
    } else {
      await progress(tab, 'Capturing', 0.5);
      shot = await renderFull(
        send,
        probe,
        await chrome.tabs.getZoom(tab.id),
        (done) => progress(tab, 'Capturing', 0.5 + done * 0.45),
      );
      if (!loaded) shot.note = 'Very long page: images near the end may not have loaded.';
    }
  } catch (e) {
    // The event that says so can land just after the failure it causes.
    if (attached) await sleep(50);
    if (cancelled.delete(tab.id)) throw new Error('Capture cancelled.');
    // The scroll capture below still gets the page.
    console.warn('PageCensor: full-page render failed, falling back to scrolling capture', e);
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => {}); // best effort: the tab may have closed
    await inPage(tab.id, () => globalThis.__pagesnap.restore()).catch(() => {}); // best effort: page.js restores itself on a timer too
  }
  if (!shot) return captureScroll(tab);
  // The debugger renders whatever the tab shows now; a page that navigated
  // elsewhere mid-capture is not the one the user chose.
  const origin = (url) => { try { return new URL(url).origin; } catch { return null; } };
  const now = await chrome.tabs.get(tab.id).catch(() => tab); // closed since: the picture was already taken
  if (origin(now.url) !== origin(tab.url)) throw new Error('Capture stopped: the page navigated away.');
  await save(tab, 'full', shot);
}

async function screenshot(send, params) {
  const { data } = await send('Page.captureScreenshot', { format: 'png', ...params });
  return (await fetch(`data:image/png;base64,${data}`)).blob();
}

// Scrolls down the page once so lazy images load, then back to the top.
// Counts as the first half of the progress bar. Says whether it got to the end.
async function warm(tab, pause) {
  let y = 0;
  let done = false;
  for (let step = 0; step < WARM_STEPS; step++) {
    const pos = await inPage(tab.id, (to, ms) => globalThis.__pagesnap.peek(to, ms), [y, pause]);
    if (!pos.visible) throw new Error('Capture stopped: the tab was hidden.');
    const end = pos.top + pos.clientHeight >= pos.scrollHeight - 1;
    await progress(tab, 'Loading the whole page', Math.min(1, (pos.top + pos.clientHeight) / pos.scrollHeight) * 0.5);
    // Offsets snap to device pixels, so at fractional ratios the page lands a
    // fraction short of the requested position; only a real stall ends it.
    done = end || pos.top < y - 1;
    if (done) break;
    y = pos.top + pos.clientHeight;
  }
  await inPage(tab.id, (ms) => globalThis.__pagesnap.settle(ms), [WARM_SETTLE_MS]);
  return done;
}

// Whether the page itself listens for scrolling. If it does not, only the
// browser and its observers load things on the way down, and they need no pause.
async function heedsScroll(send) {
  try {
    for (const expression of ['window', 'document']) {
      const { result } = await send('Runtime.evaluate', { expression });
      const { listeners } = await send('DOMDebugger.getEventListeners', { objectId: result.objectId, depth: 3 });
      if (listeners.some(({ type }) => /^(scroll|scrollend|wheel)$/.test(type))) return true;
    }
    return false;
  } catch (e) {
    console.info('PageCensor: could not tell if the page listens for scrolling, so taking it slowly', e);
    return true;
  }
}

// Attaching shows the browser's "started debugging" bar, which shrinks the
// viewport. On macOS that has happened by the time attach returns; on Linux
// it lands a moment later, and a render begun before it holds the resize off
// and comes back as the old viewport repeated down the whole page. The
// viewport still reads its old size afterwards, so the render cannot be
// checked after the fact; it has to start after the resize. `before` is the
// height measured before attaching, `end` when to stop waiting.
async function waitForDebugBar(send, before, end) {
  for (;;) {
    const { cssVisualViewport: v } = await send('Page.getLayoutMetrics');
    if (Math.round(v.clientHeight) !== Math.round(before) || Date.now() >= end) return;
    await sleep(BAR_POLL_MS);
  }
}

async function renderFull(send, { dpr, wide }, zoom, onProgress) {
  if (!(dpr > 0 && dpr <= 16)) throw new Error(`Unexpected device pixel ratio ${dpr}`);
  const { cssContentSize: css } = await send('Page.getLayoutMetrics');
  const width = Math.max(1, Math.ceil(css.width));
  const height = Math.max(1, Math.ceil(css.height));
  const scale = fit(width * dpr, height * dpr);
  const ratio = dpr * scale;
  const tile = Math.max(1, Math.floor(MAX_TILE / ratio));
  const render = (x, y, w, h, params) => screenshot(send, {
    captureBeyondViewport: true,
    // The clip is in unzoomed pixels, while every size here is in the page's
    // own, which browser zoom enlarges.
    clip: { x: x * zoom, y: y * zoom, width: w * zoom, height: h * zoom, scale },
    ...params,
  });
  // A render cut to a fraction of a pixel comes back in the display's colours
  // without saying so. One of whole pixels always says, so it lends its profile.
  let lent;
  const shoot = async (...args) => {
    const blob = await render(...args);
    if (await profileOf(blob)) return blob;
    lent ??= await profileOf(await screenshot(send, { optimizeForSpeed: true, clip: { x: 0, y: 0, width: 16, height: 16, scale: 1 } })) ?? false;
    return lent ? withProfile(blob, lent) : blob;
  };

  if (width <= tile && height <= tile) {
    // A wide-gamut display tags the render with its profile, so it is encoded
    // again in sRGB below and its own size does not matter.
    const blob = await shoot(0, 0, width, height, { optimizeForSpeed: wide });
    const [w, h] = await pngSize(blob);
    return { blob: wide || await profileOf(blob) ? await redraw(blob, w, h) : blob, width: w, height: h, fitted: scale };
  }
  const canvas = new OffscreenCanvas(Math.round(width * ratio), Math.round(height * ratio));
  const ctx = canvas.getContext('2d');
  const total = Math.ceil(width / tile) * Math.ceil(height / tile);
  let done = 0;
  for (let y = 0; y < height; y += tile) {
    for (let x = 0; x < width; x += tile) {
      await onProgress(done++ / total);
      // Tiles are encoded again below, so their own size does not matter.
      const bitmap = await createImageBitmap(await shoot(x, y, Math.min(tile, width - x), Math.min(tile, height - y), { optimizeForSpeed: true }));
      try {
        ctx.drawImage(bitmap, Math.round(x * ratio), Math.round(y * ratio));
      } finally {
        bitmap.close();
      }
    }
  }
  return { blob: await encode(canvas), width: canvas.width, height: canvas.height, fitted: scale };
}

async function captureScroll(tab) {
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/page.js'] });
  const shot = await stitch(tab, () => grab(tab));
  await save(tab, 'scroll', shot);
}

// Scrolls the page or its main pane and joins the frames `shoot` returns.
// Frames are drawn as they arrive so only one full-size bitmap is alive at a
// time; the canvas grows if lazy content makes the page longer.
async function stitch(tab, shoot) {
  const info = await inPage(tab.id, () => globalThis.__pagesnap.prepare());
  let canvas;
  let ctx;
  let ratio;
  let k;
  let scale;
  let cap;
  let bottom = 0;
  let cut = false;
  let stalled = false;
  try {
    // Frames show only the magnified part, and only the user can undo a pinch.
    if (info.pinch > 1.01) throw new Error(PINCHED);
    let y = 0;
    let lastTop = -1;
    for (let frames = 0; ; frames++) {
      if (frames === MAX_FRAMES) {
        cut = true;
        break;
      }
      const pos = await inPage(tab.id, (to) => globalThis.__pagesnap.scrollTo(to), [y]);
      if (!pos.visible) throw new Error('Capture stopped: the tab was hidden.');
      if (pos.top <= lastTop) {
        stalled = true;
        break;
      }
      lastTop = pos.top;
      const bitmap = await shoot();
      try {
        const { region } = pos;
        if (!canvas) {
          ratio = bitmap.width / info.viewportWidth;
          scale = fit(info.region.w * ratio, info.scrollHeight * ratio);
          k = ratio * scale;
          const width = Math.max(1, Math.round(info.region.w * k));
          cap = Math.min(MAX_SIDE, Math.floor(MAX_AREA / width));
          canvas = new OffscreenCanvas(width, Math.max(1, Math.min(cap, Math.round(info.scrollHeight * k))));
          ctx = canvas.getContext('2d');
        }
        const atEnd = pos.top + pos.clientHeight >= pos.scrollHeight - 1;
        // Stitching works in device pixels: scroll offsets snap to them, so a
        // frame copies 1:1 into place, with no resampling that would blur the
        // rows where frames meet. Only a page past the canvas limit is scaled.
        const sx = Math.round(region.x * ratio);
        const sy = Math.round(region.y * ratio);
        const sw = Math.round((region.x + region.w) * ratio) - sx;
        const sh = Math.round((region.y + region.h) * ratio) - sy;
        // The last frame is pinned to the true bottom, because the final
        // offset is clamped and snapped rather than where it was asked to be.
        const top = atEnd ? Math.round(pos.scrollHeight * ratio) - sh : Math.round(pos.top * ratio);
        const y0 = Math.round(top * scale);
        const y1 = Math.round((top + sh) * scale);
        if (y1 > cap) cut = true;
        if (y1 > canvas.height) {
          // Pages that keep loading more grow on every frame; growing by half
          // again bounds the number of full-canvas copies.
          const grown = new OffscreenCanvas(canvas.width, Math.min(cap, Math.max(y1, Math.round(pos.scrollHeight * k), Math.round(canvas.height * 1.5))));
          grown.getContext('2d').drawImage(canvas, 0, 0);
          canvas = grown;
          ctx = canvas.getContext('2d');
        }
        ctx.drawImage(bitmap, sx, sy, sw, sh, 0, y0, canvas.width, y1 - y0);
        bottom = Math.min(y1, cap);
        await progress(tab, 'Capturing', Math.min(0.95, (pos.top + region.h) / pos.scrollHeight));
        if (cut || atEnd) break;
        // One CSS pixel of overlap: at fractional ratios the next offset can
        // snap just past this frame's bottom and leave a gap row.
        y = pos.top + region.h - 1;
      } finally {
        bitmap.close();
      }
    }
  } finally {
    await inPage(tab.id, () => globalThis.__pagesnap.restore()).catch(() => {}); // best effort: page.js restores itself on a timer too
  }
  if (!canvas) throw new Error('Nothing was captured.');
  if (bottom < canvas.height) {
    // The page got shorter while scrolling, or the canvas grew ahead of it.
    const trimmed = new OffscreenCanvas(canvas.width, bottom);
    trimmed.getContext('2d').drawImage(canvas, 0, 0);
    canvas = trimmed;
  }
  const note = cut ? 'Cut off: the page is longer than the largest image the browser can make.'
    : stalled ? 'Stopped early: the page would not scroll any further.' : '';
  return { blob: await encode(canvas), width: canvas.width, height: canvas.height, note, fitted: scale };
}
