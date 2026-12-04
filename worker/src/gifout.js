// GIF output without per-request quantization or full-frame encoding.
//
// A "GIF base" is built once per (image, size): one palette for all frames
// (at most 248 colours; 7 slots are left for the request's text colours and
// one for transparency), each frame as palette indices, and each frame's
// LZW data pre-encoded in 16-row bands. Every band is its own LZW segment:
// it starts from an empty dictionary and ends with clear codes padded to a
// byte boundary, so bands can be copied into any frame as plain bytes.
//
// A request then writes the GIF by copying bands, re-encoding only the bands
// its text covers. Animated frames after the first are stored as changes
// from the previous frame (the rest transparent), and text pixels that
// didn't change are transparent too, so text costs little in those frames.
// A still image gets the reveal: the image, then each text box as a small
// frame of its own.

export const PALETTE_BG = 248; // colours for the image
const RESERVED = 7; // 248..254: text colours of the request
const TRANS = 255; // transparent index
const BAND = 16; // rows per band (one overlay cell row)

/* ------------------------------------------------------------ quantizing */

// weighted squared distance (green counts most)
const dist = (r1, g1, b1, r2, g2, b2) => {
  const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  return dr * dr * 2 + dg * dg * 4 + db * db * 3;
};

/**
 * Palette for RGBA frames, fed one at a time: their exact colours if there
 * are few enough, else median cut on a 5-bit histogram of (a sample of) their
 * pixels, refined once. finish() -> { palette: Uint8Array(n*3), n,
 * map(u32, i) -> index } where map takes a pixel of a Uint32Array view and
 * works for any colour.
 */
class PaletteBuilder {
  constructor(maxColors = PALETTE_BG) {
    this.max = maxColors;
    this.exact = new Map();
    this.ok = true;
    this.cnt = new Float64Array(32768); this.sr = new Float64Array(32768); this.sg = new Float64Array(32768); this.sb = new Float64Array(32768);
  }

