import { withScale } from './png.js';
import { putShot } from './store.js';

// Runs in its own small popup window so that picking the browser window shows
// the page the user was on, not this extension page.
const status = document.querySelector('[role=status]');

// The tab the capture was started from; opening PageCensor granted access to it.
const tabId = Number(location.hash.slice(1));
// A capture running on it owns the page: preparing it again would undo that.
const free = async () => tabId && !(await chrome.storage.session.get(`progress:${tabId}`))[`progress:${tabId}`];
// Best effort: a page extensions cannot run in is captured with its bars.
const inTab = (what) => chrome.scripting.executeScript({ target: { tabId }, ...what }).catch(() => {});

function choose() {
  return new Promise((resolve) => chrome.desktopCapture.chooseDesktopMedia(['window', 'screen'], resolve));
}

// How long to wait for the screen to stop moving, such as this window's own
// minimize animation, before taking whatever is showing.
const STILL_WITHIN_MS = 2000;
const STILL_GAP_MS = 100;

// A tiny greyscale copy is enough to tell whether the picture moved.
function thumbnail(bitmap) {
  const canvas = new OffscreenCanvas(48, 27);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return Uint8Array.from({ length: data.length / 4 }, (_, i) => (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3);
}

// A clock or a blinking cursor still counts as still; an animation does not.
const still = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length < 1;

async function frameOf(stream) {
  const capture = new ImageCapture(stream.getVideoTracks()[0]);
  // The first frame of a fresh capture is often blank.
  (await capture.grabFrame()).close();
  let bitmap = await capture.grabFrame();
  let previous = thumbnail(bitmap);
  for (const until = Date.now() + STILL_WITHIN_MS; Date.now() < until;) {
    await new Promise((r) => setTimeout(r, STILL_GAP_MS));
    const next = await capture.grabFrame();
    const current = thumbnail(next);
    bitmap.close();
    bitmap = next;
    if (still(previous, current)) break;
    previous = current;
  }
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d', { alpha: false }).drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

try {
  const streamId = await choose();
  if (!streamId) {
    window.close();
  } else {
    status.textContent = 'Capturing…';
    // Out of the way so a whole-screen capture does not include this window.
    // The minimize animation outlasts this call; frameOf waits for it to end.
    const self = await chrome.windows.getCurrent();
    await chrome.windows.update(self.id, { state: 'minimized' });
    // Before that, the picture could hold still with this window on it.
    if (document.visibilityState !== 'hidden') {
      await Promise.race([
        new Promise((r) => document.addEventListener('visibilitychange', r, { once: true })),
        new Promise((r) => setTimeout(r, 1000)),
      ]);
    }
    const mine = await free();
    if (mine) await inTab({ files: ['src/page.js'] });
    let stream;
    let canvas;
    try {
      if (mine) await inTab({ func: () => globalThis.__pagesnap?.bare({ windows: true }) });
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: streamId, maxWidth: 16384, maxHeight: 16384 } },
      });
      canvas = await frameOf(stream);
    } finally {
      for (const track of stream?.getTracks() ?? []) track.stop();
      if (mine) await inTab({ func: () => globalThis.__pagesnap?.restore() });
    }
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    const scale = devicePixelRatio;
    const id = await putShot(withScale(blob, scale), { mode: 'window', scale, width: canvas.width, height: canvas.height, title: '', url: '' });
    const target = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
    // With no normal window left, a new one holds the viewer.
    if (target) await chrome.tabs.create({ url: `src/viewer.html#${id}`, windowId: target.id });
    else await chrome.windows.create({ url: `src/viewer.html#${id}` });
    window.close();
  }
} catch (e) {
  console.error(e);
  // Permission errors from getUserMedia are the Screen Recording case.
  const permission = e?.name === 'NotAllowedError' || e?.name === 'NotReadableError';
  status.textContent = permission
    ? 'Capture failed: on macOS, allow the browser under System Settings > Privacy & Security > Screen Recording, then try again.'
    : `Capture failed: ${e.message}`;
  const self = await chrome.windows.getCurrent();
  await chrome.windows.update(self.id, { state: 'normal', focused: true });
}
