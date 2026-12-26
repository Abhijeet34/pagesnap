// Injected for area capture: the user drags a rectangle, the overlay removes
// itself, and the service worker captures the viewport and crops it.
(() => {
  // A page script can remove the overlay without Esc or a drag ever ending
  // it; a stale one is cleared so area capture keeps working.
  const previous = globalThis.__pagesnapArea;
  if (previous?.host.isConnected) return;
  previous?.cleanup();

  const host = document.createElement('div');
  // Has to sit above any page content, so it takes the top of the int32 range.
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;cursor:crosshair;touch-action:none;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      .shade { position: fixed; inset: 0; background: rgb(0 0 0 / 0.35); }
      .box { position: fixed; display: none; outline: 2px solid #fff; box-shadow: 0 0 0 100vmax rgb(0 0 0 / 0.35); }
      .size { position: fixed; display: none; font: 600 13px/1 system-ui, sans-serif; color: #fff;
        background: #0f0e0c; padding: 6px 8px; font-variant-numeric: tabular-nums; pointer-events: none; }
      .hint { position: fixed; top: 0; left: 0; font: 600 17px/1.4 system-ui, sans-serif;
        color: #fff; background: #0f0e0c; padding: 14px 16px; pointer-events: none; }
    </style>
    <div class="shade"></div><div class="box"></div><div class="size"></div>
    <div class="hint">Drag to select an area. Esc to cancel.</div>`;
  const shade = root.querySelector('.shade');
  const box = root.querySelector('.box');
  const size = root.querySelector('.size');
  const hint = root.querySelector('.hint');
  // An open modal dialog covers and disables everything outside it, whatever
  // its z-index, so there the overlay goes in a modal of its own. Only there,
  // because opening one moves focus, which can close the page's open menus.
  let mount = host;
  if (document.querySelector(':modal')) {
    mount = document.createElement('dialog');
    mount.style.cssText = 'all:initial;position:fixed;inset:0;';
    mount.append(host);
  }
  document.documentElement.append(mount);
  if (mount !== host) {
    mount.addEventListener('cancel', cleanup);
    mount.showModal();
  }
  globalThis.__pagesnapArea = { host, cleanup };

  let start = null;
  let rect = null;

  function cleanup() {
    if (mount !== host) mount.close(); // hands focus back to the page's dialog
    mount.remove();
    removeEventListener('keydown', onKey, true);
    delete globalThis.__pagesnapArea;
  }

  function onKey(e) {
    if (!e.isTrusted || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    cleanup();
  }

  // Page script can dispatch synthetic pointer events at the overlay; only
  // real input from the user may make a selection.
  host.addEventListener('pointerdown', (e) => {
    if (!e.isTrusted || e.button !== 0) return;
    e.preventDefault();
    host.setPointerCapture(e.pointerId);
    start = { x: e.clientX, y: e.clientY };
    shade.style.display = 'none';
    hint.style.display = 'none';
  });

  host.addEventListener('pointermove', (e) => {
    if (!e.isTrusted || !start) return;
    const x = Math.max(0, Math.min(start.x, e.clientX));
    const y = Math.max(0, Math.min(start.y, e.clientY));
    // Up to the window's own scrollbar, never over it.
    const { clientWidth, clientHeight } = document.scrollingElement || document.documentElement;
    const w = Math.min(innerWidth, clientWidth, Math.max(start.x, e.clientX)) - x;
    const h = Math.min(innerHeight, clientHeight, Math.max(start.y, e.clientY)) - y;
    rect = { x, y, w, h };
    Object.assign(box.style, { display: 'block', left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
    size.textContent = `${Math.round(w)} × ${Math.round(h)}`;
    Object.assign(size.style, { display: 'block', left: `${x}px`, top: `${Math.max(0, y - 27)}px` });
  });

  host.addEventListener('pointerup', async (e) => {
    if (!e.isTrusted || !start) return;
    start = null;
    cleanup();
    if (!rect || rect.w < 4 || rect.h < 4) return;
    // Two frames so the overlay is gone from the compositor before capture.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    chrome.runtime.sendMessage({ type: 'area-selected', rect, viewportWidth: innerWidth });
  });

  // The system took the finger or the pen away halfway: ready for another try.
  host.addEventListener('pointercancel', () => {
    start = rect = null;
    box.style.display = size.style.display = 'none';
    shade.style.display = hint.style.display = '';
  });

  addEventListener('keydown', onKey, true);
  // A focused frame would keep Esc to itself.
  if (document.activeElement?.tagName === 'IFRAME') {
    document.activeElement.blur();
    window.focus();
  }
})();