  add(rgba) {
    const u = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.length >> 2);
    if (this.ok) {
      const exact = this.exact;
      let last = -1;
      for (let i = 0; i < u.length; i++) {
        const c = u[i] & 0xffffff;
        if (c === last) continue;
        last = c;
        if (!exact.has(c)) {
          if (exact.size >= this.max) { this.ok = false; break; }
          exact.set(c, exact.size);
        }
      }
    }
    // histogram of up to ~250k pixels a frame
    const { cnt, sr, sg, sb } = this;
    const step = Math.max(1, Math.floor(u.length / 250000));
    for (let i = 0; i < u.length; i += step) {
      const c = u[i], r = c & 255, g = (c >> 8) & 255, b = (c >> 16) & 255;
      const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      cnt[bin]++; sr[bin] += r; sg[bin] += g; sb[bin] += b;
    }
  }

  finish() {
    if (this.ok) {
      const exact = this.exact, n = Math.max(1, exact.size);
      const palette = new Uint8Array(n * 3);
      for (const [c, i] of exact) { palette[i * 3] = c & 255; palette[i * 3 + 1] = (c >> 8) & 255; palette[i * 3 + 2] = (c >> 16) & 255; }
      let lastC = -1, lastI = 0;
      const map = (u32, i) => {
        const c = u32[i] & 0xffffff;
        if (c !== lastC) { lastC = c; lastI = exact.get(c) ?? 0; }
        return lastI;
      };
      return { palette, n, map };
    }
    const { cnt, sr, sg, sb, max } = this;
    const bins = [];
    for (let i = 0; i < 32768; i++) if (cnt[i]) { bins.push(i); sr[i] /= cnt[i]; sg[i] /= cnt[i]; sb[i] /= cnt[i]; }

    // median cut on bins: split the box with the most pixels x widest range
    const boxOf = (list) => {
      let rmin = 255, rmax = 0, gmin = 255, gmax = 0, bmin = 255, bmax = 0, n = 0;
      for (const bin of list) {
        const r = sr[bin], g = sg[bin], b = sb[bin];
        if (r < rmin) rmin = r; if (r > rmax) rmax = r;
        if (g < gmin) gmin = g; if (g > gmax) gmax = g;
        if (b < bmin) bmin = b; if (b > bmax) bmax = b;
        n += cnt[bin];
      }
      const rr = rmax - rmin, gr = (gmax - gmin) * 1.2, br = (bmax - bmin) * 0.9;
      const range = Math.max(rr, gr, br);
      return { list, n, axis: range === gr ? sg : range === rr ? sr : sb, score: n * range };
    };
    const boxes = [boxOf(bins)];
    while (boxes.length < max) {
      let bi = -1, best = 0;
      for (let i = 0; i < boxes.length; i++) if (boxes[i].list.length > 1 && boxes[i].score > best) { best = boxes[i].score; bi = i; }
      if (bi < 0) break;
      const box = boxes[bi], ax = box.axis;
      box.list.sort((a, b) => ax[a] - ax[b]);
      const half = box.n / 2;
      let acc = 0, cut = 1;
      for (let i = 0; i < box.list.length - 1; i++) { acc += cnt[box.list[i]]; if (acc >= half) { cut = i + 1; break; } }
      boxes.splice(bi, 1, boxOf(box.list.slice(0, cut)), boxOf(box.list.slice(cut)));
    }
    let pal = boxes.map((bx) => {
      let n = 0, r = 0, g = 0, b = 0;
      for (const bin of bx.list) { const c = cnt[bin]; n += c; r += sr[bin] * c; g += sg[bin] * c; b += sb[bin] * c; }
      return [r / n, g / n, b / n];
    });

    // refine once: bins to their nearest colour, colours to the mean of their bins
    const assign = new Uint8Array(32768);
    for (const bin of bins) assign[bin] = nearestIn(pal, sr[bin], sg[bin], sb[bin]);
    const acc = pal.map(() => [0, 0, 0, 0]);
    for (const bin of bins) { const a = acc[assign[bin]], c = cnt[bin]; a[0] += sr[bin] * c; a[1] += sg[bin] * c; a[2] += sb[bin] * c; a[3] += c; }
    pal = pal.map((p, i) => (acc[i][3] ? [acc[i][0] / acc[i][3], acc[i][1] / acc[i][3], acc[i][2] / acc[i][3]] : p));
    const n = pal.length;
    const palette = new Uint8Array(n * 3);
    pal.forEach((p, i) => { palette[i * 3] = Math.round(p[0]); palette[i * 3 + 1] = Math.round(p[1]); palette[i * 3 + 2] = Math.round(p[2]); });
    // every 5-bit bin (sampled or not) to its nearest palette colour, lazily
    const lut = new Int16Array(32768).fill(-1);
    const map = (u32, i) => {
      const c = u32[i];
      const bin = ((c & 0xf8) << 7) | ((c >> 6) & 0x3e0) | ((c >> 19) & 0x1f);
      let v = lut[bin];
      if (v < 0) v = lut[bin] = nearestPal(palette, n, ((bin >> 10) << 3) + 4, (((bin >> 5) & 31) << 3) + 4, ((bin & 31) << 3) + 4);
      return v;
    };
    return { palette, n, map };
  }
}

function nearestIn(pal, r, g, b) {
  let bi = 0, bd = Infinity;
  for (let i = 0; i < pal.length; i++) {
    const p = pal[i], d = dist(p[0], p[1], p[2], r, g, b);
    if (d < bd) { bd = d; bi = i; }
  }
  return bi;
}

function nearestPal(palette, n, r, g, b) {
  let bi = 0, bd = Infinity;
  for (let i = 0, o = 0; i < n; i++, o += 3) {
    const dr = palette[o] - r, dg = palette[o + 1] - g, db = palette[o + 2] - b;
    const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
    if (d < bd) { bd = d; bi = i; }
  }
  return bi;
}

/* ------------------------------------------------------------------- LZW */

// min code size 8 throughout (256-entry palettes)
const CLEAR = 256, EOI = 257, FIRST = 258;
const HBITS = 13, HSIZE = 1 << HBITS, HMASK = HSIZE - 1;
// dictionary: open addressing, entries ((prefix << 8 | byte) + 1) << 12 | code
const table = new Int32Array(HSIZE);
let lzwBuf = new Uint8Array(1 << 16);

