import { withScale } from './png.js';

// Drawing only. A mark is { kind, from, to, points, text, size, angle, color, opacity, base }
// in image pixels; the viewer's preview and the exported picture both come from
// drawMark, so they cannot differ.

const LINE = 3;
const HEAD = 14;
const FONT = 20;
// A numbered step is a disc this wide.
const DISC = 28;
// One cell of a redaction's mosaic.
const CELL = 8;

const measure = new OffscreenCanvas(1, 1).getContext('2d');
const font = (scale) => `600 ${FONT * scale}px system-ui, sans-serif`;

// Whole pixels, outwards, so no sliver of what a cover hides shows at an edge.
const outwards = (points, pad = 0) => {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const x = Math.floor(xs.reduce((a, b) => Math.min(a, b)) - pad);
  const y = Math.floor(ys.reduce((a, b) => Math.min(a, b)) - pad);
  return { x, y, w: Math.ceil(xs.reduce((a, b) => Math.max(a, b)) + pad) - x, h: Math.ceil(ys.reduce((a, b) => Math.max(a, b)) + pad) - y };
};

export const turned = ([x, y], [cx, cy], angle) => {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos];
};
const cornersOf = ({ x, y, w, h }) => [[x, y], [x + w, y], [x, y + h], [x + w, y + h]];
export const middleOf = ({ x, y, w, h }) => [x + w / 2, y + h / 2];

// How heavy its lines or letters are; a mark stored before there was a choice
// has none.
export const sizeOf = (mark) => mark.size ?? 1;

// The box a mark is sized and turned by, before turning and without the room
// its lines need.
export function frameOf(mark, scale) {
  if (mark.kind === 'text') {
    const unit = scale * mark.size;
    measure.font = font(unit);
    return { x: mark.from[0], y: mark.from[1], w: measure.measureText(mark.text).width, h: FONT * 1.3 * unit };
  }
  if (mark.kind === 'step') {
    const side = DISC * scale * mark.size;
    return { x: mark.from[0] - side / 2, y: mark.from[1] - side / 2, w: side, h: side };
  }
  const points = mark.points ?? [mark.from, mark.to];
  const least = (i) => points.reduce((v, p) => Math.min(v, p[i]), Infinity);
  const most = (i) => points.reduce((v, p) => Math.max(v, p[i]), -Infinity);
  const [x, y] = [least(0), least(1)];
  return { x, y, w: most(0) - x, h: most(1) - y };
}

// Everything a mark paints falls inside this.
export function boundsOf(mark, scale) {
  const frame = frameOf(mark, scale);
  const room = { arrow: HEAD, box: LINE * 2, draw: LINE * 2, text: LINE, step: LINE }[mark.kind] ?? 0;
  const { x, y, w, h } = outwards(cornersOf(frame), room * scale * sizeOf(mark));
  if (!mark.angle) return { x, y, w, h };
  return outwards(cornersOf({ x, y, w, h }).map((p) => turned(p, middleOf(frame), mark.angle)));
}

// A redaction stays level, as the slanted edge of a turned one would only half
// cover the pixels along it. An arrow turns by its ends.
export const canTurn = ({ kind }) => ['highlight', 'box', 'draw', 'text'].includes(kind);

const toLine = ([px, py], [ax, ay], [bx, by]) => {
  const [dx, dy] = [bx - ax, by - ay];
  const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};

// Whether a mark is at this point, give or take `reach`. A box is only its
// line, so what it frames can still be drawn on, unless `inside` counts too.
export function isAt(mark, point, reach, scale, inside = false) {
  const line = LINE * scale * sizeOf(mark);
  if (mark.kind === 'arrow') return toLine(point, mark.from, mark.to) <= reach + line;
  const frame = frameOf(mark, scale);
  const p = turned(point, middleOf(frame), -(mark.angle ?? 0));
  if (mark.kind === 'draw' && !inside) return mark.points.some((to, i) => toLine(p, mark.points[Math.max(0, i - 1)], to) <= reach + line);
  const within = (by) => p[0] >= frame.x - by && p[0] <= frame.x + frame.w + by && p[1] >= frame.y - by && p[1] <= frame.y + frame.h + by;
  return within(reach) && (mark.kind !== 'box' || inside || !within(-reach - line));
}

