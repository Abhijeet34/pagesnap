import { pngSize } from './png.js';

// The longest page a PDF may have, in points.
const LONGEST = 14400;

// A PNG's own packed pixels, where a PDF can hold them as they are: 8-bit RGB,
// not interlaced, with no profile that would be lost. Null for any other PNG.
async function packedIn(blob) {
  const file = new DataView(await blob.arrayBuffer());
  const [depth, type, interlaced] = [24, 25, 28].map((at) => file.getUint8(at));
  if (depth !== 8 || type !== 2 || interlaced) return null;
  const parts = [];
  for (let at = 33; at + 8 <= file.byteLength;) {
    const length = file.getUint32(at);
    const name = String.fromCharCode(...[4, 5, 6, 7].map((i) => file.getUint8(at + i)));
    if (name === 'iCCP' || name === 'tRNS') return null;
    if (name === 'IDAT') parts.push(new Uint8Array(file.buffer, at + 8, length));
    at += length + 12;
  }
  return parts.length ? new Blob(parts) : null;
}

// The picture's RGB, packed as PDF and PNG both do it: each row is stored as its
// difference from the one above, then deflated. Read in bands, as a long
// capture is over 400 MB unpacked.
async function pack(bitmap) {
  const { width, height } = bitmap;
  const rows = 256;
  const ctx = new OffscreenCanvas(width, rows).getContext('2d', { willReadFrequently: true });
  let above = new Uint8Array(width * 4);
  let y = 0;
  const bands = new ReadableStream({
    pull(controller) {
      if (y >= height) return controller.close();
      const tall = Math.min(rows, height - y);
      // White first, as a PDF has no alpha.
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, rows);
      ctx.drawImage(bitmap, 0, -y);
      const { data } = ctx.getImageData(0, 0, width, tall);
      const out = new Uint8Array(tall * (width * 3 + 1));
      let to = 0;
      for (let row = 0; row < tall; row++) {
        const line = data.subarray(row * width * 4, (row + 1) * width * 4);
        out[to++] = 2; // "Up"
        for (let i = 0; i < line.length; i += 4) {
          out[to++] = line[i] - above[i];
          out[to++] = line[i + 1] - above[i + 1];
          out[to++] = line[i + 2] - above[i + 2];
        }
        above = line;
      }
      y += tall;
      controller.enqueue(out);
    },
  });
  return new Response(bands.pipeThrough(new CompressionStream('deflate'))).blob();
}

// One page the size the picture has on screen, with every pixel exact. It names
// no author, title, program or date.
export async function pdfOf(blob, scale) {
  const [width, height] = await pngSize(blob);
  let pixels = await packedIn(blob);
  if (!pixels) {
    const bitmap = await createImageBitmap(blob);
    pixels = await pack(bitmap);
    bitmap.close();
  }

  // 96 CSS pixels and 72 points are both an inch.
  const point = Math.min(0.75 / scale, LONGEST / Math.max(width, height));
  const [w, h] = [width * point, height * point].map((v) => Number(v.toFixed(3)));
  const draw = `q ${w} 0 0 ${h} 0 0 cm /I Do Q`;
  const objects = [
    ['<< /Type /Catalog /Pages 2 0 R >>'],
    ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /I 5 0 R >> >> /Contents 4 0 R >>`],
    [`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`],
    [`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns ${width} >> /Length ${pixels.size} >>\nstream\n`, pixels, '\nendstream'],
  ];

  const parts = [];
  let at = 0;
  const offsets = [];
  const add = (part) => {
    parts.push(part);
    at += part.size ?? part.length; // every string here is ASCII
  };
  add('%PDF-1.4\n');
  // A comment of high bytes, which tells other software the file is binary.
  add(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  objects.forEach((body, i) => {
    offsets.push(at);
    add(`${i + 1} 0 obj\n`);
    body.forEach(add);
    add('\nendobj\n');
  });
  const table = at;
  add(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  add(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
