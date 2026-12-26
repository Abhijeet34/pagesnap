// Injected into the isolated world before a scrolling or full-page capture.
// State lives on globalThis so later executeScript calls in the same world can
// reach it. Page script cannot see or override anything defined here.
globalThis.__pagesnap?.restore();
// A selection still open would be in the picture.
globalThis.__pagesnapArea?.cleanup();
globalThis.__pagesnap = (() => {
  // Overrides go through attributes and stylesheets rather than inline styles,
  // because scroll handlers often rewrite an element's style attribute
  // mid-capture and would wipe an inline override.
  const HIDE = 'data-pagesnap-hide';
  const UNSTICK = 'data-pagesnap-unstick';
  const BAR = 'data-pagesnap-bar';
  const CSS = `[${HIDE}] { visibility: hidden !important; opacity: 0 !important; }
    [${UNSTICK}] { position: relative !important; inset: auto !important; }
    [${BAR}="plain"] { scrollbar-color: transparent transparent !important; }
    [${BAR}="styled"] { scrollbar-color: auto !important; }
    [${BAR}="styled"]::-webkit-scrollbar, [${BAR}="styled"]::-webkit-scrollbar-track, [${BAR}="styled"]::-webkit-scrollbar-thumb,
    [${BAR}="styled"]::-webkit-scrollbar-button, [${BAR}="styled"]::-webkit-scrollbar-corner {
      background: transparent !important; border-color: transparent !important; box-shadow: none !important; }`;
  // If the service worker dies mid-capture, nobody calls restore(); the page
  // puts itself back once calls stop arriving.
  const WATCHDOG_MS = 10_000;
  // A tiled full-page render of a very long page can take a while.
  const FULL_WATCHDOG_MS = 60_000;
  let scroller;
  let isDocument;
  let saved;
  let watchdog;
  const sheets = new Map();

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // rAF stops in hidden tabs; the timeout keeps a capture from stalling there.
  const nextFrame = () => Promise.race([
    new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    wait(500),
  ]);
  // Waits, at most `ms`, for images that have not finished loading.
  const loaded = (images, ms) => Promise.race([
    Promise.all(images.filter(coming).map((img) => new Promise((r) => {
      img.addEventListener('load', r, { once: true });
      img.addEventListener('error', r, { once: true });
    }))),
    wait(ms),
  ]);
  // Coming into view is what starts a lazy image loading. One that never does,
  // in a closed menu or further along a carousel, would be waited for in vain.
  const shown = new WeakSet();
  const viewer = new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) shown.add(e.target); });
  const watchImages = () => { for (const img of document.images) if (img.loading === 'lazy' && !img.complete) viewer.observe(img); };
  const coming = (img) => !img.complete && (img.loading === 'lazy' ? shown.has(img) : img.getClientRects().length > 0);
  const inView = (el) => {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  };
  const rootScroller = () => document.scrollingElement || document.documentElement;

  let watchdogMs = WATCHDOG_MS;
  function arm() {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => restore(), watchdogMs);
  }

  // Every element, including those inside open shadow roots.
  function* elements(root = document) {
    for (const el of root.querySelectorAll('*')) {
      yield el;
      if (el.shadowRoot) yield* elements(el.shadowRoot);
    }
  }

  function containsComposed(el, node) {
    for (let n = node; n; n = n.parentNode || n.host) if (n === el) return true;
    return false;
  }

  function scrollsY(el) {
    if (el.scrollHeight <= el.clientHeight + 1) return false;
    const { overflowY } = getComputedStyle(el);
    return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
  }

  // Apps that pin the body to 100vh scroll an inner element instead. Whichever
  // of the document and the largest visible inner scroller has more to scroll
  // wins, so a body margin overflowing by a few pixels does not hide the pane.
  function findScroller() {
    const root = rootScroller();
    let best = root;
    let bestDistance = root.scrollHeight - root.clientHeight;
    let bestArea = 0;
    const minArea = innerWidth * innerHeight * 0.25;
    for (const el of elements()) {
      if (!scrollsY(el)) continue;
      const r = el.getBoundingClientRect();
      const area = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) *
        Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      const distance = el.scrollHeight - el.clientHeight;
      if (area >= minArea && area > bestArea && distance > bestDistance) {
        best = el;
        bestArea = area;
        bestDistance = distance;
      }
    }
    return best;
  }

  function region() {
    if (isDocument) {
      // The scrolling element's client size is the window's, in quirks mode too,
      // where <html>'s is only its own box.
      const { clientWidth, clientHeight } = scroller;
      return { x: 0, y: 0, w: clientWidth || innerWidth, h: Math.min(clientHeight || innerHeight, innerHeight) };
    }
    const r = scroller.getBoundingClientRect();
    const x = Math.max(0, r.left + scroller.clientLeft);
    const y = Math.max(0, r.top + scroller.clientTop);
    return { x, y, w: Math.min(scroller.clientWidth, innerWidth - x), h: Math.min(scroller.clientHeight, innerHeight - y) };
  }

  function addSheet(root) {
    if (sheets.has(root)) return;
    const style = document.createElement('style');
    style.textContent = CSS;
    (root === document ? document.documentElement : root).append(style);
    sheets.set(root, style);
  }

  // After the first frame, fixed elements would repeat in every frame, so they
  // are hidden; sticky ones are returned to the flow so they still appear once,
  // where they belong. Re-run after every scroll because sites pin headers from
  // scroll handlers. Anything containing the scroller (a fixed modal, say)
  // stays, or the content itself would vanish.
  // Says whether anything changed.
  function neutralizeFloating() {
    let changed = false;
    for (const el of elements()) {
      if (el.hasAttribute(HIDE) || el.hasAttribute(UNSTICK)) continue;
      const { position } = getComputedStyle(el);
      if (position !== 'fixed' && position !== 'sticky') continue;
      if (containsComposed(el, scroller)) continue;
      addSheet(el.getRootNode());
      el.setAttribute(position === 'fixed' ? HIDE : UNSTICK, '');
      changed = true;
    }
    return changed;
  }

  // Scrollbars are the browser's, not the page's. The ones inside the page turn
  // transparent but keep their room, so no text reflows; the window's own is
  // cropped off instead. Bars styled only the WebKit way get the same treatment
  // in kind, because scrollbar-color, their own or inherited from a pane around
  // them, would switch that styling off and change their width.
  function hideBars({ windows = false } = {}) {
    // <body>'s overflow is the window's unless <html> has its own.
    const { overflowX: rootX, overflowY: rootY } = getComputedStyle(document.documentElement);
    const bodyIsWindow = rootX === 'visible' && rootY === 'visible';
    const marks = [];
    for (const el of elements()) {
      const isWindow = el === document.documentElement;
      if ((isWindow && !windows) || (el === document.body && bodyIsWindow)) continue;
      const style = getComputedStyle(el);
      if (!isWindow && !/auto|scroll/.test(style.overflowX + style.overflowY)) continue;
      const webkit = style.scrollbarColor === 'auto' && style.scrollbarWidth === 'auto' && getComputedStyle(el, '::-webkit-scrollbar').width !== 'auto';
      marks.push([el, webkit ? 'styled' : 'plain']);
    }
    // Written only once all are read: a mark changes what panes inside inherit.
    for (const [el, kind] of marks) {
      addSheet(el.getRootNode());
      el.setAttribute(BAR, kind);
    }
  }

  function restore() {
    clearTimeout(watchdog);
    viewer.disconnect();
    for (const root of [document, ...sheets.keys()]) {
      for (const el of root.querySelectorAll(`[${HIDE}], [${UNSTICK}], [${BAR}]`)) {
        el.removeAttribute(HIDE);
        el.removeAttribute(UNSTICK);
        el.removeAttribute(BAR);
      }
    }
    for (const style of sheets.values()) style.remove();
    sheets.clear();
    if (!saved) return;
    // Position first, then behaviour, so a smooth-scrolling page jumps back
    // instead of animating.
    saved.el.scrollTop = saved.top;
    saved.el.scrollLeft = saved.left;
    for (const [name, value, priority] of saved.before) saved.style.setProperty(name, value, priority); // '' removes it
    saved = null;
  }

  // Smooth scrolling would still be moving when the frame is taken, and a
  // snapping page would jump past the requested offset and leave a gap.
  // The full-page render has no window scrollbar; without its gutter the page
  // would be laid out that much wider than measured and lose its right edge.
  const STILL = { 'scroll-behavior': 'auto', 'scroll-snap-type': 'none' };
  const GUTTER = { 'scrollbar-gutter': 'stable' };

  function hold(el) {
    // The document's scroll styles live on <html>, even in quirks mode, where
    // the element that scrolls it is <body>.
    const { style } = el === rootScroller() ? document.documentElement : el;
    const barred = el === rootScroller() && el.clientWidth < innerWidth;
    const overrides = { ...STILL, ...(barred && GUTTER) };
    saved = {
      el,
      style,
      top: el.scrollTop,
      left: el.scrollLeft,
      before: Object.keys(overrides).map((name) => [name, style.getPropertyValue(name), style.getPropertyPriority(name)]),
    };
    for (const [name, value] of Object.entries(overrides)) style.setProperty(name, value, 'important');
    hideBars();
    arm();
  }

  return {
    // Visible and area: no scrollbars, and the size without the window's own.
    // A window or screen capture cannot crop that one off, so `windows` turns
    // it transparent as well.
    async bare(options) {
      arm();
      hideBars(options);
      await nextFrame();
      const { clientWidth, clientHeight } = rootScroller();
      return { width: clientWidth, height: Math.min(clientHeight, innerHeight), viewportWidth: innerWidth, viewportHeight: innerHeight, pinch: visualViewport.scale };
    },

    // Full page: says whether an inner pane is the real scroller, otherwise
    // scrolls the document to the top so fixed headers render there.
    async probe() {
      if (findScroller() !== rootScroller()) return { inner: true };
      watchdogMs = FULL_WATCHDOG_MS;
      hold(rootScroller());
      scrollTo(0, 0);
      await nextFrame();
      return { inner: false, dpr: devicePixelRatio, wide: matchMedia('(color-gamut: p3)').matches };
    },

    // Full page renders the document in one pass, which skips images that load
    // only when scrolled into view; a quick pass down the page loads them.
    // `pause` gives the page's own scroll handlers, which often run only every
    // so often, time to notice; without any, two frames let observers fire.
    async peek(y, pause) {
      arm();
      const root = rootScroller();
      root.scrollTop = y;
      watchImages();
      await nextFrame();
      if (pause || root.scrollTop + root.clientHeight >= root.scrollHeight - 1) await wait(80);
      return { top: root.scrollTop, scrollHeight: root.scrollHeight, clientHeight: root.clientHeight, visible: document.visibilityState === 'visible' };
    },

    // Waits, at most `ms`, for images that started loading during the pass.
    async settle(ms) {
      arm();
      await loaded([...document.images], ms);
      rootScroller().scrollTop = 0;
      await nextFrame();
    },

    prepare() {
      scroller = findScroller();
      isDocument = scroller === rootScroller();
      hold(scroller);
      // Frames are stitched from the left edge, so a horizontal offset would
      // shift every one of them.
      scroller.scrollLeft = 0;
      addSheet(document);
      return { region: region(), viewportWidth: innerWidth, scrollHeight: scroller.scrollHeight, pinch: visualViewport.scale };
    },

    async scrollTo(y) {
      arm();
      scroller.scrollTop = y;
      watchImages();
      // Gives scroll-triggered layout a moment to settle, and images in view
      // longer if they need it.
      await Promise.all([nextFrame(), wait(100)]);
      await loaded([...document.images].filter(inView), 1000);
      if (y > 0 && neutralizeFloating()) await nextFrame();
      return {
        top: scroller.scrollTop,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        region: region(),
        visible: document.visibilityState === 'visible',
      };
    },

    restore,
  };
})();
