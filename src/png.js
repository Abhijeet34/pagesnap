// What a PNG says about itself, read and written without touching its pixels.
const SIGNATURE = 8;
const IHDR = 25; // length, type, 13 bytes of data, checksum

// The chunk at `at`: its name, and where in this view it ends.
const chunkAt = (view, at) => ({ type: String.fromCharCode(...new Uint8Array(view.buffer, at + 4, 4)), end: at + view.getUint32(at) + 12 });

export async function pngSize(blob) {
  const view = new DataView(await blob.slice(16, 24).arrayBuffer());
  return [view.getUint32(0), view.getUint32(4)];
}

// The display's own colour profile, which Chrome tags some captures with, as the
// part of the PNG that holds it. Apps that ignore it show the picture duller
// than the page was.
export async function profileOf(blob) {
  for (let at = SIGNATURE; at + 8 <= blob.size;) {
    const { type, end } = chunkAt(new DataView(await blob.slice(at, at + 8).arrayBuffer()), 0);
    if (type === 'iCCP') return blob.slice(at, at + end);
    if (type === 'IDAT') return null;
    at += end;
  }
  return null;
}

// The packed pixels, where a PDF can hold them as they are: 8-bit RGB, not
// interlaced, with no profile that would be lost. Null for any other PNG.
export async function packedIn(blob) {
  const head = new DataView(await blob.slice(0, SIGNATURE + IHDR).arrayBuffer());
  const [depth, color, interlaced] = [24, 25, 28].map((at) => head.getUint8(at));
  if (depth !== 8 || color !== 2 || interlaced) return null;
  const file = new DataView(await blob.arrayBuffer());
  const parts = [];
  for (let at = SIGNATURE + IHDR; at + 8 <= file.byteLength;) {
    const { type, end } = chunkAt(file, at);
    if (type === 'iCCP' || type === 'tRNS') return null;
    if (type === 'IDAT') parts.push(new Uint8Array(file.buffer, at + 8, end - at - 12));
    at = end;
  }
  return parts.length ? new Blob(parts) : null;
}

// The same PNG with one more chunk, such as a profile it lacks.
export function withChunk(blob, chunk) {
  const head = SIGNATURE + IHDR;
  return new Blob([blob.slice(0, head), chunk, blob.slice(head)], { type: 'image/png' });
}

function crc32(bytes) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

// Records how many pixels make a point, as macOS screenshots do; without it a
// capture from a 2x display opens at twice its size, and soft, in other apps.
// Expects a PNG from a canvas or from Chrome, neither of which writes pHYs.
export function withScale(blob, scale) {
  const chunk = new DataView(new ArrayBuffer(21));
  const perMetre = Math.round((72 * scale) / 0.0254);
  chunk.setUint32(0, 9);
  chunk.setUint32(4, 0x70485973); // "pHYs"
  chunk.setUint32(8, perMetre);
  chunk.setUint32(12, perMetre);
  chunk.setUint8(16, 1);
  chunk.setUint32(17, crc32(new Uint8Array(chunk.buffer, 4, 13)));
  return withChunk(blob, chunk);
}

// The same for a JPEG from a canvas, which starts with a JFIF header.
export async function jpegWithScale(blob, scale) {
  const head = new DataView(await blob.slice(0, 18).arrayBuffer());
  if (head.getUint32(6) !== 0x4a464946) return blob; // not "JFIF"
  head.setUint8(13, 1); // dots per inch
  head.setUint16(14, Math.round(72 * scale));
  head.setUint16(16, Math.round(72 * scale));
  return new Blob([head, blob.slice(18)], { type: 'image/jpeg' });
}