/**
 * LZW-encode a rectangle of indices (rows [y0, y1) x columns [x0, x1) of a
 * stride-wide array) as one self-contained segment: starts with an empty
 * dictionary (no clear code), ends with clear codes, a whole number of bytes.
 * Returns a view of a shared buffer (copy it to keep it).
 */
export function lzwSegment(src, stride, x0, x1, y0, y1) {
  const w = x1 - x0, n = w * (y1 - y0);
  // worst case 12 bits a pixel, plus the closing codes
  if (lzwBuf.length < n * 2 + 32) lzwBuf = new Uint8Array(n * 2 + 1024);
  const out = lzwBuf;
  if (n <= 0) return out.subarray(0, 0);
  let len = 0, acc = 0, bits = 0, size = 9, next = FIRST;
  table.fill(0);
  let cur = src[y0 * stride + x0];
  let p = y0 * stride + x0 + 1, end = y0 * stride + x1;
  for (let y = y0; y < y1; y++, p = y * stride + x0, end = p + w) {
    for (; p < end; p++) {
      const k = src[p];
      const key = ((cur << 8) | k) + 1;
      let h = Math.imul(key, 0x9e3779b1) >>> (32 - HBITS);
      let e;
      while ((e = table[h]) !== 0) {
        if ((e >>> 12) === key) break;
        h = (h + 1) & HMASK;
      }
      if (e !== 0) { cur = e & 4095; continue; }
      // emit cur
      acc |= cur << bits; bits += size;
      while (bits >= 8) { out[len++] = acc & 255; acc >>>= 8; bits -= 8; }
      if (next < 4096) {
        table[h] = (key << 12) | next;
        if (next === 1 << size) size++;
        next++;
      } else {
        acc |= CLEAR << bits; bits += size;
        while (bits >= 8) { out[len++] = acc & 255; acc >>>= 8; bits -= 8; }
        size = 9; next = FIRST;
        table.fill(0);
      }
      cur = k;
    }
  }
  // last code; then the decoder, one entry behind, may widen its codes
  acc |= cur << bits; bits += size;
  while (bits >= 8) { out[len++] = acc & 255; acc >>>= 8; bits -= 8; }
  if (next === 1 << size && next < 4096) size++;
  // clear (decoder back to 9-bit codes and an empty dictionary), then more
  // 9-bit clears until the segment ends on a byte boundary
  acc |= CLEAR << bits; bits += size;
  while (bits >= 8) { out[len++] = acc & 255; acc >>>= 8; bits -= 8; }
  while (bits !== 0) {
    acc |= CLEAR << bits; bits += 9;
    while (bits >= 8) { out[len++] = acc & 255; acc >>>= 8; bits -= 8; }
  }
  return out.subarray(0, len);
}

// 9-bit codes -> bytes (for the fixed start and end of every frame's data)
function codes9(list) {
  const out = [];
  let acc = 0, bits = 0;
  for (const c of list) {
    acc |= c << bits; bits += 9;
    while (bits >= 8) { out.push(acc & 255); acc >>>= 8; bits -= 8; }
  }
  if (bits) out.push(acc & 255);
  return Uint8Array.from(out);
}
const START = codes9([CLEAR, CLEAR, CLEAR, CLEAR, CLEAR, CLEAR, CLEAR, CLEAR]); // 9 bytes
const END = codes9([EOI]); // 2 bytes

/* ---------------------------------------------------------------- output */

