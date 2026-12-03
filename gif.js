// GIF decoding and encoding, shared by the web app and the API worker.
// No dependencies. Decoding gives full RGBA frames (disposal and
// transparency already applied); encoding takes RGBA frames and does its own
// color quantization, skipping pixels that didn't change since the last frame.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MemeGif = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const isGif = (b) => b && b.length > 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38;

  /* -------------------------------------------------------------- decoding */

  // LZW-decode one frame's image data into palette indices
  function lzwDecode(minSize, data, out) {
    const clear = 1 << minSize, eoi = clear + 1;
    const prefix = new Int16Array(4096), suffix = new Uint8Array(4096), stack = new Uint8Array(4097);
    for (let i = 0; i < clear; i++) suffix[i] = i;
    let size = minSize + 1, mask = (1 << size) - 1, avail = clear + 2, old = -1, first = 0;
    let datum = 0, bits = 0, top = 0, di = 0, pi = 0;
    const n = out.length;
    while (pi < n) {
      if (top === 0) {
        if (bits < size) {
          if (di >= data.length) break;
          datum |= data[di++] << bits;
          bits += 8;
          continue;
        }
        let code = datum & mask;
        datum >>>= size;
        bits -= size;
        if (code === clear) { size = minSize + 1; mask = (1 << size) - 1; avail = clear + 2; old = -1; continue; }
        if (code === eoi || code > avail) break;
        if (old === -1) { stack[top++] = suffix[code]; old = first = code; continue; }
        const inCode = code;
        if (code === avail) { stack[top++] = first; code = old; }
        while (code > clear) { stack[top++] = suffix[code]; code = prefix[code]; }
        first = suffix[code];
        stack[top++] = first;
        if (avail < 4096) {
          prefix[avail] = old;
          suffix[avail] = first;
          avail++;
          if ((avail & mask) === 0 && avail < 4096) { size++; mask += avail; }
        }
        old = inCode;
      }
      out[pi++] = stack[--top];
    }
    return pi;
  }

  /**
   * Decode a GIF. Calls onFrame(rgba, delayMs, index) for each frame with the
   * full composited canvas; the rgba buffer is reused, so copy it if you keep it.
   * Return false from onFrame to stop early.
   * Returns { width, height, frames, loop }.
   */
  function decode(bytes, onFrame) {
    if (!isGif(bytes)) throw new Error('not a GIF');
    let p = 6;
    const u16 = () => { const v = bytes[p] | (bytes[p + 1] << 8); p += 2; return v; };
    const W = u16(), H = u16();
    const flags = bytes[p++];
    p += 2; // background index, aspect ratio
    let gct = null;
    if (flags & 0x80) {
      const n = 2 << (flags & 7);
      gct = bytes.subarray(p, p + n * 3);
      p += n * 3;
    }
    const canvas = new Uint8ClampedArray(W * H * 4);
    let saved = null;
    let gce = { disposal: 0, delay: 0, trans: -1 };
    let prev = null; // { disposal, x, y, w, h }
    let frames = 0, loop = 1;

    const skipBlocks = () => { while (p < bytes.length) { const n = bytes[p++]; if (!n) break; p += n; } };

    while (p < bytes.length) {
      const b = bytes[p++];
      if (b === 0x3b) break; // trailer
      if (b === 0x21) {
        const label = bytes[p++];
        if (label === 0xf9 && bytes[p] >= 4) {
          const f = bytes[p + 1];
          gce = {
            disposal: (f >> 2) & 7,
            delay: (bytes[p + 2] | (bytes[p + 3] << 8)) * 10,
            trans: f & 1 ? bytes[p + 4] : -1,
          };
          p += bytes[p] + 1;
          skipBlocks();
        } else if (label === 0xff && bytes[p] === 11) {
          const id = String.fromCharCode(...bytes.subarray(p + 1, p + 12));
          p += 12;
          if ((id === 'NETSCAPE2.0' || id === 'ANIMEXTS1.0') && bytes[p] >= 3 && bytes[p + 1] === 1) {
            loop = bytes[p + 2] | (bytes[p + 3] << 8);
          }
          skipBlocks();
        } else {
          skipBlocks();
        }
        continue;
      }
      if (b !== 0x2c) break; // unknown block: stop (truncated or broken file)

      const fx = u16(), fy = u16(), fw = u16(), fh = u16();
      const f = bytes[p++];
      let pal = gct;
      if (f & 0x80) {
        const n = 2 << (f & 7);
        pal = bytes.subarray(p, p + n * 3);
        p += n * 3;
      }
      const interlaced = !!(f & 0x40);
      const minSize = bytes[p++];
      // gather the data sub-blocks
      const start = p;
      let len = 0;
      while (p < bytes.length) { const n = bytes[p++]; if (!n) break; len += n; p += n; }
      const data = new Uint8Array(len);
      for (let q = start, o = 0; q < p;) {
        const n = bytes[q++];
        if (!n) break;
        data.set(bytes.subarray(q, q + n), o);
        o += n;
        q += n;
      }
      if (!pal || minSize < 1 || minSize > 11) { gce = { disposal: 0, delay: 0, trans: -1 }; continue; }

      // dispose of the previous frame
      if (prev) {
        if (prev.disposal === 2) clearRect(canvas, W, H, prev);
        else if (prev.disposal === 3 && saved) canvas.set(saved);
      }
      if (gce.disposal === 3) saved = canvas.slice();

      const idx = new Uint8Array(fw * fh);
      lzwDecode(minSize, data, idx);
      const pn = pal.length / 3;
      let row = 0, pass = 0, step = interlaced ? 8 : 1;
      for (let i = 0; i < fh; i++) {
        const y = fy + row;
        if (y < H) {
          const src = i * fw;
          for (let x = 0; x < fw; x++) {
            const cx = fx + x;
            if (cx >= W) break;
            const c = idx[src + x];
            if (c === gce.trans || c >= pn) continue;
            const o = (y * W + cx) * 4;
            canvas[o] = pal[c * 3];
            canvas[o + 1] = pal[c * 3 + 1];
            canvas[o + 2] = pal[c * 3 + 2];
            canvas[o + 3] = 255;
          }
        }
        row += step;
        while (interlaced && row >= fh && pass < 3) {
          pass++;
          row = [0, 4, 2, 1][pass];
          step = [8, 8, 4, 2][pass];
        }
      }
      // browsers play very short delays at 100 ms
      const delay = gce.delay < 20 ? 100 : gce.delay;
      const keepGoing = onFrame ? onFrame(canvas, delay, frames) : true;
      frames++;
      prev = { disposal: gce.disposal, x: fx, y: fy, w: fw, h: fh };
      gce = { disposal: 0, delay: 0, trans: -1 };
      if (keepGoing === false) break;
    }
    return { width: W, height: H, frames, loop };
  }

  function clearRect(c, W, H, r) {
    for (let y = r.y; y < Math.min(H, r.y + r.h); y++) {
      c.fill(0, (y * W + r.x) * 4, (y * W + Math.min(W, r.x + r.w)) * 4);
    }
  }

  // decode everything into an array of { rgba, delay }
  function decodeAll(bytes, { maxFrames = 500, maxPixels = 50e6 } = {}) {
    const frames = [];
    let px = 0;
    const info = decode(bytes, (rgba, delay) => {
      frames.push({ rgba: rgba.slice(), delay });
      px += rgba.length / 4;
      return frames.length < maxFrames && px < maxPixels;
    });
    return { ...info, frames, truncated: frames.length < info.frames || px >= maxPixels };
  }

  /* -------------------------------------------------------- quantization */

  // Palette for a set of pixels (given by index list into rgba). Uses the exact
  // colors when there are few enough, else median cut on a 5-bit histogram
  // followed by one refinement pass. Returns { palette: Uint8Array(n*3), map(i) }.
  // exact colors: open-addressing hash of 24-bit colors (much faster than a Map)
  const HASH = 4096;
  const hKeys = new Int32Array(HASH), hVals = new Uint8Array(HASH);
  const slot = (c) => {
    let h = Math.imul(c, 0x9e3779b1) >>> 20;
    while (hKeys[h] !== -1 && hKeys[h] !== c) h = (h + 1) & (HASH - 1);
    return h;
  };

  function quantize(rgba, pixels, count, maxColors) {
    // exact colors?
    hKeys.fill(-1);
    let n = 0, last = -1;
    for (let k = 0; k < count; k++) {
      const o = pixels[k] * 4;
      const c = (rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2];
      if (c === last) continue;
      last = c;
      const h = slot(c);
      if (hKeys[h] === -1) {
        if (n >= maxColors) { n = 0; break; }
        hKeys[h] = c;
        hVals[h] = n++;
      }
    }
    if (n) {
      const palette = new Uint8Array(n * 3);
      for (let h = 0; h < HASH; h++) {
        if (hKeys[h] === -1) continue;
        const c = hKeys[h], i = hVals[h] * 3;
        palette[i] = c >> 16; palette[i + 1] = (c >> 8) & 255; palette[i + 2] = c & 255;
      }
      // (the table stays valid until the next quantize call, which comes after
      // this frame's indices are done)
      return { palette, index: (o) => hVals[slot((rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2])] };
    }

    // histogram, 5 bits per channel
    const cnt = new Uint32Array(32768), sr = new Float64Array(32768), sg = new Float64Array(32768), sb = new Float64Array(32768);
    for (let k = 0; k < count; k++) {
      const o = pixels[k] * 4;
      const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
      const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      cnt[bin]++; sr[bin] += r; sg[bin] += g; sb[bin] += b;
    }
    const bins = [];
    for (let i = 0; i < 32768; i++) if (cnt[i]) bins.push(i);
    const mean = (bin, s) => s[bin] / cnt[bin];

    // median cut on bins, splitting the box with the most pixels × widest range
    const boxOf = (list) => {
      let rmin = 255, rmax = 0, gmin = 255, gmax = 0, bmin = 255, bmax = 0, n = 0;
      for (const bin of list) {
        const r = mean(bin, sr), g = mean(bin, sg), b = mean(bin, sb);
        if (r < rmin) rmin = r; if (r > rmax) rmax = r;
        if (g < gmin) gmin = g; if (g > gmax) gmax = g;
        if (b < bmin) bmin = b; if (b > bmax) bmax = b;
        n += cnt[bin];
      }
      const rr = rmax - rmin, gr = gmax - gmin, br = bmax - bmin;
      const range = Math.max(rr, gr, br);
      return { list, n, range, axis: range === gr ? sg : range === rr ? sr : sb, score: n * range };
    };
    const boxes = [boxOf(bins)];
    while (boxes.length < maxColors) {
      let bi = -1, best = 0;
      for (let i = 0; i < boxes.length; i++) if (boxes[i].list.length > 1 && boxes[i].score > best) { best = boxes[i].score; bi = i; }
      if (bi < 0) break;
      const box = boxes[bi];
      const ax = box.axis;
      box.list.sort((a, b) => mean(a, ax) - mean(b, ax));
      let half = box.n / 2, acc = 0, cut = 1;
      for (let i = 0; i < box.list.length - 1; i++) { acc += cnt[box.list[i]]; if (acc >= half) { cut = i + 1; break; } }
      boxes.splice(bi, 1, boxOf(box.list.slice(0, cut)), boxOf(box.list.slice(cut)));
    }
    let pal = boxes.map((bx) => {
      let n = 0, r = 0, g = 0, b = 0;
      for (const bin of bx.list) { n += cnt[bin]; r += sr[bin]; g += sg[bin]; b += sb[bin]; }
      return [r / n, g / n, b / n];
    });

    // refine: each bin goes to its nearest palette color, palette = means of what it got
    const assign = new Int16Array(32768);
    const nearest = () => {
      for (const bin of bins) {
        const r = mean(bin, sr), g = mean(bin, sg), b = mean(bin, sb);
        let bi = 0, bd = Infinity;
        for (let i = 0; i < pal.length; i++) {
          const p = pal[i], dr = p[0] - r, dg = p[1] - g, db = p[2] - b;
          const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
          if (d < bd) { bd = d; bi = i; }
        }
        assign[bin] = bi;
      }
    };
    nearest();
    const acc = pal.map(() => [0, 0, 0, 0]);
    for (const bin of bins) { const a = acc[assign[bin]]; a[0] += sr[bin]; a[1] += sg[bin]; a[2] += sb[bin]; a[3] += cnt[bin]; }
    pal = pal.map((p, i) => (acc[i][3] ? [acc[i][0] / acc[i][3], acc[i][1] / acc[i][3], acc[i][2] / acc[i][3]] : p));
    nearest();

    const palette = new Uint8Array(pal.length * 3);
    pal.forEach((p, i) => { palette[i * 3] = Math.round(p[0]); palette[i * 3 + 1] = Math.round(p[1]); palette[i * 3 + 2] = Math.round(p[2]); });
    return { palette, index: (o) => assign[((rgba[o] >> 3) << 10) | ((rgba[o + 1] >> 3) << 5) | (rgba[o + 2] >> 3)] };
  }

  /* -------------------------------------------------------------- encoding */

  class Bytes {
    constructor(n = 1 << 16) { this.buf = new Uint8Array(n); this.len = 0; }
    grow(n) {
      if (this.len + n <= this.buf.length) return;
      let size = this.buf.length * 2;
      while (size < this.len + n) size *= 2;
      const b = new Uint8Array(size);
      b.set(this.buf.subarray(0, this.len));
      this.buf = b;
    }
    byte(v) { this.grow(1); this.buf[this.len++] = v; }
    u16(v) { this.grow(2); this.buf[this.len++] = v & 255; this.buf[this.len++] = (v >> 8) & 255; }
    bytes(a) { this.grow(a.length); this.buf.set(a, this.len); this.len += a.length; }
    str(s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
    result() { return this.buf.slice(0, this.len); }
  }

  // shared LZW tables (code lookup by prefix*256+byte, with generations so a
  // reset doesn't need to clear 1M entries)
  let lzwCodes = null, lzwGen = null, gen = 0;

  function lzwEncode(out, minSize, idx) {
    if (!lzwCodes) { lzwCodes = new Int16Array(4096 * 256); lzwGen = new Uint16Array(4096 * 256); }
    const clear = 1 << minSize, eoi = clear + 1;
    let size = minSize + 1, next = eoi + 1;
    const newGen = () => { gen = (gen + 1) & 0xffff; if (!gen) { lzwGen.fill(0); gen = 1; } };
    newGen();

    const block = new Uint8Array(255);
    let bl = 0, acc = 0, bits = 0;
    const flushBlock = () => { if (bl) { out.byte(bl); out.bytes(block.subarray(0, bl)); bl = 0; } };
    const emit = (code) => {
      acc |= code << bits;
      bits += size;
      while (bits >= 8) {
        block[bl++] = acc & 255;
        if (bl === 255) flushBlock();
        acc >>>= 8;
        bits -= 8;
      }
    };

    out.byte(minSize);
    emit(clear);
    let cur = idx[0];
    for (let i = 1; i < idx.length; i++) {
      const k = idx[i];
      const key = cur * 256 + k;
      if (lzwGen[key] === gen) { cur = lzwCodes[key]; continue; }
      emit(cur);
      if (next < 4096) {
        lzwCodes[key] = next;
        lzwGen[key] = gen;
        if (next === 1 << size) size++;
        next++;
      } else {
        emit(clear);
        size = minSize + 1;
        next = eoi + 1;
        newGen();
      }
      cur = k;
    }
    emit(cur);
    emit(eoi);
    if (bits > 0) { block[bl++] = acc & 255; if (bl === 255) flushBlock(); }
    flushBlock();
    out.byte(0);
  }

  /**
   * new Encoder(width, height, { loop = 0, transparent = false })
   *   .addFrame(rgba, delayMs)   rgba: width*height*4
   *   .finish() -> Uint8Array
   * transparent: keep pixels with alpha < 128 transparent. Otherwise alpha is
   * ignored, and unchanged pixels between frames are skipped (smaller files).
   */
  class Encoder {
    constructor(width, height, { loop = 0, transparent = false } = {}) {
      this.w = width;
      this.h = height;
      this.transparent = transparent;
      this.out = new Bytes();
      this.pending = null; // frame waiting to be written (so equal frames can merge)
      this.last = null; // last written frame's pixels
      this.t = 0; // ms written so far, for rounding delays to 1/100 s
      this.frames = 0;
      const o = this.out;
      o.str('GIF89a');
      o.u16(width); o.u16(height);
      o.byte(0); o.byte(0); o.byte(0); // no global color table
      if (loop !== 1) {
        o.bytes([0x21, 0xff, 11]); o.str('NETSCAPE2.0');
        o.bytes([3, 1]); o.u16(loop === 0 ? 0 : loop - 1); o.byte(0);
      }
    }

    addFrame(rgba, delay = 100) {
      if (this.pending && sameFrame(this.pending.rgba, rgba, this.transparent)) { this.pending.delay += delay; return; }
      if (this.pending) this.write(this.pending);
      this.pending = { rgba: new Uint8ClampedArray(rgba), delay };
    }

    finish() {
      if (this.pending) this.write(this.pending);
      this.pending = null;
      this.out.byte(0x3b);
      return this.out.result();
    }

    write({ rgba, delay }) {
      const W = this.w, H = this.h, o = this.out, last = this.last;
      // delay in 1/100 s, rounding against the running total; browsers treat < 2 as 10
      const t0 = Math.round(this.t / 10);
      this.t += delay;
      const cs = Math.max(2, Math.round(this.t / 10) - t0);

      // area to write: changed pixels since the last frame (or everything)
      let x0 = 0, y0 = 0, x1 = W - 1, y1 = H - 1;
      const diff = last && !this.transparent;
      // RGB of a pixel as one number (little-endian RGBA, alpha masked off)
      const cur32 = new Uint32Array(rgba.buffer, rgba.byteOffset, W * H);
      const last32 = diff && new Uint32Array(last.buffer, last.byteOffset, W * H);
      if (diff) {
        x0 = W; y0 = H; x1 = -1; y1 = -1;
        for (let y = 0, p = 0; y < H; y++) {
          for (let x = 0; x < W; x++, p++) {
            if ((cur32[p] ^ last32[p]) & 0xffffff) {
              if (x < x0) x0 = x; if (x > x1) x1 = x;
              if (y < y0) y0 = y; if (y > y1) y1 = y;
            }
          }
        }
        if (x1 < 0) { x0 = y0 = x1 = y1 = 0; } // identical: write one kept pixel
      }
      const fw = x1 - x0 + 1, fh = y1 - y0 + 1;

      // which pixels need a color; the rest are transparent
      const pixels = new Uint32Array(fw * fh);
      const isTrans = new Uint8Array(fw * fh);
      let count = 0, anyTrans = false;
      for (let y = 0; y < fh; y++) {
        for (let x = 0; x < fw; x++) {
          const p = (y0 + y) * W + x0 + x, i = p * 4, k = y * fw + x;
          const keep = diff && !((cur32[p] ^ last32[p]) & 0xffffff);
          if (keep || (this.transparent && rgba[i + 3] < 128)) { isTrans[k] = 1; anyTrans = true; } else pixels[count++] = p;
        }
      }
      const q = quantize(rgba, pixels, count, anyTrans ? 255 : 256);
      const nColors = q.palette.length / 3;
      const transIndex = anyTrans ? nColors : -1;
      const used = nColors + (anyTrans ? 1 : 0);
      let bitsPer = 1;
      while ((1 << bitsPer) < used) bitsPer++;

      const idx = new Uint8Array(fw * fh);
      for (let y = 0, k = 0; y < fh; y++) {
        for (let x = 0; x < fw; x++, k++) {
          idx[k] = isTrans[k] ? transIndex : q.index(((y0 + y) * W + x0 + x) * 4);
        }
      }

      // graphic control: disposal 1 (keep) when diffing, 2 (clear) with real transparency
      const disposal = this.transparent ? 2 : 1;
      o.bytes([0x21, 0xf9, 4, (disposal << 2) | (anyTrans ? 1 : 0)]);
      o.u16(cs);
      o.byte(anyTrans ? transIndex : 0);
      o.byte(0);
      // image descriptor + local color table
      o.byte(0x2c);
      o.u16(x0); o.u16(y0); o.u16(fw); o.u16(fh);
      o.byte(0x80 | (bitsPer - 1));
      const table = new Uint8Array((1 << bitsPer) * 3);
      table.set(q.palette);
      o.bytes(table);
      lzwEncode(o, Math.max(2, bitsPer), idx);

      this.last = rgba;
      this.frames++;
    }
  }

  function sameFrame(a, b, alpha) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 4) {
      if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) return false;
      if (alpha && (a[i + 3] < 128) !== (b[i + 3] < 128)) return false;
    }
    return true;
  }

  /* ----------------------------------------------------------------- misc */

  // resize RGBA: box average when shrinking, bilinear when growing
  function resize(src, sw, sh, dw, dh) {
    if (sw === dw && sh === dh) return src;
    const dst = new Uint8ClampedArray(dw * dh * 4);
    const fx = sw / dw, fy = sh / dh;
    for (let y = 0; y < dh; y++) {
      for (let x = 0; x < dw; x++) {
        const o = (y * dw + x) * 4;
        if (fx > 1 || fy > 1) {
          const xa = x * fx, xb = Math.min(sw, xa + Math.max(1, fx)), ya = y * fy, yb = Math.min(sh, ya + Math.max(1, fy));
          let r = 0, g = 0, b = 0, a = 0, n = 0;
          for (let sy = Math.floor(ya); sy < Math.ceil(yb); sy++) {
            for (let sx = Math.floor(xa); sx < Math.ceil(xb); sx++) {
              const i = (sy * sw + sx) * 4;
              r += src[i]; g += src[i + 1]; b += src[i + 2]; a += src[i + 3]; n++;
            }
          }
          dst[o] = r / n; dst[o + 1] = g / n; dst[o + 2] = b / n; dst[o + 3] = a / n;
        } else {
          const sx = Math.max(0, (x + 0.5) * fx - 0.5), sy = Math.max(0, (y + 0.5) * fy - 0.5);
          const xi = Math.min(sw - 1, Math.floor(sx)), yi = Math.min(sh - 1, Math.floor(sy));
          const xj = Math.min(sw - 1, xi + 1), yj = Math.min(sh - 1, yi + 1);
          const ax = sx - xi, ay = sy - yi;
          for (let c = 0; c < 4; c++) {
            const top = src[(yi * sw + xi) * 4 + c] * (1 - ax) + src[(yi * sw + xj) * 4 + c] * ax;
            const bot = src[(yj * sw + xi) * 4 + c] * (1 - ax) + src[(yj * sw + xj) * 4 + c] * ax;
            dst[o + c] = top * (1 - ay) + bot * ay;
          }
        }
      }
    }
    return dst;
  }

  return { isGif, decode, decodeAll, Encoder, resize, quantize };
});
