import { alphaOf, blendOf, boundsOf, drawMark, flatten, handlesOf, resized, spanOf, surround } from './marks.js';

const HINTS = {
  select: 'Click a mark, then drag it to move it, or a corner or arrow end to size it. Delete removes it.',
  crop: 'Drag around what to keep. The rest is left out of every copy.',
  redact: 'Drag over what nobody should see. It is erased from every copy, share and download.',
  highlight: 'Drag over what should stand out.',
  arrow: 'Drag towards what you are pointing at.',
  box: 'Drag around it.',
  draw: 'Drag to draw.',
  text: 'Click where the text goes, type, then press Enter.',
};

// While marking up, the marks are canvases over the capture; on leaving, the
// picture on show becomes one with them in its pixels, so the browser's own
// Save image, Copy image, drag and Print give that one too. The capture in this
// browser's storage stays whole until it expires, and the marks are stored
// beside it, so that a reload shows the marked picture too.
// `onPicture` hears the size of the picture on show, which a crop changes, and
// `save` the marks to store.
export function setupMarkup(shot, img, onPicture, save) {
  const toggle = document.querySelector('.markup');
  const bar = document.querySelector('header');
  const strip = document.querySelector('.tools');
  const layer = document.querySelector('.marks');
  const sheet = layer.querySelector('.sheet-of-marks');
  const outline = layer.querySelector('.selected');
  const handles = [...outline.children];
  const colors = strip.querySelector('.colors');
  const opacity = strip.querySelector('.opacity input');
  const percent = strip.querySelector('.opacity output');
  const strength = strip.querySelector('.opacity span');
  const note = strip.querySelector('.note');
  const [undo, redo, remove] = ['undo', 'redo', 'remove'].map((name) => strip.querySelector(`.${name}`));
  const scale = shot.scale ?? 1;
  const whole = URL.createObjectURL(shot.blob);

  let marks = shot.marks;
  let stored = marks;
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

  // Only what is new: a click that changes nothing must not write this tab's
  // marks over ones another tab has stored.
  const store = () => {
    if (marks.length === stored.length && marks.every((m, i) => m === stored[i])) return;
    stored = marks;
    save(marks);
  };

  const cropOf = (list) => list.find((m) => m.kind === 'crop') ?? null;
  // Only with Select or Crop: while drawing, the next mark often starts just
  // where the last one ends, and must not resize it instead.
  const sizable = () => selected && (tool === 'select' || tool === 'crop');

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
    if (mark.kind === 'crop') {
      const el = Object.assign(document.createElement('div'), { className: 'cropped-off' });
      const [l, r] = [box.x, box.x + box.w].map((v) => `${v / shot.width * 100}%`);
      const [t, b] = [box.y, box.y + box.h].map((v) => `${v / shot.height * 100}%`);
      el.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${l} ${t}, ${r} ${t}, ${r} ${b}, ${l} ${b}, ${l} ${t})`;
      previews.set(mark, { el, shown });
      return el;
    }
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
    // What a crop cuts off is dimmed last, marks and all.
    sheet.replaceChildren(...[...marks.filter((m) => m.kind !== 'crop'), ...marks.filter((m) => m.kind === 'crop')].map((mark) => preview(mark, shown)));
    outline.hidden = !selected || !on;
    if (selected) {
      const box = boundsOf(selected, scale);
      place(outline, box);
      const ends = sizable() ? handlesOf(selected, scale) : [];
      handles.forEach((el, i) => {
        el.hidden = !ends[i];
        if (!ends[i]) return;
        const [name, [x, y]] = ends[i];
        el.dataset.handle = name;
        el.style.left = `${(x - box.x) / Math.max(1, box.w) * 100}%`;
        el.style.top = `${(y - box.y) / Math.max(1, box.h) * 100}%`;
      });
    }
    // Never taken out of the page here: that would end the typing.
    if (typing) typing.style.fontSize = `${20 * scale * width / shot.width}px`;
  };

  const refresh = () => {
    for (const button of strip.querySelectorAll('[data-tool]')) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
    for (const button of colors.children) button.setAttribute('aria-pressed', String(button.dataset.color === (selected?.name ?? color)));
    // Hidden but keeping their room: a bar that grew or shrank as a mark is
    // picked would move the picture under the pointer.
    colors.style.visibility = ['redact', 'select', 'crop'].includes(subject()) ? 'hidden' : '';
    // A tool that never has them gives the room back.
    colors.hidden = tool === 'redact' || tool === 'crop';
    const value = Math.round((selected?.opacity ?? level[group()]) * 100);
    opacity.value = value;
    percent.textContent = `${value}%`;
    // It never makes a redaction see-through, so it is not called opacity there.
    strength.textContent = subject() === 'redact' ? 'Shade' : 'Opacity';
    opacity.closest('.opacity').hidden = tool === 'crop';
    opacity.closest('.opacity').style.visibility = ['select', 'crop'].includes(subject()) ? 'hidden' : '';
    const box = selected?.kind === 'crop' && boundsOf(selected, scale);
    const crop = cropOf(marks);
    const kept = crop ? boundsOf(crop, scale) : { w: shot.width, h: shot.height };
    onPicture({ width: kept.w, height: kept.h, drafting: true });
    note.textContent = box ? `Keeps ${box.w} × ${box.h} pixels. Delete undoes the crop.` : HINTS[tool];
    undo.disabled = !past.length;
    redo.disabled = !future.length;
    remove.disabled = !selected;
    layer.dataset.tool = tool;
    render();
  };

  // A crop lies on whole pixels: rounding it outwards could take in a blank row
  // past the edge.
  const even = (mark) => (mark.kind !== 'crop' || [...mark.from, ...mark.to].every(Number.isInteger) ? mark
    : { ...mark, from: mark.from.map(Math.round), to: mark.to.map(Math.round) });
  const alike = (a, b) => String([a.from, a.to, a.points, a.size]) === String([b.from, b.to, b.points, b.size]);

  // Marks are never changed in place, so a step back is the list before.
  const show = (next, pick) => {
    flat = null;
    next = next.map((mark) => {
      const whole = even(mark);
      if (mark === pick) pick = whole;
      return whole;
    });
    // What a tile's shade depends on.
    const matters = (m) => m.kind === 'redact' || m.kind === 'crop';
    const covers = next.filter(matters);
    const before = marks.filter(matters);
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
    if (!gesture) store();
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
    const list = from.pop();
    show(list, tool === 'crop' ? cropOf(list) : null);
  };
  const drop = () => {
    settle();
    if (!selected) return;
    remember();
    show(marks.filter((m) => m !== selected), null);
    layer.focus({ preventScroll: true });
  };

  const make = (from, to) => ({ kind: tool, from, to, points: tool === 'draw' ? [from] : undefined, name: color, color: shadeOf(tool, color), opacity: tool === 'crop' ? 1 : level[group(tool)] });
  const moved = (mark, [dx, dy]) => {
    const { x, y, w, h } = spanOf(mark, scale);
    // Kept touching the image, so a mark cannot be lost off its edge.
    if (mark.kind === 'crop') [dx, dy] = [clamp(x + dx, shot.width - w) - x, clamp(y + dy, shot.height - h) - y];
    const [mx, my] = [Math.min(Math.max(dx, 1 - x - w), shot.width - 1 - x), Math.min(Math.max(dy, 1 - y - h), shot.height - 1 - y)];
    const by = ([px, py]) => [px + mx, py + my];
    return { ...mark, from: by(mark.from), to: by(mark.to), points: mark.points?.map(by) };
  };
  const tiny = (mark) => mark.kind !== 'text' && ((mark.kind === 'draw' ? mark.points.length < 2 : Math.hypot(mark.to[0] - mark.from[0], mark.to[1] - mark.from[1]) < 4 * scale)
    || (['redact', 'highlight', 'crop'].includes(mark.kind) && (Math.abs(mark.to[0] - mark.from[0]) < 2 || Math.abs(mark.to[1] - mark.from[1]) < 2)));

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
      // Drawn or sized down to nothing: as it was before.
      if (gesture.kind !== 'move' && tiny(selected)) cancel();
      else {
        gesture = null;
        store();
      }
    }
    if (!typing) return;
    const el = typing;
    typing = null;
    const text = el.value.trim();
    el.remove();
    if (!text) return;
    const mark = { ...make(el.from, el.from), kind: 'text', text, size: 1 };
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
    const handle = e.target.dataset.handle;
    const crop = cropOf(marks);
    const inCrop = () => {
      const { x, y, w, h } = boundsOf(crop, scale);
      return point[0] >= x && point[0] <= x + w && point[1] >= y && point[1] <= y + h;
    };
    if (handle && selected) {
      gesture = { kind: 'resize', handle, pointer: e.pointerId, point, origin: selected, before: marks, ...steps };
    } else if (tool === 'crop' && crop && inCrop()) {
      selected = crop;
      refresh();
      gesture = { kind: 'move', pointer: e.pointerId, point, origin: crop, before: marks, ...steps };
    } else if (tool === 'select') {
      const pad = 4 * scale;
      const hit = marks.findLast((m) => {
        if (m === crop) return false;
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
      // There is one crop: a new one takes the place of the last.
      show([...(tool === 'crop' ? marks.filter((m) => m !== crop) : marks), mark], mark);
    }
    layer.setPointerCapture(e.pointerId);
  });

  layer.addEventListener('pointermove', (e) => {
    if (gesture?.pointer !== e.pointerId) return;
    const point = at(e);
    if (gesture.kind !== 'new') {
      const by = [point[0] - gesture.point[0], point[1] - gesture.point[1]];
      const next = even(gesture.kind === 'move' ? moved(gesture.origin, by) : resized(gesture.origin, gesture.handle, by, scale, shot));
      // A click only picks; nothing has moved, so there is nothing to undo.
      if (!gesture.begun && alike(next, selected)) return;
      if (!gesture.begun) remember();
      gesture.begun = true;
      swap(next);
    } else {
      swap(tool === 'draw' ? { ...selected, to: point, points: [...selected.points, ...e.getCoalescedEvents().map(at), point] } : { ...selected, to: point });
    }
  });
  layer.addEventListener('pointerup', (e) => { if (gesture?.pointer === e.pointerId) settle(); });
  layer.addEventListener('pointercancel', (e) => { if (gesture?.pointer === e.pointerId) cancel(); });

  // The same without a pointer: Enter places a mark in view, the arrows move
  // it, and with Shift they size it.
  const act = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || gesture) return;
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]?.map((v) => v * step());
    // On a button, Enter presses it.
    if (e.key === 'Enter' && e.target === layer && tool !== 'select' && tool !== 'draw') {
      e.preventDefault();
      // Enter after cropping means "yes, that", not another crop.
      if (tool === 'crop' && cropOf(marks)) return;
      const r = img.getBoundingClientRect();
      const [x, y] = at({ clientX: (Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2, clientY: (Math.max(r.top, bar.offsetHeight) + Math.min(r.bottom, innerHeight)) / 2 });
      if (tool === 'text') return type([x, y]);
      // A crop starts near the whole picture; anything else, in the middle.
      const mark = tool === 'crop' ? make([shot.width * 0.1, shot.height * 0.1], [shot.width * 0.9, shot.height * 0.9]) : make([clamp(x - 8 * step(), shot.width), clamp(y - 2 * step(), shot.height)], [clamp(x + 8 * step(), shot.width), clamp(y + 2 * step(), shot.height)]);
      remember();
      show([...marks, mark], mark);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
      e.preventDefault();
      drop();
    } else if (by && selected) {
      e.preventDefault();
      // Not through nothing to the other side, where it would cover another spot.
      const { w, h } = spanOf(selected, scale);
      if (e.shiftKey && !['arrow', 'text'].includes(selected.kind) && ((by[0] < 0 && w + by[0] < 1) || (by[1] < 0 && h + by[1] < 1))) return;
      const next = even(e.shiftKey ? resized(selected, selected.kind === 'arrow' ? 'to' : 'se', by, scale, shot) : moved(selected, by));
      if (tiny(next) || alike(next, selected)) return;
      remember();
      swap(next);
      // Clear of the bar, which stays at the top.
      outline.style.scrollMarginTop = `${bar.offsetHeight + 8}px`;
      outline.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };

  strip.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (button?.dataset.tool) {
      settle();
      tool = button.dataset.tool;
      selected = tool === 'crop' ? cropOf(marks) : null;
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
    // Only smooths the swap, and a tab in the background never finishes it.
    if (!document.hidden) await Promise.race([img.decode().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
    if (old !== whole) URL.revokeObjectURL(old);
  };

  const showResult = async () => {
    const blob = await current();
    const crop = cropOf(marks);
    const { w, h } = crop ? boundsOf(crop, scale) : { w: shot.width, h: shot.height };
    await swapImage(marks.length ? URL.createObjectURL(blob) : whole);
    onPicture({ width: w, height: h, bytes: blob.size });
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
      onPicture({ width: shot.width, height: shot.height });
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
      await showResult();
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
  new ResizeObserver(() => { if (!settled && (marks.length || typing)) render(); }).observe(img);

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
    } else if (e.target.type !== 'range' && !document.querySelector('[popover]:popover-open')) act(e);
  });

  // Marks kept from before a reload are drawn in before anything is shown. If
  // that fails, the capture comes up only with them over it.
  // The font first, as the text would otherwise be drawn in another one.
  const font = marks.some((m) => m.kind === 'text') ? document.fonts.load('600 20px Archivo').catch(() => {}) : null; // best effort: text is still text
  turning = Promise.resolve(font).then(showResult).catch((e) => {
    console.error(e);
    return setOn(true);
  });

  for (const type of ['contextmenu', 'dragstart']) img.addEventListener(type, (e) => { if (!settled) e.preventDefault(); });

  // The marks as another tab of this shot has just stored them.
  const replace = (list) => {
    turning = turning.then(async () => {
      cancel();
      past = [];
      future = [];
      stored = list;
      if (on) return show(list, null);
      flat = null;
      marks = list;
      setSettled(false);
      await showResult();
      setSettled(true);
    }).catch((e) => {
      console.error(e);
      return setOn(true);
    });
  };

  return { current, replace };
}