// Where a mark can be taken hold of to size it, before turning: the two ends of
// an arrow, the four corners of anything else.
export function handlesOf(mark, scale) {
  if (mark.kind === 'arrow') return [['from', mark.from], ['to', mark.to]];
  const corners = cornersOf(frameOf(mark, scale));
  return ['nw', 'ne', 'sw', 'se'].map((name, i) => [name, corners[i]]);
}

// A mark with one of those moved by so much; the opposite one stays put.
export function resized(mark, handle, [dx, dy], scale, { width, height }) {
  // Inside the picture, unless it was already outside.
  const pull = ([x, y]) => [
    Math.min(Math.max(x + dx, Math.min(x, 0)), Math.max(x, width)),
    Math.min(Math.max(y + dy, Math.min(y, 0)), Math.max(y, height)),
  ];
  if (mark.kind === 'arrow') return { ...mark, [handle]: pull(mark[handle]) };
  const angle = mark.angle ?? 0;
  const { x, y, w, h } = frameOf(mark, scale);
  const centre = middleOf({ x, y, w, h });
  const side = [handle.includes('w') ? -1 : 1, handle.includes('n') ? -1 : 1];
  const was = [side[0] * w, side[1] * h];
  const corner = (sign) => turned([centre[0] + sign * was[0] / 2, centre[1] + sign * was[1] / 2], centre, angle);
  const fixed = corner(-1);
  const to = pull(corner(1));
  // From the fixed corner to the moved one, as if the mark were level.
  let now = turned([to[0] - fixed[0], to[1] - fixed[1]], [0, 0], -angle).map((v, i) => (was[i] ? v : 0));
  let { size } = mark;
  if (mark.kind === 'text' || mark.kind === 'step') {
    // These keep their proportions, so the direction pulled furthest decides.
    const [px, py] = now.map((v, i) => v / was[i]);
    size = Math.min(Math.max(mark.size * (Math.abs(px - 1) > Math.abs(py - 1) ? px : py), 0.5), 12);
    now = was.map((v) => v * size / mark.size);
  }
  // Never quite flat: a drawing with no width could not be widened again.
  const ratio = now.map((v, i) => (was[i] ? v / was[i] || 0.01 : 1));
  const half = turned([now[0] / 2, now[1] / 2], [0, 0], angle);
  const move = (p) => p.map((v, i) => fixed[i] + half[i] + (v - centre[i]) * ratio[i]);
  return { ...mark, size, from: move(mark.from), to: move(mark.to), points: mark.points?.map(move) };
}

// The visible pixels along the outside edge of a cover. Kept per mark, which
// never changes, as dragging one cover asks again about all the others.
const rings = new WeakMap();
function ring(source, mark, { width, height }) {
  if (rings.has(mark)) return rings.get(mark);
  const { x, y, w, h } = boundsOf(mark, 1);
  const strips = [];
  for (const [x0, y0, x1, y1] of [[x, y - 1, x + w, y], [x, y + h, x + w, y + h + 1], [x - 1, y, x, y + h], [x + w, y, x + w + 1, y + h]]) {
    const [sx, sy] = [Math.max(x0, 0), Math.max(y0, 0)];
    const [sw, sh] = [Math.min(x1, width) - sx, Math.min(y1, height) - sy];
    if (sw < 1 || sh < 1) continue;
    const ctx = new OffscreenCanvas(sw, sh).getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);
    strips.push({ sx, sy, sw, data: ctx.getImageData(0, 0, sw, sh).data });
  }
  rings.set(mark, strips);
  return strips;
}

