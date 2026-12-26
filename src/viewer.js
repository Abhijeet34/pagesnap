import { fileName, siteOf } from '../share/name.js';
import { arrowKeys } from './menu.js';
import { setupMarkup } from './markup.js';
import { pdfOf } from './pdf.js';
import { jpegWithScale } from './png.js';
import { setupShare } from './share-ui.js';
import { getShot, putMarks } from './store.js';

const MODES = { full: 'Full page', scroll: 'Full page', visible: 'Visible area', area: 'Selected area', window: 'Window or screen' };
// The same modes as they appear in file names.
const KINDS = { full: 'full-page', scroll: 'full-page', visible: 'visible-area', area: 'selected-area', window: 'window' };

const heading = document.querySelector('.meta h1');
const detail = document.querySelector('.meta .detail');
const stage = document.querySelector('.stage');
const img = stage.querySelector('img');
const actions = document.querySelector('.actions');

// The markup names the Mac keys; everywhere else it is Ctrl.
if (!/mac/i.test(navigator.userAgentData.platform)) {
  for (const el of document.querySelectorAll('[title*="⌘"]')) el.title = el.title.replace('⌘', 'Ctrl+');
  document.querySelector('.menu .keys').textContent = 'Ctrl+S';
}

const id = location.hash.slice(1);
const shot = await getShot(id);

