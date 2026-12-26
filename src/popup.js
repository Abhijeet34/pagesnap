import { paintCover } from '../share/cover.js';
import { clearError, explain } from './errors.js';
import { arrowKeys } from './menu.js';
import { armArea } from './store.js';

const status = document.querySelector('.status');
const buttons = document.querySelectorAll('button[data-mode]');
const panel = document.querySelector('.progress');
const label = panel.querySelector('.progress-label');
const value = panel.querySelector('.progress-value');
const bar = panel.querySelector('.bar');
const fill = panel.querySelector('.fill');
const cover = document.querySelector('.cover');

// Thinning out from the right, and lifted as a capture proceeds.
const paint = (done) => paintCover(cover, (x) => (x * 1.6 - 0.6) * (1 - done));
paint(0);

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const key = `progress:${tab?.id}`;

function busy(on) {
  for (const b of buttons) b.disabled = on;
}

function idle() {
  panel.hidden = true;
  paint(0);
  busy(false);
}

function showError(message) {
  idle();
  status.textContent = message;
  status.classList.add('error');
}

// Shows the keys actually bound, which people change and other extensions can
// already hold. macOS reports "⌥⇧F", other systems "Alt+Shift+F".
for (const { name, shortcut } of await chrome.commands.getAll()) {
  const keys = document.querySelector(`button[data-mode="${name}"] .keys`);
  if (keys) keys.textContent = shortcut;
}

const ERROR_TITLE = 'PageCensor: ';
const lastError = async () => {
  const title = await chrome.action.getTitle({});
  return title.startsWith(ERROR_TITLE) ? title.slice(ERROR_TITLE.length) : '';
};
// A shortcut that failed left only a badge; opening the popup explains it once.
const missed = await lastError();
if (missed) {
  showError(missed);
  clearError();
}

// A worker that died mid-capture never clears its entry; updates arrive
// several times a second, so one this old is left over, not live.
const STALE_MS = 60_000;

function render(state) {
  if (!state || !(Date.now() - state.at < STALE_MS)) return;
  busy(true);
  status.textContent = '';
  status.classList.remove('error');
  panel.hidden = false;
  label.textContent = state.label;
  const known = typeof state.value === 'number';
  panel.classList.toggle('indeterminate', !known);
  paint(state.value ?? 0);
  value.textContent = known ? `${Math.round(state.value * 100)}%` : '';
  fill.style.transform = known ? `scaleX(${state.value})` : '';
  if (known) bar.setAttribute('aria-valuenow', String(Math.round(state.value * 100)));
  else bar.removeAttribute('aria-valuenow');
}

// A capture started earlier (or by a shortcut) shows its progress here too.
render((await chrome.storage.session.get(key))[key]);
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'session' || !changes[key]) return;
  if (changes[key].newValue) return render(changes[key].newValue);
  // The capture ended. A failure leaves its message on the toolbar title.
  const error = await lastError();
  if (error) showError(error);
  else idle();
});

arrowKeys(document.querySelector('.modes'));

for (const button of buttons) {
  button.addEventListener('click', async () => {
    const { mode } = button.dataset;
    // Area and window need the popup out of the way: one for dragging on the
    // page, the other for the system window picker. The popup injects the
    // overlay itself so it never waits on a sleeping service worker.
    if (mode === 'area') {
      try {
        await armArea(tab.id);
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/area.js'] });
        window.close();
      } catch (e) {
        showError(explain(e));
      }
      return;
    }
    busy(true);
    if (mode !== 'window') render({ label: 'Starting', value: null });
    try {
      const result = await chrome.runtime.sendMessage({ type: 'capture', mode, tabId: tab?.id });
      if (result?.error) return showError(result.error);
      window.close();
    } catch (e) {
      showError(`Capture failed: ${e.message}`);
    }
  });
}
