// What a PNG says about itself, read and written without touching its pixels.
const SIGNATURE = 8;
const IHDR = 25; // length, type, 13 bytes of data, checksum

export async function pngSize(blob) {
  const view = new DataView(await blob.slice(16, 24).arrayBuffer());
  return [view.getUint32(0), view.getUint32(4)];
}

// The display's own colour profile, which Chrome tags some captures with, as the
// part of the PNG that holds it. Apps that ignore it show the picture duller
// than the page was.
export async function profileOf(blob) {
  for (let at = SIGNATURE; at + 8 <= blob.size;) {
    const view = new DataView(await blob.slice(at, at + 8).arrayBuffer());
    const type = String.fromCharCode(...new Uint8Array(view.buffer, 4, 4));
    const end = at + view.getUint32(0) + 12;
    if (type === 'iCCP') return blob.slice(at, end);
    if (type === 'IDAT') return null;
    at = end;
  }
  return null;
}

// The same PNG, tagged with a profile it lacks.
export function withProfile(blob, profile) {
  const head = SIGNATURE + IHDR;
  return new Blob([blob.slice(0, head), profile, blob.slice(head)], { type: 'image/png' });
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
  const head = SIGNATURE + IHDR;
  return new Blob([blob.slice(0, head), chunk, blob.slice(head)], { type: 'image/png' });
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
