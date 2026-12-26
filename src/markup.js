import { alphaOf, blendOf, boundsOf, canTurn, cropOf, drawMark, edgeOf, flatten, frameOf, handlesOf, isAt, keptOf, middleOf, resized, sizeOf, surround, turned } from './marks.js';

const HINTS = {
  select: 'Click a mark to move, size or turn it. The . key picks the next one.',
  crop: 'Drag around what to keep. The rest is left out.',
  redact: 'Drag over what nobody should see. Every copy has it erased.',
  highlight: 'Drag over what should stand out.',
  arrow: 'Drag towards what you are pointing at.',
  box: 'Drag around it.',
  draw: 'Drag to draw.',
  text: 'Click where the text goes, type, then press Enter.',
  step: 'Click each place in turn. The numbers follow on.',
};
const SIZED = ['arrow', 'box', 'draw', 'text', 'step'];
// Once a mark is picked, which drawing it does too.
const PICKED = {
  redact: 'Drag moves it, corners size it, Delete removes it.',
  arrow: 'Drag moves it, an end points it elsewhere.',
  text: 'Drag moves it, the dot turns it, double-click edits it.',
  step: 'Drag moves it, corners size it. Delete renumbers the rest.',
};
const DRAWN = 'Draw on, or click a drawing to move, size or turn it.';
const PICKED_OTHER = 'Drag moves it, corners size it, the dot turns it.';

