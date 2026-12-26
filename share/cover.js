// The cover: the mosaic that stands for what is not to be seen, in a redaction
// and around the product. It looks like pixelation but is a fixed pattern, so
// there is nothing of what it hides to work back from.

// 0 to 1, always the same for the same cell.
const scatter = (x, y) => {
  let n = Math.imul(x + 1, 374761393) + Math.imul(y + 1, 668265263);
  n = Math.imul(n ^ n >>> 13, 1274126177);
  return ((n ^ n >>> 16) >>> 0) / 2 ** 32;
};

// Every pixel solid, in one of the colours given; it repeats after 32 cells.
export function solidCover(ctx, colors, cell) {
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

// Decoration: cells of the canvas's own text colour over all of it. `density`
// says how many are there at a place, 0 to 1 across and down.
export function paintCover(canvas, density) {
  const [w, h] = [canvas.clientWidth, canvas.clientHeight];
  Object.assign(canvas, { width: w * devicePixelRatio, height: h * devicePixelRatio });
  const ctx = canvas.getContext('2d');
  ctx.scale(devicePixelRatio, devicePixelRatio);
  ctx.fillStyle = getComputedStyle(canvas).color;
  const cell = 8;
  for (let y = 0; y * cell < h; y++) {
    for (let x = 0; x * cell < w; x++) {
      if (scatter(x, y) >= density(x * cell / w, y * cell / h)) continue;
      ctx.globalAlpha = 0.06 + 0.2 * scatter(y, x + 99);
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
}
