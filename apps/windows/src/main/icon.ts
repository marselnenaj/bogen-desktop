// Bogen's mark for Windows, drawn in code: the tray icon at the notification area's sizes, and the app icon (.ico) for
// Bogen.exe, the installer, the Start menu and .bogen files. No binary asset to keep in step with the mark, nothing
// taken from another product's logo.
//
// The mark, from apps/editor/public/icons/icon.svg (viewBox 0 0 102 100) as apps/macos/build/icon.svg colours it: a blue
// page (#2b3df2) with a darker folded corner (#1b27a8), and a light chevron and underscore (#f4f2ec), a prompt. In
// colour, unlike the Mac's black template glyph, because the Windows notification area shows icons as they are, on a
// light or a dark taskbar; the blue page reads on both.
//
// Sizes: the notification area uses the small-icon size, 16 px at 100 % scaling, 20 at 125 %, 24 at 150 %, 32 at 200 %;
// Electron picks the representation for the display's scale factor. The .ico carries 16 to 256 px, PNG-compressed
// (valid since Windows Vista). Pure: tests decode the PNGs and the ICO on any OS.

import { deflateSync } from 'node:zlib';

type Pt = readonly [number, number];

const PAGE: readonly Pt[] = [[10, 4], [66, 4], [92, 30], [92, 96], [10, 96]];
/** The folded corner, clockwise in screen space. */
const FOLD: readonly Pt[] = [[66, 4], [92, 30], [66, 30]];
const CHEVRON: readonly Pt[] = [[26, 48], [48, 64], [26, 80]];
const CHEVRON_WIDTH = 10.5;
const UNDERSCORE = { x: 55, y: 73, w: 25, h: 10.5 };
const MARK = { x0: 10, y0: 4, w: 82, h: 92 };

export const COLORS = { page: [0x2b, 0x3d, 0xf2], fold: [0x1b, 0x27, 0xa8], glyph: [0xf4, 0xf2, 0xec] } as const;
export const TRAY_SIZES = [16, 20, 24, 32] as const;
export const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256] as const;

function insideConvex(poly: readonly Pt[], x: number, y: number): boolean {
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i]!;
    const [bx, by] = poly[(i + 1) % poly.length]!;
    if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) < 0) return false;
  }
  return true;
}

function distToSegment(x: number, y: number, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy));
}

function nearPolyline(line: readonly Pt[], x: number, y: number, half: number): boolean {
  for (let i = 0; i + 1 < line.length; i++) if (distToSegment(x, y, line[i]!, line[i + 1]!) <= half) return true;
  return false;
}

/** The colour of a point of the mark (in its own units), or null outside it. */
export function markColor(x: number, y: number): readonly [number, number, number] | null {
  if (!insideConvex(PAGE, x, y)) return null;
  if (insideConvex(FOLD, x, y)) return COLORS.fold;
  if (nearPolyline(CHEVRON, x, y, CHEVRON_WIDTH / 2)) return COLORS.glyph;
  if (x >= UNDERSCORE.x && x <= UNDERSCORE.x + UNDERSCORE.w && y >= UNDERSCORE.y && y <= UNDERSCORE.y + UNDERSCORE.h) return COLORS.glyph;
  return COLORS.page;
}

/**
 * Straight (not premultiplied) RGBA pixels of the mark in a `px` square, 4 × 4 samples per pixel, fitted to the
 * height with a margin of 1/16 above and below (1 px at 16 px) and centred across.
 */
export function markRgba(px: number): Uint8Array {
  const out = new Uint8Array(px * px * 4);
  const margin = px / 16;
  const unit = (px - 2 * margin) / MARK.h;
  const left = (px - MARK.w * unit) / 2;
  const top = (px - MARK.h * unit) / 2;
  const n = 4;
  for (let row = 0; row < px; row++) {
    for (let col = 0; col < px; col++) {
      let r = 0, g = 0, b = 0, hits = 0;
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const c = markColor(MARK.x0 + (col + (sx + 0.5) / n - left) / unit, MARK.y0 + (row + (sy + 0.5) / n - top) / unit);
          if (!c) continue;
          r += c[0]; g += c[1]; b += c[2]; hits++;
        }
      }
      const at = (row * px + col) * 4;
      if (hits) {
        out[at] = Math.round(r / hits);
        out[at + 1] = Math.round(g / hits);
        out[at + 2] = Math.round(b / hits);
        out[at + 3] = Math.round((hits / (n * n)) * 255);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- PNG and ICO

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, sum]);
}

/** An RGBA PNG of `px` × `px` pixels. */
export function rgbaPng(px: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(px, 0);
  ihdr.writeUInt32BE(px, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(px * (1 + px * 4));
  for (let row = 0; row < px; row++) {
    raw[row * (1 + px * 4)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + row * px * 4, px * 4).copy(raw, row * (1 + px * 4) + 1);
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())]);
}

export const markPng = (px: number): Buffer => rgbaPng(px, markRgba(px));

/** The tray icon's representations for nativeImage.addRepresentation: 16 px is scale 1, 32 px is scale 2. */
export function trayRepresentations(): { scaleFactor: number; width: number; height: number; png: Buffer }[] {
  return TRAY_SIZES.map((px) => ({ scaleFactor: px / 16, width: 16, height: 16, png: markPng(px) }));
}

/** A .ico file with one PNG image per size (ICONDIR, ICONDIRENTRY × n, then the PNGs). */
export function icoFile(sizes: readonly number[] = ICO_SIZES): Buffer {
  const images = sizes.map((px) => ({ px, png: markPng(px) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = Buffer.alloc(16 * images.length);
  let offset = 6 + entries.length;
  images.forEach(({ px, png }, i) => {
    const e = i * 16;
    entries[e] = px >= 256 ? 0 : px;
    entries[e + 1] = px >= 256 ? 0 : px;
    entries[e + 2] = 0;
    entries[e + 3] = 0;
    entries.writeUInt16LE(1, e + 4);
    entries.writeUInt16LE(32, e + 6);
    entries.writeUInt32LE(png.length, e + 8);
    entries.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([header, entries, ...images.map((i) => i.png)]);
}