// While marking up, the marks are canvases over the capture; on leaving, the
// picture on show becomes one with them in its pixels, so the browser's own
// Save image, Copy image, drag and Print give that one too. The capture in this
// browser's storage stays whole until it expires, and the marks are stored
// beside it, so that a reload shows the marked picture too.
// `onPicture` hears the size of the picture on show, which a crop changes, and
// `save` the marks to store.
// `during` runs a job, saying what it is if it takes a while.
export function setupMarkup(shot, img, onPicture, save, during) {
  const toggle = document.querySelector('.markup');
  const bar = document.querySelector('header');
  const strip = document.querySelector('.tools');
  const layer = document.querySelector('.marks');
  const sheet = layer.querySelector('.sheet-of-marks');
  const outline = layer.querySelector('.selected');
  // The stroke just drawn. It is picked, but without handles and not in the way,
  // as the next stroke of a word starts on or beside it.
  let fresh = null;
  const handles = [...outline.querySelectorAll('i')];
  const turner = outline.querySelector('b');
  const colors = strip.querySelector('.colors');
  const sizes = strip.querySelector('.sizes');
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
  // The colour and size last chosen, in this browser only.
  const liked = (name, buttons) => ([...buttons.children].find((b) => b.dataset[name] === localStorage.getItem(name)) ?? buttons.querySelector('[aria-pressed="true"]')).dataset[name];
  let color = liked('color', colors);
  let size = Number(liked('size', sizes));

  const ink = (name) => getComputedStyle(colors).getPropertyValue(`--${name}`).trim();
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

  // Image pixels of the whole capture. Once the picture is settled, only the
  // part a crop keeps is on show.
  const exactly = (e) => {
    const r = img.getBoundingClientRect();
    const { x, y, w, h } = keptOf(settled ? marks : [], scale, shot);
    return [x + (e.clientX - r.left) / r.width * w, y + (e.clientY - r.top) / r.height * h];
  };
  const at = (e) => {
    const [x, y] = exactly(e);
    return [clamp(x, shot.width), clamp(y, shot.height)];
  };
  // A few points on screen, however far the picture is scaled.
  const onScreen = (points) => points * shot.width / (img.getBoundingClientRect().width || shot.width);
  // The topmost mark there: its lines first, then what they frame.
  const under = (point, framed) => {
    const drawn = marks.filter((m) => m.kind !== 'crop');
    const find = (inside) => drawn.findLast((m) => isAt(m, point, onScreen(6), scale, inside));
    return find(false) ?? (framed ? find(true) : undefined) ?? null;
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
    sheet.replaceChildren(...[...marks.filter((m) => m.kind !== 'crop' && m !== typing?.mark), ...marks.filter((m) => m.kind === 'crop')].map((mark) => preview(mark, shown)));
    outline.hidden = !selected || !on || Boolean(typing) || selected === fresh;
    if (selected) {
      const box = frameOf(selected, scale);
      place(outline, box);
      outline.style.rotate = `${selected.angle ?? 0}rad`;
      outline.classList.toggle('line', selected.kind === 'arrow');
      const ends = handlesOf(selected, scale);
      handles.forEach((el, i) => {
        el.hidden = !ends[i];
        if (!ends[i]) return;
        const [name, [x, y]] = ends[i];
        el.dataset.handle = name;
        el.style.left = `${(x - box.x) / (box.w || 1) * 100}%`;
        el.style.top = `${(y - box.y) / (box.h || 1) * 100}%`;
      });
      turner.hidden = !canTurn(selected);
      // Below the mark where the room above it runs out.
      const above = middleOf(box)[1] - (box.h / 2 + onScreen(30)) * Math.cos(selected.angle ?? 0);
      outline.classList.toggle('below', above < 0);
    }
    // Never taken out of the page here: that would end the typing.
    if (typing) typing.style.fontSize = `${20 * scale * (typing.mark ? sizeOf(typing.mark) : size) * width / shot.width}px`;
  };

  const refresh = () => {
    for (const button of strip.querySelectorAll('[data-tool]')) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
    for (const button of colors.children) button.setAttribute('aria-pressed', String(button.dataset.color === (selected?.name ?? color)));
    for (const button of sizes.children) button.setAttribute('aria-pressed', String(Number(button.dataset.size) === (selected ? sizeOf(selected) : size)));
    sizes.hidden = !SIZED.includes(subject());
    // The picked tool is the colour it draws with.
    strip.dataset.ink = colors.querySelector('[aria-pressed="true"]')?.dataset.color;
    colors.hidden = ['redact', 'select', 'crop'].includes(subject());
    const value = Math.round((selected?.opacity ?? level[group()]) * 100);
    opacity.value = value;
    percent.textContent = `${value}%`;
    // It never makes a redaction see-through, so it is not called opacity there.
    strength.textContent = opacity.title = subject() === 'redact' ? 'Shade' : 'Opacity';
    opacity.closest('.opacity').hidden = ['select', 'crop'].includes(subject());
    const box = selected?.kind === 'crop' && boundsOf(selected, scale);
    const kept = keptOf(marks, scale, shot);
    onPicture({ width: kept.w, height: kept.h, drafting: true });
    note.textContent = box ? `Keeps ${box.w} × ${box.h} pixels. Delete undoes the crop.` : selected && selected === fresh ? DRAWN : selected ? PICKED[selected.kind] ?? PICKED_OTHER : HINTS[tool];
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
  const alike = (a, b) => String([a.from, a.to, a.points, a.size, a.angle]) === String([b.from, b.to, b.points, b.size, b.angle]);

  // Marks are never changed in place, so a step back is the list before.
  const show = (next, pick) => {
    flat = null;
    const amend = (change) => {
      next = next.map((mark) => {
        const now = change(mark);
        if (mark === pick) pick = now;
        return now;
      });
    };
    amend(even);
    // Steps count up from 1, whichever was taken out.
    let count = 0;
    amend((mark) => (mark.kind !== 'step' || mark.text === String(++count) ? mark : { ...mark, text: String(count) }));
    // These take after the page around them, as far as it is still on show.
    const onPage = (m) => m.kind === 'redact' || m.kind === 'highlight';
    const matters = (m) => onPage(m) || m.kind === 'crop';
    const covers = next.filter(matters);
    const before = marks.filter(matters);
    if (covers.length !== before.length || covers.some((m, i) => m !== before[i])) {
      amend((mark) => {
        if (!onPage(mark)) return mark;
        const base = surround(img, mark, covers, shot);
        return String(base) === String(mark.base) ? mark : { ...mark, base };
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
  const swap = (mark) => {
    // Another colour does not end the writing.
    if (selected === fresh) fresh = mark;
    show(marks.map((m) => (m === selected ? mark : m)), mark);
  };
  // Another look for what is picked, which is a step of its own.
  const restyle = (look) => {
    if (!selected) return refresh();
    remember();
    swap({ ...selected, ...look });
  };
  const travel = (back) => {
    cancel();
    const [from, to] = back ? [past, future] : [future, past];
    if (!from.length) return;
    to.push(marks);
    const list = from.pop();
    // A step that changed the picked mark leaves it picked.
    const same = list.length === marks.length ? list[marks.indexOf(selected)] : null;
    show(list, tool === 'crop' ? cropOf(list) : same ?? null);
  };
  const drop = () => {
    settle();
    if (!selected) return;
    remember();
    show(marks.filter((m) => m !== selected), null);
    layer.focus({ preventScroll: true });
  };

  const make = (from, to) => ({ kind: tool, from, to, points: tool === 'draw' ? [from] : undefined, name: color, color: shadeOf(tool, color), opacity: tool === 'crop' ? 1 : level[group(tool)], size: SIZED.includes(tool) ? size : undefined });
  const moved = (mark, [dx, dy]) => {
    const { x, y, w, h } = mark.kind === 'crop' ? boundsOf(mark, scale) : frameOf(mark, scale);
    // Kept touching the image, so a mark cannot be lost off its edge.
    if (mark.kind === 'crop') [dx, dy] = [clamp(x + dx, shot.width - w) - x, clamp(y + dy, shot.height - h) - y];
    const [mx, my] = [Math.min(Math.max(dx, 1 - x - w), shot.width - 1 - x), Math.min(Math.max(dy, 1 - y - h), shot.height - 1 - y)];
    const by = ([px, py]) => [px + mx, py + my];
    return { ...mark, from: by(mark.from), to: by(mark.to), points: mark.points?.map(by) };
  };
  // Settles on level and upright when close, and on every 15 degrees with Shift.
  const turnedBy = (mark, by, steps) => {
    const STEP = Math.PI / 12;
    const angle = (mark.angle ?? 0) + by;
    const square = Math.round(angle / (Math.PI / 2)) * (Math.PI / 2);
    const to = steps ? Math.round(angle / STEP) * STEP : Math.abs(angle - square) < 0.04 ? square : angle;
    return { ...mark, angle: Math.atan2(Math.sin(to), Math.cos(to)) };
  };
  const tiny = (mark) => {
    const { w, h } = frameOf(mark, scale);
    return Math.hypot(w, h) < 4 * scale || (['redact', 'highlight', 'crop'].includes(mark.kind) && Math.min(w, h) < 2);
  };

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
      render();
    }
  }

  // Ends whatever is half done, keeping it: an export in the middle of a drag
  // or of typing must hold what is on the screen.
  function settle() {
    if (gesture) {
      // Drawn or sized down to nothing: as it was before.
      const { kind, point, origin } = gesture;
      if (kind === 'new' && tiny(selected)) {
        // Not a drag but a click: on a mark, whatever the tool, it picks it.
        cancel();
        selected = tool === 'crop' ? cropOf(marks) : under(point);
        fresh = null;
        refresh();
      } else if (kind === 'resize' && tiny(selected)) {
        cancel();
        selected = origin;
        refresh();
      } else {
        gesture = null;
        store();
        if (kind === 'new' && tool === 'draw') {
          fresh = selected;
          refresh();
        }
      }
    }
    if (!typing) return;
    const el = typing;
    typing = null;
    const text = el.value.trim();
    el.remove();
    if (el.mark) {
      if (text === el.mark.text) return refresh();
      remember();
      const changed = text && { ...el.mark, text };
      if (changed?.angle) {
        // It turns about its middle, which has moved: keep its start in place.
        const start = turned(el.mark.from, middleOf(frameOf(el.mark, scale)), changed.angle);
        const now = turned(changed.from, middleOf(frameOf(changed, scale)), changed.angle);
        changed.from = changed.to = changed.from.map((v, i) => v + start[i] - now[i]);
      }
      return show(marks.flatMap((m) => (m !== el.mark ? m : changed || [])), changed || null);
    }
    if (!text) return refresh();
    const mark = { ...make(el.from, el.from), kind: 'text', text, size };
    remember();
    show([...marks, mark], mark);
  }

  // Types a new text at a point, or over one that is there.
  const type = (from, mark) => {
    const el = Object.assign(document.createElement('input'), { className: 'typing', maxLength: 200, ariaLabel: 'Text', from, mark, value: mark?.text ?? '' });
    el.style.left = `${from[0] / shot.width * 100}%`;
    el.style.top = `${from[1] / shot.height * 100}%`;
    el.style.color = mark?.color ?? ink(color);
    el.style.setProperty('--edge', edgeOf(el.mark?.color ?? ink(color)));
    el.style.rotate = `${mark?.angle ?? 0}rad`;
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
    el.select();
  };

  // Whether a press there takes hold of the picked mark. While drawing, a filled
  // one ends at its edge: a press just outside starts the next line's cover, and
  // must not drag this one off what it hides.
  const holds = (point) => selected && selected !== fresh
    && isAt(selected, point, tool !== 'select' && ['redact', 'highlight'].includes(selected.kind) ? 0 : onScreen(6), scale, tool === 'select');

  layer.addEventListener('pointerdown', (e) => {
    // One finger or button at a time: a second would orphan the first's mark.
    if (e.button !== 0 || !e.isPrimary || gesture || e.target === typing) return;
    e.preventDefault();
    const wrote = typing;
    const { handle } = e.target.dataset;
    settle();
    layer.focus({ preventScroll: true });
    const point = at(e);
    const crop = cropOf(marks);
    const begin = (kind, more) => { gesture = { kind, pointer: e.pointerId, point, before: marks, past: [...past], future: [...future], ...more }; };
    const pick = (mark) => {
      selected = mark;
      fresh = null;
      refresh();
      if (mark) begin('move', { origin: mark });
    };
    if (handle === 'turn' && selected) {
      const [x, y] = middleOf(frameOf(selected, scale));
      const toward = (event) => Math.atan2(exactly(event)[1] - y, exactly(event)[0] - x);
      begin('turn', { origin: selected, toward, start: toward(e) });
    } else if (handle && selected) begin('resize', { handle, origin: selected });
    else if (tool === 'crop') {
      if (crop && isAt(crop, point, 0, scale)) pick(crop);
      else start();
    } else if (holds(point)) pick(selected);
    else if (tool === 'select') pick(under(point, true));
    else if (tool === 'text' || tool === 'step') {
      const there = under(point);
      if (there?.kind === tool) pick(there);
      else if (tool === 'step') start();
      // The click that ends one text does not begin another.
      else if (!wrote) type(point);
    } else start();
    if (!gesture) return;
    function start() {
      begin('new');
      remember();
      const mark = make(point, point);
      // There is one crop: a new one takes the place of the last.
      show([...(tool === 'crop' ? marks.filter((m) => m !== crop) : marks), mark], mark);
    }
    layer.setPointerCapture(e.pointerId);
  });

  layer.addEventListener('pointermove', (e) => {
    if (!gesture && !typing) {
      // What a press would take hold of.
      const point = at(e);
      const held = selected?.kind !== 'crop' && holds(point);
      const there = held || tool === 'crop' ? null : under(point, tool === 'select');
      layer.style.cursor = held ? 'move' : there ? 'pointer' : '';
    }
    if (gesture?.pointer !== e.pointerId) return;
    const point = at(e);
    if (gesture.kind !== 'new') {
      const by = [point[0] - gesture.point[0], point[1] - gesture.point[1]];
      const next = even(gesture.kind === 'move' ? moved(gesture.origin, by)
        : gesture.kind === 'turn' ? turnedBy(gesture.origin, gesture.toward(e) - gesture.start, e.shiftKey)
        : resized(gesture.origin, gesture.handle, by, scale, shot));
      // A click only picks; nothing has moved, so there is nothing to undo.
      if (!gesture.begun && alike(next, selected)) return;
      if (!gesture.begun) remember();
      gesture.begun = true;
      swap(next);
    } else {
      const next = { ...selected, to: point };
      if (tool === 'step') next.from = point;
      if (tool === 'draw') next.points = [...selected.points, ...e.getCoalescedEvents().map(at), point];
      swap(next);
    }
  });
  layer.addEventListener('pointerup', (e) => { if (gesture?.pointer === e.pointerId) settle(); });
  layer.addEventListener('pointercancel', (e) => { if (gesture?.pointer === e.pointerId) cancel(); });

  // The same without a pointer: Enter places a mark in view, the arrows move
  // it, and with Shift they size it.
  const act = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || gesture) return;
    const picked = !e.shiftKey && [...strip.querySelectorAll('[data-tool]')].find((b) => b.getAttribute('aria-keyshortcuts') === e.key.toUpperCase());
    if (picked) {
      e.preventDefault();
      return use(picked.dataset.tool);
    }
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]?.map((v) => v * step());
    // On a button, Enter presses it.
    if (e.key === 'Enter' && e.target === layer && selected?.kind === 'text') {
      e.preventDefault();
      type(selected.from, selected);
    } else if ((e.key === '[' || e.key === ']') && selected && canTurn(selected)) {
      e.preventDefault();
      remember();
      swap(turnedBy(selected, (e.key === ']' ? 1 : -1) * Math.PI / 12, true));
    } else if (e.key === 'Enter' && e.target === layer && tool !== 'select' && tool !== 'draw') {
      e.preventDefault();
      // Enter after cropping means "yes, that", not another crop.
      if (tool === 'crop' && cropOf(marks)) return;
      const r = img.getBoundingClientRect();
      const [x, y] = at({ clientX: (Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2, clientY: (Math.max(r.top, bar.offsetHeight) + Math.min(r.bottom, strip.getBoundingClientRect().top)) / 2 });
      if (tool === 'text') return type([x, y]);
      // A crop starts near the whole picture; anything else, in the middle.
      const [dx, dy] = tool === 'step' ? [0, 0] : [8 * step(), 2 * step()];
      const mark = tool === 'crop' ? make([shot.width * 0.1, shot.height * 0.1], [shot.width * 0.9, shot.height * 0.9])
        : make([clamp(x - dx, shot.width), clamp(y - dy, shot.height)], [clamp(x + dx, shot.width), clamp(y + dy, shot.height)]);
      remember();
      show([...marks, mark], mark);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
      e.preventDefault();
      drop();
    } else if (by && selected) {
      e.preventDefault();
      // Not through nothing to the other side, where it would cover another spot.
      const { w, h } = frameOf(selected, scale);
      const [cos, sin] = [Math.cos(selected.angle ?? 0), Math.sin(selected.angle ?? 0)];
      const [across, down] = [by[0] * cos + by[1] * sin, by[1] * cos - by[0] * sin];
      if (e.shiftKey && !['arrow', 'text', 'step'].includes(selected.kind) && ((across < 0 && w + across < 1) || (down < 0 && h + down < 1))) return;
      const next = even(e.shiftKey ? resized(selected, selected.kind === 'arrow' ? 'to' : 'se', by, scale, shot) : moved(selected, by));
      if (tiny(next) || alike(next, selected)) return;
      remember();
      swap(next);
      reveal();
    } else if (e.key === '.' || e.key === ',') {
      const drawn = marks.filter((m) => m.kind !== 'crop');
      if (!drawn.length) return;
      e.preventDefault();
      const from = drawn.indexOf(selected);
      const i = e.key === '.' ? (from + 1) % drawn.length : (Math.max(from, 0) - 1 + drawn.length) % drawn.length;
      use('select');
      selected = drawn[i];
      refresh();
      reveal();
      note.textContent = `${strip.querySelector(`[data-tool="${selected.kind}"] span`).textContent}, ${i + 1} of ${drawn.length}. ${note.textContent}`;
    }
  };
  // Clear of the bars, which stay at the top and the bottom.
  const reveal = () => {
    outline.style.scrollMarginTop = `${bar.offsetHeight + 8}px`;
    outline.style.scrollMarginBottom = `${innerHeight - strip.getBoundingClientRect().top + 8}px`;
    outline.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  layer.addEventListener('dblclick', (e) => {
    if (e.target === typing) return;
    const mark = under(at(e), true);
    if (mark?.kind !== 'text') return;
    settle();
    selected = mark;
    type(mark.from, mark);
  });

  function use(name) {
    settle();
    tool = name;
    selected = tool === 'crop' ? cropOf(marks) : null;
    refresh();
  }
  strip.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (button?.dataset.tool) use(button.dataset.tool);
    else if (button?.dataset.size) {
      settle();
      size = Number(button.dataset.size);
      localStorage.setItem('size', size);
      restyle({ size });
    } else if (button?.dataset.color) {
      settle();
      color = button.dataset.color;
      localStorage.setItem('color', color);
      restyle({ name: color, color: shadeOf(subject(), color) });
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
    const { w, h } = keptOf(marks, scale, shot);
    await swapImage(marks.length ? URL.createObjectURL(blob) : whole);
    onPicture({ width: w, height: h, bytes: blob.size });
  };

  let turning = Promise.resolve();
  const turn = (next, mark) => { turning = turning.then(() => setOn(next, mark)).catch((e) => console.error(e)); };

  // While the capture is under its marks, the browser's own menu, drag and
  // print could still hand it over without them, so they are held back.
  const setSettled = (value) => {
    settled = value;
    img.parentElement.classList.toggle('unsettled', !value);
  };

  const setTools = (open) => {
    on = open;
    strip.hidden = !open;
    layer.classList.toggle('on', open);
    layer.tabIndex = open ? 0 : -1;
    toggle.setAttribute('aria-pressed', String(open));
  };

  // `mark` is one to pick at once.
  async function setOn(next, mark = null) {
    if (next === on) return;
    if (next) {
      // The marks go over the picture before it turns back into the capture.
      render();
      setSettled(false);
      await swapImage(whole);
      onPicture({ width: shot.width, height: shot.height });
      // With something there already, a click should find it.
      if (marks.some((m) => m.kind !== 'crop')) tool = 'select';
      selected = marks.includes(mark) ? mark : null;
      setTools(true);
      refresh();
      layer.focus({ preventScroll: true });
      return;
    }
    settle();
    // The tools go at once. The marks stay over the capture, which is still held
    // back, until the picture with them in it is ready: seconds, for a long page.
    selected = null;
    setTools(false);
    outline.hidden = true;
    toggle.focus({ preventScroll: true });
    try {
      await during('Finishing the picture…', showResult);
    } catch (e) {
      // Marking up again, with the marks on screen: nothing is lost or let out.
      console.error(e);
      setTools(true);
      refresh();
      note.textContent = 'The marks could not be drawn onto the picture. Try again.';
      return;
    }
    sheet.replaceChildren();
    setSettled(true);
  }

  toggle.addEventListener('click', () => turn(!on));
  // Done is not final: a click on a mark in the finished picture opens it again.
  const frame = img.parentElement;
  const finished = (e) => (e.target === img && settled ? under(at(e)) : null);
  frame.addEventListener('click', (e) => {
    const mark = finished(e);
    if (!mark) return;
    e.stopPropagation();
    turn(true, mark);
  }, true);
  img.addEventListener('pointermove', (e) => { img.style.cursor = finished(e) ? 'pointer' : ''; });
  strip.querySelector('.done').addEventListener('click', () => turn(false));
  // Fit, 100%, a new window size or another display: drawn again to match.
  new ResizeObserver(() => { if (!settled && (marks.length || typing)) render(); }).observe(img);

  addEventListener('keydown', (e) => {
    // Not while the picture on show is still being made.
    if ((!on && !settled) || e.target.closest?.('dialog, input:not([type="range"])')) return;
    if (!on) {
      if (e.key.toLowerCase() !== 'e' || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('[popover]:popover-open')) return;
      e.preventDefault();
      turn(true);
    } else if (e.key === 'Escape') {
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
  turning = showResult().catch((e) => {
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