class Out {
  constructor(n) { this.buf = new Uint8Array(n); this.len = 0; this.blk = -1; }
  grow(n) {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const b = new Uint8Array(size);
    b.set(this.buf.subarray(0, this.len));
    this.buf = b;
  }
  byte(v) { this.grow(1); this.buf[this.len++] = v; }
  u16(v) { this.grow(2); this.buf[this.len++] = v & 255; this.buf[this.len++] = v >> 8; }
  bytes(a) { this.grow(a.length); this.buf.set(a, this.len); this.len += a.length; }
  // image data in sub-blocks of up to 255 bytes
  dataStart() { this.byte(8); this.blk = this.len; this.byte(0); }
  data(a) {
    // worst case one length byte per 255
    this.grow(a.length + Math.ceil(a.length / 255) + 2);
    const buf = this.buf;
    let i = 0;
    while (i < a.length) {
      let room = 255 - (this.len - this.blk - 1);
      if (room === 0) { buf[this.blk] = 255; this.blk = this.len; buf[this.len++] = 0; room = 255; }
      const n = Math.min(room, a.length - i);
      if (n > 16) buf.set(a.subarray(i, i + n), this.len);
      else for (let j = 0; j < n; j++) buf[this.len + j] = a[i + j];
      this.len += n; i += n;
    }
  }
  dataEnd() {
    const n = this.len - this.blk - 1;
    if (n) { this.buf[this.blk] = n; this.byte(0); } else this.buf[this.blk] = 0; // (empty block = terminator)
    this.blk = -1;
  }
  // the bytes written (a view: the buffer isn't written to again)
  result() { return this.buf.subarray(0, this.len); }
}

/* ----------------------------------------------------------------- bases */

/**
 * Build a GIF base from RGBA frames at output size (alpha already flattened).
 * eachFrame(fn) calls fn(rgba, delayMs) for every frame; it runs twice (the
 * palette, then the frames), so frames needn't all be in memory at once.
 * Returns { width, height, n, palette, frames: [{ cs, x, y, w, h, idx, segs }] }
 * where idx is the frame's indices inside its rectangle (TRANS = unchanged
 * from the frame before; the first frame is whole) and segs its LZW bands.
 */
export function makeGifBase(width, height, eachFrame) {
  const pb = new PaletteBuilder();
  eachFrame((rgba) => pb.add(rgba));
  const pal = pb.finish();
  const N = width * height;
  let prev = new Uint8Array(N), full = new Uint8Array(N);
  const out = [];
  eachFrame((rgba, delay) => {
    const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, N);
    for (let i = 0; i < N; i++) full[i] = pal.map(u32, i);
    const cs = Math.max(2, Math.round(delay / 10));
    if (!out.length) {
      out.push({ cs, x: 0, y: 0, w: width, h: height, idx: full.slice() });
      [prev, full] = [full, prev];
      return;
    }
    // changed rectangle
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i++) {
        if (full[i] !== prev[i]) {
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < 0) { out[out.length - 1].cs += cs; return; } // same picture: a longer delay
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const idx = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0, i = (y0 + y) * width + x0, o = y * w; x < w; x++, i++, o++) idx[o] = full[i] === prev[i] ? TRANS : full[i];
    }
    out.push({ cs, x: x0, y: y0, w, h, idx });
    [prev, full] = [full, prev];
  });
  for (const f of out) f.segs = bandSegments(f);
  return { width, height, n: pal.n, palette: pal.palette.subarray(0, pal.n * 3), frames: out };
}

// LZW segments of a frame's bands (rows split at multiples of BAND in image coordinates)
function bandSegments(f) {
  const segs = [];
  for (let y = f.y; y < f.y + f.h;) {
    const e = Math.min(f.y + f.h, (Math.floor(y / BAND) + 1) * BAND);
    segs.push(lzwSegment(f.idx, f.w, 0, f.w, y - f.y, e - f.y).slice());
    y = e;
  }
  return segs;
}

/** base -> bytes for the edge cache, and back */
export function serializeGifBase(b) {
  const blobs = [b.palette];
  const frames = b.frames.map((f) => {
    blobs.push(f.idx, ...f.segs);
    return { cs: f.cs, x: f.x, y: f.y, w: f.w, h: f.h, segs: f.segs.length };
  });
  const meta = new TextEncoder().encode(JSON.stringify({ width: b.width, height: b.height, n: b.n, frames, sizes: blobs.map((x) => x.length) }));
  let total = 8 + meta.length;
  for (const x of blobs) total += x.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x4d474231); // 'MGB1'
  dv.setUint32(4, meta.length);
  out.set(meta, 8);
  let o = 8 + meta.length;
  for (const x of blobs) { out.set(x, o); o += x.length; }
  return out;
}

