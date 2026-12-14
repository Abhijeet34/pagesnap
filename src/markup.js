import { alphaOf, blendOf, boundsOf, drawMark, flatten, surround } from './marks.js';

const HINTS = {
  select: 'Click a mark to change it. Drag or arrow keys move it, Delete removes it.',
  redact: 'Drag over what nobody should see. It is erased at any opacity; that only sets how the tile looks.',
  highlight: 'Drag over what should stand out.',
  arrow: 'Drag towards what you are pointing at.',
  box: 'Drag around it.',
  draw: 'Drag to draw.',
  text: 'Click where the text goes, type, then press Enter.',
};

// While marking up, the marks are canvases over the capture; on leaving, the
// picture on show becomes one with them in its pixels, so the browser's own
// Save image, Copy image, drag and Print give that one too. The capture in this
// browser's storage stays whole until it expires.
export function setupMarkup(shot, img) {
  const toggle = document.querySelector('.markup');
  const bar = document.querySelector('header');
  const strip = document.querySelector('.tools');
  const layer = document.querySelector('.marks');
  const sheet = layer.querySelector('.sheet-of-marks');
  const outline = layer.querySelector('.selected');
  const colors = strip.querySelector('.colors');
  const opacity = strip.querySelector('.opacity input');
  const percent = strip.querySelector('.opacity output');
  const note = strip.querySelector('.note');
  const [undo, redo, remove] = ['undo', 'redo', 'remove'].map((name) => strip.querySelector(`.${name}`));
  const scale = shot.scale ?? 1;
  const whole = URL.createObjectURL(shot.blob);

  let marks = [];
  let past = [];
  let future = [];
  let tool = 'redact';
  let selected = null;
  let gesture = null;
  let typing = null;
  let on = false;
  let flat = null;
  let settled = true;
  const level = { redact: 1, highlight: 1, rest: 1 };
  let color = colors.querySelector('[aria-pressed="true"]').dataset.color;
  img.src = whole;

  const ink = (name) => getComputedStyle(colors).getPropertyValue(`--hw-${name}`).trim();
  const shadeOf = (kind, name) => ink(kind === 'highlight' ? `${name}-tint` : name);
  const subject = () => selected?.kind ?? tool;
  const group = (kind = subject()) => (kind in level ? kind : 'rest');
  const clamp = (v, max) => Math.min(Math.max(v, 0), max);
  const step = () => 10 * scale;

  // The image as it may leave: every copy, download and share takes this. It
  // rejects when the marks cannot be drawn, never falling back to the whole.
  const current = async () => {
    settle();
    if (!marks.length) return shot.blob;
    if (!flat) {
      const mine = flat = flatten(shot, marks);
      // A failure is not kept, so the next try draws again.
      mine.catch(() => { if (flat === mine) flat = null; });
    }
    return flat;
  };

  // Image pixels, inside the image.
  const at = (e) => {
    const r = img.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width * shot.width, shot.width), clamp((e.clientY - r.top) / r.height * shot.height, shot.height)];
  };

  const place = (el, { x, y, w, h }) => Object.assign(el.style, {
    left: `${x / shot.width * 100}%`, top: `${y / shot.height * 100}%`, width: `${w / shot.width * 100}%`, height: `${h / shot.height * 100}%`,
  });

  // A mark's preview is kept until the mark or the size on screen changes.
  const previews = new WeakMap();
  const preview = (mark, shown) => {
    const kept = previews.get(mark);
    if (kept?.shown === shown) return kept.el;
    const box = boundsOf(mark, scale);
    // At most 16 million pixels, so one mark down a long page stays quick.
    const fit = Math.min(shown, Math.sqrt(16e6 / Math.max(1, box.w * box.h)));
    const el = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(box.w * fit)), height: Math.max(1, Math.round(box.h * fit)) });
    const ctx = el.getContext('2d');
    ctx.scale(el.width / Math.max(1, box.w), el.height / Math.max(1, box.h));
    ctx.translate(-box.x, -box.y);
    drawMark(ctx, mark, scale);
    el.style.opacity = alphaOf(mark);
    el.style.mixBlendMode = blendOf(mark);
    place(el, box);
    previews.set(mark, { el, shown });
    return el;
  };

  const render = () => {
    const { width } = img.getBoundingClientRect();
    if (!width) return;
    const shown = Math.min(1, width * devicePixelRatio / shot.width);
    sheet.replaceChildren(...marks.map((mark) => preview(mark, shown)));
    outline.hidden = !selected || !on;
    if (selected) place(outline, boundsOf(selected, scale));
    // Never taken out of the page here: that would end the typing.
    if (typing) typing.style.fontSize = `${20 * scale * width / shot.width}px`;
  };

  const refresh = () => {
    for (const button of strip.querySelectorAll('[data-tool]')) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
    for (const button of colors.children) button.setAttribute('aria-pressed', String(button.dataset.color === (selected?.name ?? color)));
    // Hidden but keeping their room: a bar that grew or shrank as a mark is
    // picked would move the picture under the pointer.
    colors.style.visibility = subject() === 'redact' || subject() === 'select' ? 'hidden' : '';
    const value = Math.round((selected?.opacity ?? level[group()]) * 100);
    opacity.value = value;
    percent.textContent = `${value}%`;
    opacity.closest('.opacity').style.visibility = subject() === 'select' ? 'hidden' : '';
    note.textContent = HINTS[tool];
    undo.disabled = !past.length;
    redo.disabled = !future.length;
    remove.disabled = !selected;
    layer.dataset.tool = tool;
    render();
  };

  // Marks are never changed in place, so a step back is the list before.
  const show = (next, pick) => {
    flat = null;
    const covers = next.filter((m) => m.kind === 'redact');
    const before = marks.filter((m) => m.kind === 'redact');
    if (covers.length !== before.length || covers.some((m, i) => m !== before[i])) {
      next = next.map((mark) => {
        if (mark.kind !== 'redact') return mark;
        const base = surround(img, mark, covers, shot);
        if (String(base) === String(mark.base)) return mark;
        const same = { ...mark, base };
        if (mark === pick) pick = same;
        return same;
      });
    }
    marks = next;
    selected = pick;
    refresh();
  };
  const remember = () => {
    past.push(marks);
    future = [];
  };
  const swap = (mark) => show(marks.map((m) => (m === selected ? mark : m)), mark);
  const travel = (back) => {
    cancel();
    const [from, to] = back ? [past, future] : [future, past];
    if (!from.length) return;
    to.push(marks);
    show(from.pop(), null);
  };
  const drop = () => {
    settle();
    if (!selected) return;
    remember();
    show(marks.filter((m) => m !== selected), null);
    layer.focus({ preventScroll: true });
  };

  const make = (from, to) => ({ kind: tool, from, to, points: tool === 'draw' ? [from] : undefined, name: color, color: shadeOf(tool, color), opacity: level[group(tool)] });
  const moved = (mark, [dx, dy]) => {
    const { x, y, w, h } = boundsOf(mark, 1);
    // Kept touching the image, so a mark cannot be lost off its edge.
    const [mx, my] = [Math.min(Math.max(dx, 1 - x - w), shot.width - 1 - x), Math.min(Math.max(dy, 1 - y - h), shot.height - 1 - y)];
    const by = ([px, py]) => [px + mx, py + my];
    return { ...mark, from: by(mark.from), to: by(mark.to), points: mark.points?.map(by) };
  };
  const tiny = (mark) => (mark.kind === 'draw' ? mark.points.length < 2 : Math.hypot(mark.to[0] - mark.from[0], mark.to[1] - mark.from[1]) < 4 * scale)
    || ((mark.kind === 'redact' || mark.kind === 'highlight') && (Math.abs(mark.to[0] - mark.from[0]) < 2 || Math.abs(mark.to[1] - mark.from[1]) < 2));

  function cancel() {
    if (gesture) {
      const { before } = gesture;
      ({ past, future } = gesture);
      gesture = null;
      show(before, null);
    }
    if (typing) {
      const el = typing;
      typing = null;
      el.remove();
    }
  }

  // Ends whatever is half done, keeping it: an export in the middle of a drag
  // or of typing must hold what is on the screen.
  function settle() {
    if (gesture) {
      if (gesture.kind === 'new' && tiny(selected)) cancel();
      else gesture = null;
    }
    if (!typing) return;
    const el = typing;
    typing = null;
    const text = el.value.trim();
    el.remove();
    if (!text) return;
    const mark = { ...make(el.from, el.from), kind: 'text', text };
    remember();
    show([...marks, mark], mark);
  }

  const type = (from) => {
    const el = Object.assign(document.createElement('input'), { className: 'typing', maxLength: 200, ariaLabel: 'Text', from });
    el.style.left = `${from[0] / shot.width * 100}%`;
    el.style.top = `${from[1] / shot.height * 100}%`;
    el.style.color = ink(color);
    el.addEventListener('keydown', (e) => {
      if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
      e.stopPropagation();
      if (e.key === 'Enter') settle();
      else cancel();
      layer.focus({ preventScroll: true });
    });
    el.addEventListener('blur', () => { if (typing === el) settle(); });
    typing = el;
    layer.append(el);
    render();
    el.focus({ preventScroll: true });
  };

  layer.addEventListener('pointerdown', (e) => {
    // One finger or button at a time: a second would orphan the first's mark.
    if (e.button !== 0 || !e.isPrimary || gesture || e.target === typing) return;
    e.preventDefault();
    const wrote = typing;
    settle();
    layer.focus({ preventScroll: true });
    const point = at(e);
    if (tool === 'text') {
      // The click that ends one text does not begin another.
      if (!wrote) type(point);
      return;
    }
    const steps = { past: [...past], future: [...future] };
    if (tool === 'select') {
      const pad = 4 * scale;
      const hit = marks.findLast((m) => {
        const { x, y, w, h } = boundsOf(m, scale);
        return point[0] >= x - pad && point[0] <= x + w + pad && point[1] >= y - pad && point[1] <= y + h + pad;
      });
      selected = hit ?? null;
      refresh();
      if (!hit) return;
      gesture = { kind: 'move', pointer: e.pointerId, point, origin: hit, before: marks, ...steps };
    } else {
      gesture = { kind: 'new', pointer: e.pointerId, before: marks, ...steps };
      remember();
      const mark = make(point, point);
      show([...marks, mark], mark);
    }
    layer.setPointerCapture(e.pointerId);
  });

  layer.addEventListener('pointermove', (e) => {
    if (gesture?.pointer !== e.pointerId) return;
    const point = at(e);
    if (gesture.kind === 'move') {
      if (!gesture.begun) remember();
      gesture.begun = true;
      swap(moved(gesture.origin, [point[0] - gesture.point[0], point[1] - gesture.point[1]]));
    } else {
      swap(tool === 'draw' ? { ...selected, to: point, points: [...selected.points, ...e.getCoalescedEvents().map(at), point] } : { ...selected, to: point });
    }
  });
  layer.addEventListener('pointerup', (e) => { if (gesture?.pointer === e.pointerId) settle(); });
  layer.addEventListener('pointercancel', (e) => { if (gesture?.pointer === e.pointerId) cancel(); });

  // The same without a pointer: Enter places a mark in view, the arrows move
  // it, and with Shift they size it.
  layer.addEventListener('keydown', (e) => {
    if (e.target !== layer || e.metaKey || e.ctrlKey || e.altKey || gesture) return;
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]?.map((v) => v * step());
    if (e.key === 'Enter' && tool !== 'select' && tool !== 'draw') {
      e.preventDefault();
      const r = img.getBoundingClientRect();
      const [x, y] = at({ clientX: (Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2, clientY: (Math.max(r.top, bar.offsetHeight) + Math.min(r.bottom, innerHeight)) / 2 });
      if (tool === 'text') return type([x, y]);
      const mark = make([clamp(x - 8 * step(), shot.width), clamp(y - 2 * step(), shot.height)], [clamp(x + 8 * step(), shot.width), clamp(y + 2 * step(), shot.height)]);
      remember();
      show([...marks, mark], mark);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
      e.preventDefault();
      drop();
    } else if (by && selected) {
      e.preventDefault();
      if (e.shiftKey && (selected.kind === 'text' || selected.kind === 'draw')) return;
      const next = e.shiftKey ? { ...selected, to: [clamp(selected.to[0] + by[0], shot.width), clamp(selected.to[1] + by[1], shot.height)] } : moved(selected, by);
      if (tiny(next) && next.kind !== 'text') return;
      remember();
      swap(next);
      // Clear of the bar, which stays at the top.
      outline.style.scrollMarginTop = `${bar.offsetHeight + 8}px`;
      outline.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  });

  strip.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (button?.dataset.tool) {
      settle();
      tool = button.dataset.tool;
      selected = null;
      refresh();
    } else if (button?.dataset.color) {
      settle();
      color = button.dataset.color;
      if (selected) {
        remember();
        swap({ ...selected, name: color, color: shadeOf(selected.kind, color) });
      } else refresh();
    }
  });
  undo.addEventListener('click', () => travel(true));
  redo.addEventListener('click', () => travel(false));
  remove.addEventListener('click', drop);

  let sliding = false;
  opacity.addEventListener('input', () => {
    const value = opacity.value / 100;
    settle();
    level[group()] = value;
    if (!selected) return refresh();
    // One drag of the slider is one step to undo.
    if (!sliding) remember();
    sliding = true;
    swap({ ...selected, opacity: value });
  });
  opacity.addEventListener('change', () => { sliding = false; });

  const swapImage = async (url) => {
    const old = img.src;
    if (old === url) return;
    img.src = url;
    await img.decode().catch(() => {}); // only smooths the swap
    if (old !== whole) URL.revokeObjectURL(old);
  };

  let turning = Promise.resolve();
  let leaving = false;
  const turn = (next) => { turning = turning.then(() => setOn(next)).catch((e) => console.error(e)); };

  // While the capture is under its marks, the browser's own menu, drag and
  // print could still hand it over without them, so they are held back.
  const setSettled = (value) => {
    settled = value;
    img.parentElement.classList.toggle('unsettled', !value);
  };

  async function setOn(next) {
    if (next === on) return;
    if (next) {
      // The marks go over the picture before it turns back into the capture.
      render();
      setSettled(false);
      await swapImage(whole);
      on = true;
      strip.hidden = false;
      layer.classList.add('on');
      layer.tabIndex = 0;
      toggle.setAttribute('aria-pressed', 'true');
      refresh();
      layer.focus({ preventScroll: true });
      return;
    }
    settle();
    leaving = strip.inert = layer.inert = true;
    try {
      const url = marks.length ? URL.createObjectURL(await current()) : whole;
      await swapImage(url);
    } catch (e) {
      // Still marking up, with the marks on screen: nothing is lost or let out.
      console.error(e);
      note.textContent = 'The marks could not be drawn onto the picture. Try again.';
      return;
    } finally {
      leaving = strip.inert = layer.inert = false;
    }
    on = false;
    selected = null;
    strip.hidden = true;
    layer.classList.remove('on');
    layer.tabIndex = -1;
    toggle.setAttribute('aria-pressed', 'false');
    toggle.focus({ preventScroll: true });
    outline.hidden = true;
    sheet.replaceChildren();
    setSettled(true);
  }

  toggle.addEventListener('click', () => turn(!on));
  strip.querySelector('.done').addEventListener('click', () => turn(false));
  // Fit, 100%, a new window size or another display: drawn again to match.
  new ResizeObserver(() => { if (marks.length || typing) render(); }).observe(img);

  addEventListener('keydown', (e) => {
    if (!on || leaving || e.target.closest?.('dialog, input:not([type="range"])')) return;
    if (e.key === 'Escape') {
      // That Esc closes the open menu, wherever the focus is.
      if (document.querySelector('[popover]:popover-open')) return;
      if (gesture) cancel();
      else if (selected) {
        selected = null;
        refresh();
      } else turn(false);
    } else if (e.key.toLowerCase() === 'z' && (e.metaKey || e.ctrlKey) && !e.altKey) {
      e.preventDefault();
      travel(!e.shiftKey);
    }
  });

  for (const type of ['contextmenu', 'dragstart']) img.addEventListener(type, (e) => { if (!settled) e.preventDefault(); });

  return current;
}
