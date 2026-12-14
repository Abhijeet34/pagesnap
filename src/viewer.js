import { fileName, siteOf } from '../share/name.js';
import { arrowKeys } from './menu.js';
import { setupMarkup } from './markup.js';
import { jpegWithScale } from './png.js';
import { setupShare } from './share-ui.js';
import { getShot } from './store.js';

const MODES = { full: 'Full page', scroll: 'Full page', visible: 'Visible area', area: 'Selected area', window: 'Window or screen' };
// The same modes as they appear in file names.
const KINDS = { full: 'full-page', scroll: 'full-page', visible: 'visible-area', area: 'selected-area', window: 'window' };

const heading = document.querySelector('.meta h1');
const detail = document.querySelector('.meta p');
const stage = document.querySelector('.stage');
const img = stage.querySelector('img');
const actions = document.querySelector('.actions');

// The markup names the Mac keys; everywhere else it is Ctrl.
if (!/mac/i.test(navigator.userAgentData.platform)) {
  for (const el of document.querySelectorAll('[title*="⌘"]')) el.title = el.title.replace('⌘', 'Ctrl+');
  document.querySelector('.menu .keys').textContent = 'Ctrl+S';
}

const shot = await getShot(location.hash.slice(1));

if (!shot) {
  actions.hidden = true;
  heading.textContent = 'Screenshot not found';
  img.replaceWith(Object.assign(document.createElement('p'), {
    className: 'empty',
    textContent: 'Screenshots are kept for 24 hours. Take a new one from the toolbar.',
  }));
} else {
  const named = (ext) => fileName({ at: shot.created, site: siteOf(shot.url), kind: KINDS[shot.mode], ext });
  document.title = shot.title || MODES[shot.mode];
  heading.textContent = shot.title || MODES[shot.mode];
  detail.replaceChildren(...[
    MODES[shot.mode],
    `${shot.width} × ${shot.height}`,
    shot.blob.size < 1048576 ? `${Math.max(1, Math.round(shot.blob.size / 1024))} KB` : `${(shot.blob.size / 1048576).toFixed(1)} MB`,
    shot.note,
  ].filter(Boolean).map((text) => Object.assign(document.createElement('span'), { textContent: text })));
  img.alt = `${MODES[shot.mode]} screenshot of ${shot.title || shot.url || 'the page'}`;

  // One image pixel per device pixel at 100%: the CSS width is the pixel
  // width divided by the display's ratio, which also keeps Fit from ever
  // enlarging a small capture past its real size.
  const zoom = document.querySelector('.zoom');
  const size = () => { img.style.width = `${shot.width / devicePixelRatio}px`; };
  const watchRatio = () => {
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => { size(); watchRatio(); }, { once: true });
  };
  size();
  watchRatio();
  const setActual = (on) => {
    stage.classList.toggle('actual', on);
    for (const button of zoom.children) button.setAttribute('aria-pressed', String((button.dataset.zoom === 'actual') === on));
  };
  zoom.addEventListener('click', (e) => { if (e.target.dataset.zoom) setActual(e.target.dataset.zoom === 'actual'); });
  img.addEventListener('click', () => setActual(!stage.classList.contains('actual')));

  const flash = (button, text) => {
    const span = button.querySelector('span');
    // Kept once: a second press would take "Copied" for the label.
    button.dataset.label ??= span.textContent;
    span.textContent = text;
    clearTimeout(button.flashing);
    button.flashing = setTimeout(() => { span.textContent = button.dataset.label; }, 1500);
  };

  const save = (blob, ext) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = named(ext);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  const current = setupMarkup(shot, img);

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
  const saveAs = async (format) => {
    try {
      save(...(format === 'jpeg' ? [await toJpeg(), 'jpg'] : [await current(), 'png']));
    } catch (e) {
      console.error(e);
      flash(download, 'Failed');
    }
  };
  download.addEventListener('click', () => saveAs('png'));
  menu.addEventListener('click', (e) => {
    const format = e.target.closest('button')?.dataset.format;
    if (!format) return;
    menu.hidePopover();
    saveAs(format);
  });

  const copy = document.querySelector('.copy');
  const copyImage = async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': current() })]);
      flash(copy, 'Copied');
    } catch (e) {
      console.error(e);
      flash(copy, 'Copy failed');
    }
  };
  copy.addEventListener('click', copyImage);

  addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    // Inside the share dialog the keys keep their usual meaning, so the link
    // field copies its text.
    if (e.target.closest?.('dialog, input:not([type="range"])')) return;
    const key = e.key.toLowerCase();
    if (key === 's') {
      e.preventDefault();
      saveAs('png');
    } else if (key === 'c' && !getSelection()?.toString()) {
      e.preventDefault();
      copyImage();
    }
  });
  setupShare(current);
}