export function deserializeGifBase(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (dv.getUint32(0) !== 0x4d474231) throw new Error('not a GIF base');
  const ml = dv.getUint32(4);
  const meta = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + ml)));
  let o = 8 + ml, bi = 0;
  const take = () => { const n = meta.sizes[bi++]; const s = u8.subarray(o, o + n); o += n; return s; };
  const palette = take();
  const frames = meta.frames.map((f) => {
    const idx = take();
    const segs = [];
    for (let i = 0; i < f.segs; i++) segs.push(take());
    return { cs: f.cs, x: f.x, y: f.y, w: f.w, h: f.h, idx, segs };
  });
  return { width: meta.width, height: meta.height, n: meta.n, palette, frames };
}

export function gifBaseBytes(b) {
  let n = b.palette.length;
  for (const f of b.frames) { n += f.idx.length; for (const s of f.segs) n += s.length; }
  return n;
}

/* --------------------------------------------------------- text colours */

const rgbOf = (hex) => {
  const n = parseInt(String(hex).replace('#', ''), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

// the request's text colours (fill, outline, box) and fill/outline blends,
// in palette slots 248..254
function reservedColors(layers) {
  const solid = [], pairs = [];
  const add = (c) => { const k = c.join(); if (!solid.some((s) => s.join() === k)) solid.push(c); };
  for (const L of layers) {
    const f = rgbOf(L.color), s = rgbOf(L.stroke);
    add(f);
    if (L.outline !== 0) { add(s); pairs.push([f, s]); }
    if (L.fillOn) add(rgbOf(L.fill));
  }
  const res = solid.slice(0, RESERVED);
  for (const t of [0.5, 0.25, 0.75]) {
    for (const [f, s] of pairs) {
      if (res.length >= RESERVED) break;
      const c = f.map((v, i) => Math.round(v + (s[i] - v) * t));
      if (!res.some((x) => x.join() === c.join())) res.push(c);
    }
  }
  return res;
}

// colour -> palette index: the request's reserved colours or the image's
// palette (through a 5-bit lookup table kept with the base)
class ColorMap {
  constructor(base, reserved) {
    this.base = base;
    this.res = reserved;
    if (!base.lut) base.lut = new Int16Array(32768).fill(-1);
    this.lut = base.lut;
    this.lastKey = -1; this.lastIdx = 0;
  }
  index(r, g, b) {
    r = r < 0 ? 0 : r > 255 ? 255 : r | 0; g = g < 0 ? 0 : g > 255 ? 255 : g | 0; b = b < 0 ? 0 : b > 255 ? 255 : b | 0;
    const key = (r << 16) | (g << 8) | b;
    if (key === this.lastKey) return this.lastIdx;
    const res = this.res;
    let bi = -1, bd = Infinity;
    for (let i = 0; i < res.length; i++) {
      const c = res[i], d = dist(c[0], c[1], c[2], r, g, b);
      if (d < bd) { bd = d; bi = PALETTE_BG + i; if (d === 0) break; }
    }
    if (bd > 0) {
      const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      let v = this.lut[bin];
      const pal = this.base.palette;
      if (v < 0) v = this.lut[bin] = nearestPal(pal, this.base.n, ((bin >> 10) << 3) + 4, (((bin >> 5) & 31) << 3) + 4, ((bin & 31) << 3) + 4);
      const d = dist(pal[v * 3], pal[v * 3 + 1], pal[v * 3 + 2], r, g, b);
      if (d < bd) bi = v;
    }
    this.lastKey = key; this.lastIdx = bi;
    return bi;
  }
}

function header(out, base, reserved, loop) {
  const { width, height } = base;
  out.bytes([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]); // GIF89a
  out.u16(width); out.u16(height);
  out.bytes([0xf7, 0, 0]); // global colour table of 256
  const table = new Uint8Array(768);
  table.set(base.palette);
  reserved.forEach((c, i) => table.set(c, (PALETTE_BG + i) * 3));
  out.bytes(table);
  if (loop) out.bytes([0x21, 0xff, 11, 0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, 3, 1, 0, 0, 0]); // NETSCAPE2.0, forever
}

function frameStart(out, cs, x, y, w, h, transparent) {
  out.bytes([0x21, 0xf9, 4, (1 << 2) | (transparent ? 1 : 0)]); // keep the frame (disposal 1)
  out.u16(cs);
  out.bytes([transparent ? TRANS : 0, 0]);
  out.byte(0x2c);
  out.u16(x); out.u16(y); out.u16(w); out.u16(h);
  out.byte(0);
  out.dataStart();
  out.data(START);
}
function frameEnd(out) {
  out.data(END);
  out.dataEnd();
}

let scratch = new Uint8Array(1 << 16);
const need = (n) => { if (scratch.length < n) scratch = new Uint8Array(Math.ceil(n * 1.5)); return scratch; };

/**
 * Animated GIF: the base's frames with the overlay on top.
 * layers: the text layers (for the reserved colours).
 */
export function renderAnimated(base, overlay, layers) {
  const { width: W, height: H } = base;
  const reserved = reservedColors(layers);
  const cm = new ColorMap(base, reserved);
  const { cols, slot, pool } = overlay;
  const pal = base.palette;
  let size = 800;
  for (const f of base.frames) for (const s of f.segs) size += s.length + 20;
  const out = new Out(size + (size >> 3));
  header(out, base, reserved, base.frames.length > 1);

  // the text's pixels, band by band: column and row in the band, opaque ones
  // first (with their index), then the rest (colour and 1 - alpha, blended
  // with each frame's picture)
  const nb = Math.ceil(H / BAND);
  const bx0 = new Int32Array(nb).fill(W), bx1 = new Int32Array(nb); // columns with text
  const br0 = new Int32Array(nb).fill(BAND), br1 = new Int32Array(nb); // rows in the band with text
  const bstart = new Int32Array(nb + 1), bsemi = new Int32Array(nb);
  let count = 0;
  for (let c = 0; c < slot.length; c++) if (slot[c] >= 0) count += 256;
  const tx = new Int32Array(count), tr = new Uint8Array(count), topq = new Uint8Array(count), tcol = new Float32Array(count * 4);
  let n = 0;
  for (let b = 0; b < nb; b++) {
    bstart[b] = n;
    for (let opaque = 1; opaque >= 0; opaque--) {
      if (!opaque) bsemi[b] = n;
      for (let y = b * BAND; y < Math.min(H, b * BAND + BAND); y++) {
        const cyo = (y & 15) * 16, row = y - b * BAND;
        for (let c = 0; c < cols; c++) {
          const s = slot[b * cols + c];
          if (s < 0) continue;
          for (let x = c * 16, q = s + cyo; x < Math.min(W, c * 16 + 16); x++, q++) {
            const a = pool[q + 768];
            if (a === 0 || (a === 255) !== !!opaque) continue;
            tx[n] = x; tr[n] = row;
            if (x < bx0[b]) bx0[b] = x;
            if (x >= bx1[b]) bx1[b] = x + 1;
            if (row < br0[b]) br0[b] = row;
            if (row >= br1[b]) br1[b] = row + 1;
            if (opaque) topq[n] = cm.index(pool[q], pool[q + 256], pool[q + 512]);
            else { tcol[n * 4] = pool[q] + 0.5; tcol[n * 4 + 1] = pool[q + 256] + 0.5; tcol[n * 4 + 2] = pool[q + 512] + 0.5; tcol[n * 4 + 3] = 1 - a / 255; }
            n++;
          }
        }
      }
    }
  }
  bstart[nb] = n;
  const buf = need(W * BAND);

  base.frames.forEach((f, fi) => {
    frameStart(out, f.cs, f.x, f.y, f.w, f.h, fi > 0);
    const fx0 = f.x, fx1 = f.x + f.w, w = f.w, idx = f.idx;
    let si = 0;
    for (let y = f.y; y < f.y + f.h; si++) {
      const b = Math.floor(y / BAND), ye = Math.min(f.y + f.h, (b + 1) * BAND);
      if (Math.min(bx1[b], fx1) <= Math.max(bx0[b], fx0)) {
        // no text here: the stored band as it is
        out.data(f.segs[si]);
        y = ye;
        continue;
      }
      // re-encode the band with the text
      const src = (y - f.y) * w, rows = ye - y, r0 = y - b * BAND; // band rows [r0, r0 + rows) are in the frame
      buf.set(idx.subarray(src, src + rows * w));
      // all the band's text inside the frame: no checks per pixel
      const inside = fx0 <= bx0[b] && fx1 >= bx1[b] && r0 <= br0[b] && r0 + rows >= br1[b];
      const at0 = -r0 * w - fx0; // buf offset = row * w + x + at0
      // opaque text: its colour in the first frame, then unchanged (transparent)
      for (let t = bstart[b], te = bsemi[b], v = fi === 0 ? -1 : TRANS; t < te; t++) {
        const x = tx[t], r = tr[t];
        if (!inside && (x < fx0 || x >= fx1 || r < r0 || r >= r0 + rows)) continue;
        buf[r * w + x + at0] = v < 0 ? topq[t] : v;
      }
      // the rest blends with the picture, where the picture changed
      for (let t = bsemi[b], te = bstart[b + 1]; t < te; t++) {
        const x = tx[t], r = tr[t];
        if (!inside && (x < fx0 || x >= fx1 || r < r0 || r >= r0 + rows)) continue;
        const o = r * w + x + at0, v = buf[o];
        if (v === TRANS) continue; // picture unchanged: so is the blend
        const bg = v * 3, k = tcol[t * 4 + 3];
        buf[o] = cm.index(tcol[t * 4] + pal[bg] * k, tcol[t * 4 + 1] + pal[bg + 1] * k, tcol[t * 4 + 2] + pal[bg + 2] * k);
      }
      out.data(lzwSegment(buf, w, 0, w, 0, rows));
      y = ye;
    }
    frameEnd(out);
  });
  out.byte(0x3b);
  return out.result();
}

/**
 * Still image: the picture (800 ms), then each text layer appears in turn
 * (1.5 s each, the last 3 s). draw(k) draws layer k onto the overlay and
 * returns the rectangle it touched ({ x0, y0, x1, y1 }) or null.
 */
export async function renderReveal(base, overlay, layers, draw) {
  const reserved = reservedColors(layers);
  const cm = new ColorMap(base, reserved);
  const f0 = base.frames[0];
  const W = base.width;
  const pal = base.palette;
  let size = 1000;
  for (const s of f0.segs) size += s.length;
  const out = new Out(Math.ceil(size * 1.3) + 4096);
  header(out, base, reserved, layers.length > 0);

  frameStart(out, layers.length ? 80 : 0, 0, 0, f0.w, f0.h, false);
  for (const s of f0.segs) out.data(s);
  frameEnd(out);

  for (let k = 0; k < layers.length; k++) {
    let r = await draw(k);
    const cs = k === layers.length - 1 ? 300 : 150;
    if (!r) r = { x0: 0, y0: 0, x1: 1, y1: 1 };
    const { x0, y0, x1, y1 } = r;
    const w = x1 - x0, h = y1 - y0;
    const buf = need(w * h);
    const { cols, slot, pool } = overlay;
    for (let y = y0, o = 0; y < y1; y++) {
      const crow = (y >> 4) * cols, cyo = (y & 15) * 16;
      for (let x = x0; x < x1; x++, o++) {
        const s = slot[crow + (x >> 4)];
        let v = TRANS;
        if (s >= 0) {
          const q = s + cyo + (x & 15), a = pool[q + 768];
          if (a > 0) {
            const bg = f0.idx[y * W + x] * 3, kk = 1 - a / 255;
            v = a === 255
              ? cm.index(pool[q], pool[q + 256], pool[q + 512])
              : cm.index(pool[q] + pal[bg] * kk + 0.5, pool[q + 256] + pal[bg + 1] * kk + 0.5, pool[q + 512] + pal[bg + 2] * kk + 0.5);
          }
        }
        buf[o] = v;
      }
    }
    frameStart(out, cs, x0, y0, w, h, true);
    out.data(lzwSegment(buf, w, 0, w, 0, h));
    frameEnd(out);
  }
  out.byte(0x3b);
  return out.result();
}