if (!shot) {
  actions.hidden = true;
  heading.textContent = 'Screenshot not found';
  img.replaceWith(Object.assign(document.createElement('p'), {
    className: 'empty',
    textContent: 'Screenshots are kept for 24 hours, and only the last 20. Take a new one from the toolbar.',
  }));
} else {
  const named = (ext) => fileName({ at: shot.created, site: siteOf(shot.url), kind: KINDS[shot.mode], ext });
  document.title = shot.title || MODES[shot.mode];
  heading.textContent = shot.title || MODES[shot.mode];
  let { width } = shot;
  // While marking up, the file's size is not known yet.
  const describe = ({ width: w, height, bytes }) => detail.replaceChildren(...[
    MODES[shot.mode],
    `${w} × ${height}`,
    bytes && (bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`),
    shot.note,
  ].filter(Boolean).map((text) => Object.assign(document.createElement('span'), { textContent: text })));
  img.alt = `${MODES[shot.mode]} screenshot of ${shot.title || shot.url || 'the page'}`;

  // One image pixel per device pixel at 100%: the CSS width is the pixel
  // width divided by the display's ratio, which also keeps Fit from ever
  // enlarging a small capture past its real size.
  const zoom = document.querySelector('.zoom');
  const size = () => {
    img.style.width = `${width / devicePixelRatio}px`;
    // With the whole width in view already, both sizes are the same picture.
    const same = width / devicePixelRatio <= stage.getBoundingClientRect().width + 0.5;
    zoom.hidden = same;
    stage.classList.toggle('same', same);
  };
  const watchRatio = () => {
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => { size(); watchRatio(); }, { once: true });
  };
  new ResizeObserver(size).observe(stage);
  watchRatio();
  // What is at `x`, `y` in the window stays there.
  const setActual = (on, x = innerWidth / 2, y = innerHeight / 2) => {
    const before = img.getBoundingClientRect();
    stage.classList.toggle('actual', on);
    const after = img.getBoundingClientRect();
    const grown = after.width / before.width;
    scrollBy(after.left - x + (x - before.left) * grown, after.top - y + (y - before.top) * grown);
    for (const button of zoom.children) button.setAttribute('aria-pressed', String((button.dataset.zoom === 'actual') === on));
  };
  zoom.addEventListener('click', (e) => { if (e.target.dataset.zoom) setActual(e.target.dataset.zoom === 'actual'); });
  img.addEventListener('click', (e) => { if (!zoom.hidden) setActual(!stage.classList.contains('actual'), e.clientX, e.clientY); });

  // What just happened, at any window width and to screen readers too.
  const said = document.querySelector('.said');
  let fading;
  const say = (text, { error = false, stay = false } = {}) => {
    clearTimeout(fading);
    said.textContent = text;
    said.classList.toggle('error', error);
    if (text && !stay) fading = setTimeout(() => say(''), error ? 6000 : 2000);
  };
  const during = async (text, job) => {
    const slow = setTimeout(() => say(text, { stay: true }), 300);
    try {
      return await job();
    } finally {
      clearTimeout(slow);
      if (said.textContent === text) say('');
    }
  };
  // One at a time, or two exports of a large capture would double the memory.
  // A press meanwhile waits its turn, as the picture may have been edited since.
  const waiting = new Map();
  let working = false;
  const work = async (name, job, says) => {
    if (working) {
      waiting.set(name, [job, says]);
      return;
    }
    working = true;
    const { doing, done, failed } = says;
    const slow = setTimeout(() => say(doing, { stay: true }), 300);
    try {
      await job();
      // Not of one that is about to be done again.
      if (waiting.has(name)) say(doing, { stay: true });
      else if (done || said.textContent === doing) say(done ?? '');
    } catch (e) {
      console.error(e);
      say(failed, { error: true });
    } finally {
      clearTimeout(slow);
      working = false;
    }
    const [following] = waiting;
    if (!following) return;
    waiting.delete(following[0]);
    work(following[0], ...following[1]);
  };

  // Marks are stored as they are made, one write at a time, the last one winning.
  // Other tabs of the same shot take them over, or they would show what was
  // just redacted here, and later store their own older marks over these.
  const tabs = new BroadcastChannel(`marks:${id}`);
  let next = null;
  let storing = false;
  const keep = async (marks) => {
    next = marks;
    if (storing) return;
    storing = true;
    while (next) {
      const list = next;
      next = null;
      try {
        await putMarks(id, list);
        tabs.postMessage(list);
      } catch (e) {
        console.error(e);
        say('These edits could not be stored, so a reload will lose them.', { error: true });
      }
    }
    storing = false;
  };

  const save = (blob, ext) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = named(ext);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  const { current, replace } = setupMarkup(shot, img, (picture) => {
    describe(picture);
    // The whole capture stays on show until a crop is done.
    if (picture.drafting) return;
    ({ width } = picture);
    size();
  }, keep, during);

  tabs.onmessage = ({ data }) => replace(data);

  // Both formats keep every pixel of the capture; JPG only trades exactness
  // of colour for a smaller file.
  const toJpeg = async () => {
    const bitmap = await createImageBitmap(await current());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    // JPEG has no alpha; transparent pixels would otherwise turn black.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return jpegWithScale(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 }), shot.scale ?? 1);
  };

  const download = document.querySelector('.download');
  const menu = document.querySelector('#formats');
  arrowKeys(menu);
  // Opened from the keyboard or not, the arrows and Enter work at once.
  menu.addEventListener('toggle', (e) => { if (e.newState === 'open') menu.querySelector('button').focus(); });
  const FORMATS = {
    png: async () => save(await current(), 'png'),
    jpeg: async () => save(await toJpeg(), 'jpg'),
    pdf: async () => save(await pdfOf(await current(), shot.scale ?? 1), 'pdf'),
  };
  const saveAs = (format) => {
    const name = format === 'jpeg' ? 'JPG' : format.toUpperCase();
    return work(format, FORMATS[format], { doing: `Preparing the ${name}…`, failed: format === 'png' ? 'Could not make the PNG. Reload this tab and try again.' : `Could not make the ${name}. Try PNG.` });
  };
  download.addEventListener('click', () => saveAs('png'));
  menu.addEventListener('click', (e) => {
    const format = e.target.closest('button')?.dataset.format;
    if (!format) return;
    menu.hidePopover();
    saveAs(format);
  });

  const copy = document.querySelector('.copy');
  const copyImage = () => work(
    'copy',
    () => navigator.clipboard.write([new ClipboardItem({ 'image/png': current() })]),
    { doing: 'Copying…', done: 'Copied', failed: 'Could not copy. Download it instead.' },
  );
  copy.addEventListener('click', copyImage);

  addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    // Inside the share dialog the keys keep their usual meaning, so the link
    // field copies its text.
    if (e.target.closest?.('dialog')) return;
    const key = e.key.toLowerCase();
    if (key === 's') {
      // Also while held down, or the browser's own Save opens.
      e.preventDefault();
      if (!e.repeat) saveAs('png');
    } else if (key === 'c' && !getSelection()?.toString() && !e.target.matches?.('input:not([type="range"])')) {
      e.preventDefault();
      if (!e.repeat) copyImage();
    }
  });
  setupShare(current, say);
}