// The commonest colour around a cover or a highlight: the page behind it. Pixels under any
// other cover, or cropped away, are left out, so a tile never takes its shade
// from something hidden.
export function surround(source, mark, marks, size) {
  const others = marks.filter((m) => m.kind === 'redact' && m !== mark).map((m) => boundsOf(m, 1));
  const kept = keptOf(marks, 1, size);
  const within = (o, px, py) => px >= o.x && px < o.x + o.w && py >= o.y && py < o.y + o.h;
  const counts = new Map();
  for (const { sx, sy, sw, data } of ring(source, mark, size)) {
    for (let i = 0; i < data.length; i += 4) {
      const px = sx + (i / 4) % sw;
      const py = sy + Math.floor(i / 4 / sw);
      if (!within(kept, px, py) || others.some((o) => within(o, px, py))) continue;
      const key = data[i] << 16 | data[i + 1] << 8 | data[i + 2];
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  let best = 0xffffff;
  for (const [key, n] of counts) if (n > (counts.get(best) ?? 0)) best = key;
  return [best >> 16, best >> 8 & 255, best & 255];
}

// 0 to 1, always the same for the same cell.
const scatter = (x, y) => {
  let n = Math.imul(x + 1, 374761393) + Math.imul(y + 1, 668265263);
  n = Math.imul(n ^ n >>> 13, 1274126177);
  return ((n ^ n >>> 16) >>> 0) / 2 ** 32;
};

// Every pixel solid, in one of the colours given; it repeats after 32 cells.
function solidCover(ctx, colors, cell) {
  const side = 32;
  const tile = new OffscreenCanvas(side * cell, side * cell);
  const own = tile.getContext('2d', { alpha: false });
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      own.fillStyle = colors[Math.floor(scatter(x, y) * colors.length)];
      own.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  return ctx.createPattern(tile, 'repeat');
}

// What a redaction covers is replaced, whatever its opacity: every pixel is
// written solid, and opacity only sets how far the mosaic stands out from the
// page colour around it. It is a fixed pattern, never the picture's own pixels
// made coarse: pixelated and blurred text can be recovered (Hill et al., PoPETs
// 2016).
function tile(ctx, { base, opacity }, { x, y, w, h }, scale) {
  // Even at its faintest a reader can tell that something was taken out.
  const strength = 0.4 + 0.6 * opacity;
  const light = isLight(base);
  const shades = [0.16, 0.2, 0.24, 0.28].map((by) => `rgb(${base.map((v) => Math.round(v + ((light ? 0 : 255) - v) * by * strength)).join(' ')})`);
  // From its own corner, so it moves with the mark; not smoothed, so no edge of
  // a cell is a colour of its own.
  ctx.translate(x, y);
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = solidCover(ctx, shades, Math.max(1, Math.round(CELL * scale)));
  ctx.fillRect(0, 0, w, h);
}

function arrow({ from: [x0, y0], to: [x1, y1] }, scale) {
  const length = Math.hypot(x1 - x0, y1 - y0) || 1;
  const head = Math.min(HEAD * scale, length);
  const [ux, uy] = [(x1 - x0) / length, (y1 - y0) / length];
  const [bx, by] = [x1 - ux * head, y1 - uy * head];
  const path = new Path2D();
  const half = LINE * scale / 2;
  const wing = head * 0.5;
  path.moveTo(x0 - uy * half, y0 + ux * half);
  path.lineTo(bx - uy * half, by + ux * half);
  path.lineTo(bx - uy * wing, by + ux * wing);
  path.lineTo(x1, y1);
  path.lineTo(bx + uy * wing, by - ux * wing);
  path.lineTo(bx + uy * half, by - ux * half);
  path.lineTo(x0 + uy * half, y0 - ux * half);
  path.closePath();
  return path;
}

// How much of the picture a mark lets through; a redaction, none.
export const alphaOf = (mark) => (mark.kind === 'redact' ? 1 : mark.opacity);

const isLight = ([r, g, b]) => r * 0.299 + g * 0.587 + b * 0.114 > 128;

// A highlighter colours the paper, never the ink, so the text stays sharp: it
// darkens a light page and lights up a dark one.
export const blendOf = (mark) => (mark.kind !== 'highlight' ? 'normal' : isLight(mark.base ?? [255, 255, 255]) ? 'multiply' : 'screen');

// An edge the other way from the colour keeps a mark legible on any page.
export const edgeOf = (color) => (Number(/^oklch\(([\d.]+)/.exec(color)?.[1]) > 0.8 ? '#000' : '#fff');

function shape(ctx, mark, scale) {
  if (mark.kind === 'highlight') {
    const { x, y, w, h } = outwards([mark.from, mark.to]);
    // Deep enough on a dark page for its pale text.
    ctx.fillStyle = blendOf(mark) === 'screen' ? `color-mix(in oklab, ${mark.color} 45%, black)` : mark.color;
    ctx.fillRect(x, y, w, h);
    return;
  }
  const halo = edgeOf(mark.color);
  ctx.fillStyle = ctx.strokeStyle = halo;
  scale *= sizeOf(mark);
  if (mark.kind === 'text') {
    ctx.font = font(scale);
    ctx.textBaseline = 'top';
    const [x, y] = [mark.from[0], mark.from[1] + FONT * 0.15 * scale];
    ctx.lineWidth = LINE * 1.5 * scale;
    ctx.strokeText(mark.text, x, y);
    ctx.fillStyle = mark.color;
    ctx.fillText(mark.text, x, y);
    return;
  }
  if (mark.kind === 'step') {
    const [x, y] = mark.from;
    const disc = new Path2D();
    disc.arc(x, y, DISC * scale / 2, 0, 2 * Math.PI);
    ctx.lineWidth = 2 * scale;
    ctx.stroke(disc);
    ctx.fillStyle = mark.color;
    ctx.fill(disc);
    ctx.fillStyle = halo;
    // Two figures and more still fit inside the disc.
    ctx.font = font(scale * Math.min(1, 1.6 / mark.text.length) * 0.8);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const { actualBoundingBoxAscent: up, actualBoundingBoxDescent: down } = ctx.measureText(mark.text);
    ctx.fillText(mark.text, x, y + (up - down) / 2);
    return;
  }
  if (mark.kind === 'arrow') {
    const path = arrow(mark, scale);
    ctx.lineWidth = 2 * scale;
    ctx.stroke(path);
    ctx.fillStyle = mark.color;
    ctx.fill(path);
    return;
  }
  const path = new Path2D();
  if (mark.kind === 'box') {
    const { x, y, w, h } = outwards([mark.from, mark.to]);
    path.roundRect(x, y, w, h, Math.min(4 * scale, w / 2, h / 2));
  } else {
    const [first, ...rest] = mark.points;
    path.moveTo(...first);
    // Through the midpoints, which rounds the corners between samples.
    rest.forEach(([x, y], i) => {
      const next = rest[i + 1];
      if (next) path.quadraticCurveTo(x, y, (x + next[0]) / 2, (y + next[1]) / 2);
      else path.lineTo(x, y);
    });
  }
  ctx.lineWidth = (LINE + 2) * scale;
  ctx.stroke(path);
  ctx.strokeStyle = mark.color;
  ctx.lineWidth = LINE * scale;
  ctx.stroke(path);
}

// Draws one mark on a context whose units are image pixels.
export function drawMark(ctx, mark, scale) {
  ctx.save();
  ctx.lineCap = ctx.lineJoin = 'round';
  if (mark.angle) {
    const [x, y] = middleOf(frameOf(mark, scale));
    ctx.translate(x, y);
    ctx.rotate(mark.angle);
    ctx.translate(-x, -y);
  }
  if (mark.kind === 'redact') tile(ctx, mark, boundsOf(mark, scale), scale);
  else shape(ctx, mark, scale);
  ctx.restore();
}

export const cropOf = (marks) => marks.find((m) => m.kind === 'crop') ?? null;

// The part of a picture its crop keeps: all of it without one.
export function keptOf(marks, scale, { width, height }) {
  const crop = cropOf(marks);
  return crop ? boundsOf(crop, scale) : { x: 0, y: 0, w: width, h: height };
}

// The capture with its marks in the pixels, as a new PNG.
export async function flatten({ blob, scale: saved }, marks) {
  const scale = saved ?? 1;
  const bitmap = await createImageBitmap(blob);
  const kept = keptOf(marks, scale, bitmap);
  const canvas = new OffscreenCanvas(kept.w, kept.h);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.translate(-kept.x, -kept.y);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  for (const mark of marks) {
    if (mark.kind === 'crop') continue;
    if (alphaOf(mark) === 1 && blendOf(mark) === 'normal') {
      drawMark(ctx, mark, scale);
      continue;
    }
    // Drawn whole first: the overlaps inside a mark must not show through it.
    const { x, y, w, h } = boundsOf(mark, scale);
    const apart = new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
    const own = apart.getContext('2d');
    own.translate(-x, -y);
    drawMark(own, mark, scale);
    ctx.save();
    ctx.globalAlpha = alphaOf(mark);
    // Canvas calls the plain mode source-over.
    if (blendOf(mark) !== 'normal') ctx.globalCompositeOperation = blendOf(mark);
    ctx.drawImage(apart, x, y);
    ctx.restore();
  }
  return withScale(await canvas.convertToBlob({ type: 'image/png' }), scale);
}
