/*
 * thefjpeg: draw on a JPEG without re-encoding it
 *
 * Stamps a watermark, caption, badge or any RGBA image onto a JPEG in about a
 * millisecond. Only the 16x16 blocks under it are decoded and re-encoded;
 * every other block is copied as bits, so the rest of the picture keeps its
 * exact quality. One file, no dependencies, plain JavaScript (an ES module).
 * Tested in Node 24, Cloudflare Workers and Chrome.
 *
 * Made by TheFilip (https://thefilip.com) as the engine of the meme API at
 * https://memes.thefilip.com, which renders every JPEG with it.
 *
 *   Docs:   https://memes.thefilip.com/thefjpeg (Markdown: /thefjpeg.md)
 *   Source: https://github.com/TheFilipcom4607/memes/blob/main/worker/src/thefjpeg.js
 *   How it works: https://memes.thefilip.com/how-it-works
 *
 * Use
 *
 *   import { prepare, stamp } from './thefjpeg.js';
 *   const base = prepare(jpegBytes);           // once per image (~10 ms), keep it
 *   const out = stamp(base, rgba, x, y, w, h); // ~1 ms: JPEG bytes with rgba drawn at x, y
 *
 * API
 *
 *   prepare(jpegBytes) -> base               a JPEG (Uint8Array or Buffer) to a base
 *   stamp(base, rgba, x, y, w, h) -> bytes   draw a w x h RGBA image (4 bytes per
 *                                            pixel, straight alpha) at x, y; the base
 *                                            is unchanged, stamp it as often as you like
 *   serializeBase(base) -> bytes             a base to bytes, to cache it
 *   deserializeBase(bytes) -> base           and back
 *   makeBase(fromPixels(rgba, w, h, q = 88)) a base from raw pixels (PNG, canvas...)
 *   decodeRGB(base, x, y, w, h) -> bytes     a rectangle of a base as RGB
 *   isJpeg(bytes) -> boolean
 *
 * Good to know: the output has no EXIF, ICC profile or orientation tag; it's a
 * baseline JPEG, so a progressive input can come out bigger; arithmetic-coded,
 * 12-bit, lossless and hierarchical JPEGs throw; it draws pixels, not text
 * (draw text with a canvas or a font library first).
 *
 * How it works: a JPEG is turned once into a "base": its DCT coefficients
 * (straight from the source file, so no quality is lost) re-entropy-coded as
 * one baseline scan with Huffman tables that can code any symbol, plus the bit
 * offset and DC predictors of every MCU. A stamp is then the base with only
 * the MCUs under it decoded, drawn on and coded again; every other MCU is
 * copied as bits. Also here: decoding a base (or part of it) to pixels, and
 * making a base from RGB pixels.
 *
 * MIT License
 *
 * Copyright (c) 2026 TheFilip
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

/* ---------------------------------------------------------------- tables */

// zigzag index -> natural (row-major) index
export const ZZ = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]);

const AAN = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.5411961, 0.275899379];

// Annex K tables (natural order), scaled like libjpeg's jpeg_set_quality
const STD_LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const STD_CHROMA = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99];

/** quality 1-100 -> quant table in zigzag order */
export function qualityTable(quality, chroma) {
  const q = Math.min(100, Math.max(1, quality));
  const scale = q < 50 ? 5000 / q : 200 - q * 2;
  const base = chroma ? STD_CHROMA : STD_LUMA;
  const t = new Uint16Array(64);
  for (let k = 0; k < 64; k++) t[k] = Math.min(255, Math.max(1, Math.floor((base[ZZ[k]] * scale + 50) / 100)));
  return t;
}

// per quant table: multipliers for the float IDCT and divisors for the FDCT (natural order)
function dctTables(qz) {
  const idct = new Float64Array(64), fdct = new Float64Array(64);
  for (let k = 0; k < 64; k++) {
    const i = ZZ[k], s = AAN[i >> 3] * AAN[i & 7];
    idct[i] = qz[k] * s;
    fdct[i] = 1 / (qz[k] * s * 8);
  }
  return { idct, fdct };
}

/* --------------------------------------------------------------- huffman */

// decoding table from the 16 code-length counts and the symbols
function decodeTable(counts, symbols) {
  const lut = new Uint16Array(512); // 9-bit prefix -> (len << 8 | symbol), 0 = longer code
  const maxcode = new Int32Array(18).fill(-1), valptr = new Int32Array(17), mincode = new Int32Array(17);
  let code = 0, k = 0;
  for (let len = 1; len <= 16; len++) {
    valptr[len] = k;
    mincode[len] = code;
    for (let i = 0; i < counts[len - 1]; i++, k++, code++) {
      if (len <= 9) {
        const shift = 9 - len;
        for (let j = code << shift, end = (code + 1) << shift; j < end; j++) lut[j] = (len << 8) | symbols[k];
      }
    }
    maxcode[len] = counts[len - 1] ? code - 1 : -1;
    code <<= 1;
  }
  maxcode[17] = 0x7fffffff;
  return { lut, maxcode, valptr, mincode, symbols: Uint8Array.from(symbols) };
}

// libjpeg's jpeg_gen_optimal_table: code lengths <= 16, no all-ones code
function optimalTable(freqIn) {
  const freq = new Int32Array(257);
  freq.set(freqIn.subarray(0, 256));
  freq[256] = 1; // reserved, so no real symbol gets the all-ones code
  const codesize = new Int32Array(257), others = new Int32Array(257).fill(-1);
  for (;;) {
    let c1 = -1, v = 1e9;
    for (let i = 0; i <= 256; i++) if (freq[i] && freq[i] <= v) { v = freq[i]; c1 = i; }
    let c2 = -1;
    v = 1e9;
    for (let i = 0; i <= 256; i++) if (freq[i] && freq[i] <= v && i !== c1) { v = freq[i]; c2 = i; }
    if (c2 < 0) break;
    freq[c1] += freq[c2];
    freq[c2] = 0;
    codesize[c1]++;
    while (others[c1] >= 0) { c1 = others[c1]; codesize[c1]++; }
    others[c1] = c2;
    codesize[c2]++;
    while (others[c2] >= 0) { c2 = others[c2]; codesize[c2]++; }
  }
  const bits = new Int32Array(33);
  for (let i = 0; i <= 256; i++) if (codesize[i]) bits[codesize[i]]++;
  for (let i = 32; i > 16; i--) {
    while (bits[i] > 0) {
      let j = i - 2;
      while (bits[j] === 0) j--;
      bits[i] -= 2;
      bits[i - 1]++;
      bits[j + 1] += 2;
      bits[j]--;
    }
  }
  let i = 16;
  while (bits[i] === 0) i--;
  bits[i]--; // drop the reserved symbol
  const counts = Array.from(bits.subarray(1, 17));
  const symbols = [];
  for (let len = 1; len <= 32; len++) for (let s = 0; s < 256; s++) if (codesize[s] === len) symbols.push(s);
  return { counts, symbols };
}

// encoding table: symbol -> code, length
function encodeTable({ counts, symbols }) {
  const code = new Uint16Array(256), size = new Uint8Array(256);
  let c = 0, k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < counts[len - 1]; i++, k++, c++) { code[symbols[k]] = c; size[symbols[k]] = len; }
    c <<= 1;
  }
  return { code, size };
}

/* ------------------------------------------------------------- bit writer */

class BitWriter {
  constructor(cap = 65536) {
    this.buf = new Uint8Array(cap);
    this.o = 0; // bytes written
    this.acc = 0;
    this.n = 0; // pending bits in acc (< 8 between calls)
  }
  grow(extra) {
    if (this.o + extra <= this.buf.length) return;
    const b = new Uint8Array(Math.max(this.buf.length * 2, this.o + extra + 1024));
    b.set(this.buf.subarray(0, this.o));
    this.buf = b;
  }
  get pos() { return this.o * 8 + this.n; }
  // len <= 24
  put(v, len) {
    this.acc = (this.acc << len) | (v & ((1 << len) - 1));
    this.n += len;
    while (this.n >= 8) { this.n -= 8; this.buf[this.o++] = this.acc >>> this.n; }
  }
  // copy bits [s, e) of an MSB-first bit buffer
  copy(src, s, e) {
    if (e <= s) return;
    this.grow(((e - s) >> 3) + 8);
    // head: up to the next source byte boundary
    const head = Math.min((8 - (s & 7)) & 7, e - s);
    if (head) { this.put(src[s >> 3] >>> (8 - (s & 7) - head), head); s += head; }
    const whole = (e - s) >> 3;
    let i = s >> 3;
    const buf = this.buf;
    if (this.n === 0) {
      buf.set(src.subarray(i, i + whole), this.o);
      this.o += whole;
      i += whole;
    } else {
      const n = this.n;
      let acc = this.acc, o = this.o;
      for (const end = i + whole; i < end; i++) {
        acc = (acc << 8) | src[i];
        buf[o++] = acc >>> n;
      }
      this.acc = acc;
      this.o = o;
    }
    const tail = e - s - whole * 8;
    if (tail) this.put(src[i] >>> (8 - tail), tail);
  }
  // pad with 1s to a byte boundary; returns the bytes
  finish() {
    if (this.n) this.put(0xff, 8 - this.n);
    return this.buf.subarray(0, this.o);
  }
}

/* -------------------------------------------------------------- parsing */

export function isJpeg(b) { return b.length > 3 && b[0] === 0xff && b[1] === 0xd8; }

/**
 * Decode a JPEG file to quantized DCT coefficients.
 * Returns { width, height, comps: [{ id, h, v, qz, bw, bh, coefs }], hmax, vmax, mcusX, mcusY, transform }
 * coefs: Int16Array, 64 per block (zigzag order), bw x bh blocks (padded to whole MCUs).
 * Throws for arithmetic coding, 12-bit, lossless and hierarchical files.
 */
export function decodeCoefficients(data) {
  if (!isJpeg(data)) throw new Error('not a JPEG');
  const qts = [];
  const dcTabs = [], acTabs = [];
  let frame = null, restart = 0, adobe = -1, jfif = false;
  let p = 2;
  const u16 = (i) => (data[i] << 8) | data[i + 1];

  while (p < data.length) {
    if (data[p] !== 0xff) { p++; continue; }
    const m = data[p + 1];
    if (m === 0xff) { p++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
    if (m === 0xd9) break;
    const len = u16(p + 2), seg = p + 4, end = p + 2 + len;
    if (m === 0xdb) {
      for (let q = seg; q < end;) {
        const pq = data[q] >> 4, tq = data[q] & 15;
        const t = new Uint16Array(64);
        q++;
        for (let k = 0; k < 64; k++) { t[k] = pq ? u16(q) : data[q]; q += pq ? 2 : 1; }
        qts[tq] = t;
      }
    } else if (m === 0xc4) {
      for (let q = seg; q < end;) {
        const tc = data[q] >> 4, th = data[q] & 15;
        const counts = Array.from(data.subarray(q + 1, q + 17));
        const n = counts.reduce((a, b) => a + b, 0);
        const syms = data.subarray(q + 17, q + 17 + n);
        (tc ? acTabs : dcTabs)[th] = decodeTable(counts, syms);
        q += 17 + n;
      }
    } else if (m === 0xc0 || m === 0xc1 || m === 0xc2) {
      if (data[seg] !== 8) throw new Error('only 8-bit JPEGs are supported');
      const height = u16(seg + 1), width = u16(seg + 3), nc = data[seg + 5];
      const comps = [];
      for (let i = 0; i < nc; i++) {
        const o = seg + 6 + i * 3;
        comps.push({ id: data[o], h: data[o + 1] >> 4, v: data[o + 1] & 15, tq: data[o + 2] });
      }
      const hmax = Math.max(...comps.map((c) => c.h)), vmax = Math.max(...comps.map((c) => c.v));
      const mcusX = Math.ceil(width / (8 * hmax)), mcusY = Math.ceil(height / (8 * vmax));
      for (const c of comps) {
        c.bw = mcusX * c.h;
        c.bh = mcusY * c.v;
        // blocks that hold image data (non-interleaved scans stop here)
        c.bwData = Math.ceil(Math.ceil((width * c.h) / hmax) / 8);
        c.bhData = Math.ceil(Math.ceil((height * c.v) / vmax) / 8);
        c.coefs = new Int16Array(c.bw * c.bh * 64);
        c.pred = 0;
      }
      frame = { width, height, comps, hmax, vmax, mcusX, mcusY, progressive: m === 0xc2 };
      if (!width || !height) throw new Error('JPEG without a size (DNL) is not supported');
    } else if (m >= 0xc3 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      throw new Error('unsupported JPEG type (arithmetic, lossless or hierarchical)');
    } else if (m === 0xdd) {
      restart = u16(seg);
    } else if (m === 0xee && len >= 14 && data[seg] === 0x41 && data[seg + 1] === 0x64) {
      adobe = data[seg + 11];
    } else if (m === 0xe0 && data[seg] === 0x4a && data[seg + 1] === 0x46) {
      jfif = true;
    } else if (m === 0xda) {
      if (!frame) throw new Error('scan before frame header');
      const ns = data[seg];
      const sc = [];
      for (let i = 0; i < ns; i++) {
        const cid = data[seg + 1 + i * 2], tbl = data[seg + 2 + i * 2];
        const c = frame.comps.find((x) => x.id === cid);
        if (!c) throw new Error('scan names an unknown component');
        sc.push({ c, dc: dcTabs[tbl >> 4], ac: acTabs[tbl & 15] });
      }
      const o = seg + 1 + ns * 2;
      const ss = data[o], se = data[o + 1], ah = data[o + 2] >> 4, al = data[o + 2] & 15;
      p = decodeScan(data, end, frame, sc, ss, se, ah, al, restart);
      continue;
    }
    p = end;
  }
  if (!frame) throw new Error('no frame in JPEG');
  for (const c of frame.comps) {
    c.qz = qts[c.tq];
    if (!c.qz) throw new Error('missing quantization table');
    delete c.pred;
  }
  // colour transform: Adobe flag wins, then JFIF/ids
  let transform = frame.comps.length === 3;
  if (adobe === 0) transform = false;
  else if (adobe >= 1) transform = true;
  else if (!jfif && frame.comps.length === 3 && frame.comps[0].id === 0x52 && frame.comps[1].id === 0x47 && frame.comps[2].id === 0x42) transform = false;
  frame.transform = transform;
  frame.adobe = adobe;
  return frame;
}

// Decodes one scan; returns the position after its entropy-coded data.
function decodeScan(data, p, frame, sc, ss, se, ah, al, restart) {
  const len = data.length;
  let bitBuf = 0, bitCnt = 0, marker = false;

  const fill = () => {
    while (bitCnt <= 24) {
      let b = 0;
      if (!marker && p < len) {
        b = data[p];
        if (b === 0xff) {
          let q = p + 1;
          while (data[q] === 0xff) q++; // fill bytes
          if (data[q] === 0) p = q + 1;
          else { marker = true; b = 0; }
        } else p++;
      }
      bitBuf = (bitBuf << 8) | b;
      bitCnt += 8;
    }
  };
  const bits = (n) => {
    if (bitCnt < n) fill();
    bitCnt -= n;
    return (bitBuf >>> bitCnt) & ((1 << n) - 1);
  };
  const bit = () => {
    if (bitCnt < 1) fill();
    bitCnt--;
    return (bitBuf >>> bitCnt) & 1;
  };
  const huff = (t) => {
    if (bitCnt < 16) fill();
    const e = t.lut[(bitBuf >>> (bitCnt - 9)) & 511];
    if (e) { bitCnt -= e >> 8; return e & 255; }
    let l = 10, code = (bitBuf >>> (bitCnt - 10)) & 1023;
    while (code > t.maxcode[l]) { l++; code = (bitBuf >>> (bitCnt - l)) & ((1 << l) - 1); if (l > 16) return 0; }
    bitCnt -= l;
    return t.symbols[t.valptr[l] + code - t.mincode[l]];
  };
  const extend = (v, s) => (v < 1 << (s - 1) ? v - (1 << s) + 1 : v);
  const receive = (s) => (s ? extend(bits(s), s) : 0);

  let eobrun = 0;
  const progressive = frame.progressive;

  // block decoders; o = offset of the block in coefs
  function baseline(s, co, o) {
    const t = huff(s.dc);
    const c = s.c;
    c.pred += receive(t);
    co[o] = c.pred;
    const ac = s.ac;
    for (let k = 1; k < 64;) {
      const rs = huff(ac);
      const r = rs >> 4, z = rs & 15;
      if (!z) { if (r < 15) break; k += 16; continue; }
      k += r;
      if (k > 63) break;
      co[o + k] = receive(z);
      k++;
    }
  }
  function dcFirst(s, co, o) {
    const t = huff(s.dc);
    s.c.pred += receive(t);
    co[o] = s.c.pred * (1 << al);
  }
  function dcRefine(s, co, o) {
    if (bit()) co[o] |= 1 << al;
  }
  function acFirst(s, co, o) {
    if (eobrun > 0) { eobrun--; return; }
    const ac = s.ac;
    for (let k = ss; k <= se;) {
      const rs = huff(ac);
      const r = rs >> 4, z = rs & 15;
      if (!z) {
        if (r < 15) { eobrun = (1 << r) - 1; if (r) eobrun += bits(r); break; }
        k += 16;
        continue;
      }
      k += r;
      if (k > 63) break;
      co[o + k] = receive(z) * (1 << al);
      k++;
    }
  }
  function acRefine(s, co, o) {
    const p1 = 1 << al, m1 = -1 << al;
    let k = ss;
    if (eobrun <= 0) {
      for (; k <= se; k++) {
        const rs = huff(s.ac);
        let r = rs >> 4, z = rs & 15, val = 0;
        if (z) val = bit() ? p1 : m1;
        else if (r !== 15) {
          eobrun = 1 << r;
          if (r) eobrun += bits(r);
          break;
        }
        do {
          const i = o + k;
          if (co[i] !== 0) {
            if (bit() && (co[i] & p1) === 0) co[i] += co[i] >= 0 ? p1 : m1;
          } else {
            if (--r < 0) break;
          }
          k++;
        } while (k <= se);
        if (val && k <= 63) co[o + k] = val;
      }
    }
    if (eobrun > 0) {
      for (; k <= se; k++) {
        const i = o + k;
        if (co[i] !== 0 && bit() && (co[i] & p1) === 0) co[i] += co[i] >= 0 ? p1 : m1;
      }
      eobrun--;
    }
  }

  let decode;
  if (!progressive) decode = baseline;
  else if (ss === 0) decode = ah ? dcRefine : dcFirst;
  else decode = ah ? acRefine : acFirst;

  for (const s of sc) s.c.pred = 0;

  const resetInterval = () => {
    bitCnt = 0;
    bitBuf = 0;
    // skip to the RST marker and past it
    if (marker) marker = false;
    while (p < len && !(data[p] === 0xff && data[p + 1] >= 0xd0 && data[p + 1] <= 0xd7)) {
      if (data[p] === 0xff && data[p + 1] !== 0 && data[p + 1] !== 0xff) break; // another marker: give up
      p++;
    }
    if (data[p] === 0xff && data[p + 1] >= 0xd0 && data[p + 1] <= 0xd7) p += 2;
    for (const s of sc) s.c.pred = 0;
    eobrun = 0;
  };

  let mcu = 0;
  if (sc.length === 1) {
    const s = sc[0], c = s.c, co = c.coefs;
    for (let by = 0; by < c.bhData; by++) {
      for (let bx = 0; bx < c.bwData; bx++) {
        if (restart && mcu && mcu % restart === 0) resetInterval();
        decode(s, co, (by * c.bw + bx) * 64);
        mcu++;
      }
    }
  } else {
    const { mcusX, mcusY } = frame;
    for (let my = 0; my < mcusY; my++) {
      for (let mx = 0; mx < mcusX; mx++) {
        if (restart && mcu && mcu % restart === 0) resetInterval();
        for (let i = 0; i < sc.length; i++) {
          const s = sc[i], c = s.c, co = c.coefs;
          for (let v = 0; v < c.v; v++) {
            const row = (my * c.v + v) * c.bw + mx * c.h;
            for (let h = 0; h < c.h; h++) decode(s, co, (row + h) * 64);
          }
        }
        mcu++;
      }
    }
  }
  // find the next marker
  if (marker) {
    while (p < len && data[p] !== 0xff) p++;
  }
  while (p < len - 1 && !(data[p] === 0xff && data[p + 1] !== 0 && !(data[p + 1] >= 0xd0 && data[p + 1] <= 0xd7))) p++;
  return p;
}

/* ------------------------------------------------------------------ base */

// a frame layout for the base: Y + Cb + Cr, all from coefficient arrays
function grayToColor(frame) {
  // grayscale -> YCbCr 4:4:4 with zero chroma, so coloured text stays coloured
  const y = frame.comps[0];
  const mk = (id) => ({ id, h: 1, v: 1, tq: 1, bw: y.bw, bh: y.bh, coefs: new Int16Array(y.coefs.length), qz: qualityTable(90, true) });
  return { ...frame, comps: [{ ...y, id: 1, h: 1, v: 1 }, mk(2), mk(3)], hmax: 1, vmax: 1, transform: true };
}

export function canUseCoefficients(frame) {
  const n = frame.comps.length;
  if (n !== 1 && n !== 3) return false;
  if (n === 3 && !frame.transform) return false;
  if (frame.hmax > 2 || frame.vmax > 2) return false;
  if (n === 3 && (frame.comps[1].h !== 1 || frame.comps[1].v !== 1 || frame.comps[2].h !== 1 || frame.comps[2].v !== 1)) return false;
  if (n === 1 && (frame.comps[0].h !== 1 || frame.comps[0].v !== 1)) {
    // a single component is scanned one block at a time whatever its
    // sampling factors: 8x8 MCUs (the coefficient rows keep their stride)
    frame.comps[0].h = frame.comps[0].v = 1;
    frame.hmax = frame.vmax = 1;
    frame.mcusX = Math.ceil(frame.width / 8);
    frame.mcusY = Math.ceil(frame.height / 8);
  }
  return true;
}

/**
 * Frame of coefficients (decodeCoefficients, or fromPixels) -> base.
 * Base: { width, height, hmax, vmax, mcusX, mcusY, comps: [{ h, v, qz }],
 *         header (bytes up to the scan data), bits, mcuOff (bit offsets, nMCU+1),
 *         dcPred (Int16Array (nMCU+1) * ncomp: predictors before each MCU),
 *         dc/ac Huffman (counts, symbols) per table }
 */
export function makeBase(frame) {
  if (frame.comps.length === 1) frame = grayToColor(frame);
  const { mcusX, mcusY, comps } = frame;
  const nc = comps.length, nMCU = mcusX * mcusY;
  const tableOf = (ci) => (ci === 0 ? 0 : 1);

  // pass 1: symbol counts (every symbol at least once, so any block can be coded later)
  const dcFreq = [new Int32Array(257), new Int32Array(257)], acFreq = [new Int32Array(257), new Int32Array(257)];
  for (let t = 0; t < 2; t++) {
    for (let s = 0; s < 12; s++) dcFreq[t][s] = 1;
    acFreq[t][0] = 1;
    acFreq[t][0xf0] = 1;
    for (let r = 0; r < 16; r++) for (let s = 1; s <= 10; s++) acFreq[t][(r << 4) | s] = 1;
  }
  const pred = new Int32Array(nc);
  for (let my = 0; my < mcusY; my++) {
    for (let mx = 0; mx < mcusX; mx++) {
      for (let ci = 0; ci < nc; ci++) {
        const c = comps[ci], co = c.coefs, t = tableOf(ci), df = dcFreq[t], af = acFreq[t];
        for (let v = 0; v < c.v; v++) {
          for (let h = 0; h < c.h; h++) {
            const o = ((my * c.v + v) * c.bw + mx * c.h + h) * 64;
            const d = co[o] - pred[ci];
            pred[ci] = co[o];
            df[d ? 32 - Math.clz32(d < 0 ? -d : d) : 0]++;
            let last = 63;
            while (last > 0 && co[o + last] === 0) last--;
            let r = 0;
            for (let k = 1; k <= last; k++) {
              const x = co[o + k];
              if (!x) { r++; continue; }
              while (r > 15) { af[0xf0]++; r -= 16; }
              af[(r << 4) | (32 - Math.clz32(x < 0 ? -x : x))]++;
              r = 0;
            }
            if (last < 63) af[0]++;
          }
        }
      }
    }
  }
  const dc = dcFreq.map(optimalTable), ac = acFreq.map(optimalTable);
  const enc = { dc: dc.map(encodeTable), ac: ac.map(encodeTable) };

  // pass 2: the bits, with every MCU's offset and predictors
  const w = new BitWriter(Math.max(65536, nMCU * 64));
  const mcuOff = new Uint32Array(nMCU + 1);
  const dcPred = new Int16Array((nMCU + 1) * nc);
  pred.fill(0);
  let m = 0;
  const blocks = comps.map((c) => c.h * c.v);
  for (let my = 0; my < mcusY; my++) {
    for (let mx = 0; mx < mcusX; mx++, m++) {
      w.grow(2048);
      mcuOff[m] = w.pos;
      for (let ci = 0; ci < nc; ci++) dcPred[m * nc + ci] = pred[ci];
      for (let ci = 0; ci < nc; ci++) {
        const c = comps[ci], t = tableOf(ci);
        for (let b = 0; b < blocks[ci]; b++) {
          const o = ((my * c.v + ((b / c.h) | 0)) * c.bw + mx * c.h + (b % c.h)) * 64;
          pred[ci] = encodeBlock(w, c.coefs, o, pred[ci], enc.dc[t], enc.ac[t]);
        }
      }
    }
  }
  mcuOff[m] = w.pos;
  for (let ci = 0; ci < nc; ci++) dcPred[m * nc + ci] = pred[ci];
  const bitsLen = w.pos;
  const bits = new Uint8Array(((bitsLen + 7) >> 3) + 4);
  bits.set(w.buf.subarray(0, (bitsLen + 7) >> 3));
  if (w.n) bits[w.o] = (w.acc << (8 - w.n)) & 255;

  const base = {
    width: frame.width, height: frame.height, hmax: frame.hmax, vmax: frame.vmax, mcusX, mcusY,
    comps: comps.map((c) => ({ h: c.h, v: c.v, qz: c.qz })),
    dc, ac, bits, mcuOff, dcPred,
  };
  return prepareBase(base);
}

// derived tables (not serialized)
function prepareBase(base) {
  base.enc = { dc: base.dc.map(encodeTable), ac: base.ac.map(encodeTable) };
  base.dec = { dc: base.dc.map((t) => decodeTable(t.counts, t.symbols)), ac: base.ac.map((t) => decodeTable(t.counts, t.symbols)) };
  base.dct = base.comps.map((c) => dctTables(c.qz));
  base.header = jpegHeader(base);
  base.mcuW = 8 * base.hmax;
  base.mcuH = 8 * base.vmax;
  return base;
}

// one block; returns its DC (the next predictor). The writer needs ~200 bytes of room.
function encodeBlock(w, co, o, pred, dcT, acT) {
  const out = w.buf;
  let acc = w.acc, n = w.n, p = w.o;
  const dcv = co[o];
  const d = dcv - pred;
  let s = d ? 32 - Math.clz32(d < 0 ? -d : d) : 0;
  let len = dcT.size[s];
  acc = (acc << len) | dcT.code[s]; n += len;
  if (n >= 8) { n -= 8; out[p++] = acc >>> n; if (n >= 8) { n -= 8; out[p++] = acc >>> n; } }
  if (s) {
    acc = (acc << s) | ((d < 0 ? d - 1 : d) & ((1 << s) - 1)); n += s;
    if (n >= 8) { n -= 8; out[p++] = acc >>> n; if (n >= 8) { n -= 8; out[p++] = acc >>> n; } }
  }
  let last = 63;
  while (last > 0 && co[o + last] === 0) last--;
  let r = 0;
  const code = acT.code, size = acT.size;
  for (let k = 1; k <= last; k++) {
    const x = co[o + k];
    if (!x) { r++; continue; }
    while (r > 15) {
      len = size[0xf0]; acc = (acc << len) | code[0xf0]; n += len;
      if (n >= 8) { n -= 8; out[p++] = acc >>> n; if (n >= 8) { n -= 8; out[p++] = acc >>> n; } }
      r -= 16;
    }
    s = 32 - Math.clz32(x < 0 ? -x : x);
    const sym = (r << 4) | s;
    len = size[sym]; acc = (acc << len) | code[sym]; n += len;
    if (n >= 8) { n -= 8; out[p++] = acc >>> n; if (n >= 8) { n -= 8; out[p++] = acc >>> n; } }
    acc = (acc << s) | ((x < 0 ? x - 1 : x) & ((1 << s) - 1)); n += s;
    if (n >= 8) { n -= 8; out[p++] = acc >>> n; if (n >= 8) { n -= 8; out[p++] = acc >>> n; } }
    r = 0;
  }
  if (last < 63) {
    len = size[0]; acc = (acc << len) | code[0]; n += len;
    if (n >= 8) { n -= 8; out[p++] = acc >>> n; if (n >= 8) { n -= 8; out[p++] = acc >>> n; } }
  }
  w.acc = acc; w.n = n; w.o = p;
  return dcv;
}

function jpegHeader(base) {
  const out = [];
  const u16 = (v) => out.push(v >> 8, v & 255);
  out.push(0xff, 0xd8);
  // JFIF APP0
  out.push(0xff, 0xe0); u16(16); out.push(0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0);
  const nc = base.comps.length;
  const wide = base.comps.some((c) => c.qz.some((q) => q > 255));
  for (let i = 0; i < nc; i++) {
    const q = base.comps[i].qz;
    out.push(0xff, 0xdb); u16(2 + 1 + 64 * (wide ? 2 : 1)); out.push((wide ? 16 : 0) | i);
    for (let k = 0; k < 64; k++) wide ? u16(q[k]) : out.push(q[k]);
  }
  out.push(0xff, wide ? 0xc1 : 0xc0); u16(8 + nc * 3); out.push(8); u16(base.height); u16(base.width); out.push(nc);
  base.comps.forEach((c, i) => out.push(i + 1, (c.h << 4) | c.v, i));
  for (const [tc, list] of [[0, base.dc], [1, base.ac]]) {
    list.forEach((t, th) => {
      out.push(0xff, 0xc4); u16(2 + 17 + t.symbols.length); out.push((tc << 4) | th, ...t.counts, ...t.symbols);
    });
  }
  out.push(0xff, 0xda); u16(6 + nc * 2); out.push(nc);
  base.comps.forEach((c, i) => out.push(i + 1, i ? 0x11 : 0x00));
  out.push(0, 63, 0);
  return Uint8Array.from(out);
}

/* ------------------------------------------------------ base (de)serialize */

/** base -> bytes, for the edge cache */
export function serializeBase(b) {
  const meta = JSON.stringify({
    width: b.width, height: b.height, hmax: b.hmax, vmax: b.vmax, mcusX: b.mcusX, mcusY: b.mcusY,
    comps: b.comps.map((c) => ({ h: c.h, v: c.v, qz: Array.from(c.qz) })), dc: b.dc, ac: b.ac, bitsLen: b.bits.length,
  });
  const m = new TextEncoder().encode(meta);
  const parts = [m, b.bits, new Uint8Array(b.mcuOff.buffer, b.mcuOff.byteOffset, b.mcuOff.byteLength), new Uint8Array(b.dcPred.buffer, b.dcPred.byteOffset, b.dcPred.byteLength)];
  const head = new Uint32Array([0x4d4a4231, ...parts.map((x) => x.length)]); // 'MJB1'
  const total = parts.reduce((n, x) => n + ((x.length + 3) & ~3), head.byteLength);
  const out = new Uint8Array(total);
  out.set(new Uint8Array(head.buffer), 0);
  let o = head.byteLength;
  for (const x of parts) { out.set(x, o); o += (x.length + 3) & ~3; }
  return out;
}

export function deserializeBase(buf) {
  let u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.byteOffset & 3) u8 = u8.slice(); // Uint32Array views need 4-byte alignment
  const head = new Uint32Array(u8.buffer, u8.byteOffset, 5);
  if (head[0] !== 0x4d4a4231) throw new Error('not a base');
  let o = 20;
  const take = (n) => { const s = u8.subarray(o, o + n); o += (n + 3) & ~3; return s; };
  const meta = JSON.parse(new TextDecoder().decode(take(head[1])));
  const bits = take(head[2]).slice();
  const off = take(head[3]).slice(), pred = take(head[4]).slice();
  const base = {
    ...meta,
    comps: meta.comps.map((c) => ({ h: c.h, v: c.v, qz: Uint16Array.from(c.qz) })),
    bits, mcuOff: new Uint32Array(off.buffer), dcPred: new Int16Array(pred.buffer),
  };
  delete base.bitsLen;
  return prepareBase(base);
}

/* -------------------------------------------------------- the simple API */

/**
 * JPEG bytes -> base, ready for stamp(). Keeps the image's own coefficients
 * where it can; other JPEGs (CMYK, unusual sampling) are re-encoded once at
 * quality 88. For PNGs or other pixels: makeBase(fromPixels(rgba, w, h)).
 */
export function prepare(bytes) {
  const frame = decodeCoefficients(bytes);
  if (canUseCoefficients(frame)) return makeBase(frame);
  return makeBase(fromPixels(frameToRGBA(frame), frame.width, frame.height, 88));
}

/**
 * Draw a w x h RGBA image (straight alpha, 4 bytes per pixel) at x, y on a
 * base and return the JPEG bytes. Only the 16x16 blocks it covers are
 * re-encoded; parts outside the image are cut off. Pass null to get the base
 * as it is.
 */
export function stamp(base, rgba, x = 0, y = 0, w = base.width, h = base.height) {
  if (!rgba) return patch(base, null);
  x = Math.floor(x); y = Math.floor(y);
  const x0 = Math.max(0, x), y0 = Math.max(0, y);
  const x1 = Math.min(base.width, x + w), y1 = Math.min(base.height, y + h);
  const cols = Math.ceil(base.width / 16);
  const slot = new Int32Array(cols * Math.ceil(base.height / 16)).fill(-1);
  if (x1 <= x0 || y1 <= y0) return patch(base, null);
  // the overlay patch() reads: 16x16 cells of premultiplied planar R, G, B, A
  const cx0 = x0 >> 4, cy0 = y0 >> 4, cx1 = (x1 - 1) >> 4, cy1 = (y1 - 1) >> 4;
  const pool = new Uint8ClampedArray((cx1 - cx0 + 1) * (cy1 - cy0 + 1) * 1024);
  let used = 0;
  for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) slot[cy * cols + cx] = used++ * 1024;
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const i = ((py - y) * w + px - x) * 4, a = rgba[i + 3];
      if (!a) continue;
      const q = slot[(py >> 4) * cols + (px >> 4)] + (py & 15) * 16 + (px & 15), k = a / 255;
      pool[q] = rgba[i] * k; pool[q + 256] = rgba[i + 1] * k; pool[q + 512] = rgba[i + 2] * k; pool[q + 768] = a;
    }
  }
  return patch(base, { cols, slot, pool });
}

/* ---------------------------------------------------------- base decoding */

// decode MCU m of a base into blocks (zigzag coefs, Int16Array(nblocks*64))
function decodeMCU(base, m, out) {
  const bits = base.bits;
  let pos = base.mcuOff[m];
  const nc = base.comps.length;
  out.fill(0);
  let o = 0;
  for (let ci = 0; ci < nc; ci++) {
    const c = base.comps[ci], t = ci ? 1 : 0;
    const dcT = base.dec.dc[t], acT = base.dec.ac[t];
    let pred = base.dcPred[m * nc + ci];
    for (let b = c.h * c.v; b > 0; b--, o += 64) {
      // DC
      let i = pos >>> 3;
      let win = ((bits[i] << 16) | (bits[i + 1] << 8) | bits[i + 2]) >>> (8 - (pos & 7)) & 0xffff;
      let e = dcT.lut[win >>> 7], s, len;
      if (e) { len = e >> 8; s = e & 255; } else { [len, s] = slowHuff(dcT, win); }
      pos += len;
      if (s) {
        i = pos >>> 3;
        win = ((bits[i] << 16) | (bits[i + 1] << 8) | bits[i + 2]) >>> (8 - (pos & 7)) & 0xffff;
        let v = win >>> (16 - s);
        if (v < 1 << (s - 1)) v -= (1 << s) - 1;
        pred += v;
        pos += s;
      }
      out[o] = pred;
      for (let k = 1; k < 64;) {
        i = pos >>> 3;
        win = ((bits[i] << 16) | (bits[i + 1] << 8) | bits[i + 2]) >>> (8 - (pos & 7)) & 0xffff;
        e = acT.lut[win >>> 7];
        if (e) { len = e >> 8; s = e & 255; } else { [len, s] = slowHuff(acT, win); }
        pos += len;
        const r = s >> 4, z = s & 15;
        if (!z) { if (r < 15) break; k += 16; continue; }
        k += r;
        i = pos >>> 3;
        win = ((bits[i] << 16) | (bits[i + 1] << 8) | bits[i + 2]) >>> (8 - (pos & 7)) & 0xffff;
        let v = win >>> (16 - z);
        if (v < 1 << (z - 1)) v -= (1 << z) - 1;
        pos += z;
        if (k < 64) out[o + k] = v;
        k++;
      }
    }
  }
}

function slowHuff(t, win) {
  for (let l = 10; l <= 16; l++) {
    const code = win >>> (16 - l);
    if (code <= t.maxcode[l]) return [l, t.symbols[t.valptr[l] + code - t.mincode[l]]];
  }
  throw new Error('bad Huffman code in base');
}

/* -------------------------------------------------------------- DCT */

// natural index -> zigzag index
const IZ = new Uint8Array(64);
for (let k = 0; k < 64; k++) IZ[ZZ[k]] = k;

// dequantize + float AAN IDCT; out = level-shifted samples (-128..127), natural order
function idct(co, o, mul, out, ws) {
  // columns, dequantizing on the way in
  for (let c = 0; c < 8; c++) {
    const z0 = co[o + IZ[c]], z1 = co[o + IZ[8 + c]], z2 = co[o + IZ[16 + c]], z3 = co[o + IZ[24 + c]];
    const z4 = co[o + IZ[32 + c]], z5 = co[o + IZ[40 + c]], z6 = co[o + IZ[48 + c]], z7 = co[o + IZ[56 + c]];
    if ((z1 | z2 | z3 | z4 | z5 | z6 | z7) === 0) {
      const d = z0 * mul[c];
      ws[c] = ws[8 + c] = ws[16 + c] = ws[24 + c] = ws[32 + c] = ws[40 + c] = ws[48 + c] = ws[56 + c] = d;
      continue;
    }
    let t0 = z0 * mul[c], t1 = z2 * mul[16 + c], t2 = z4 * mul[32 + c], t3 = z6 * mul[48 + c];
    let t10 = t0 + t2, t11 = t0 - t2, t13 = t1 + t3, t12 = (t1 - t3) * 1.414213562 - t13;
    t0 = t10 + t13; t3 = t10 - t13; t1 = t11 + t12; t2 = t11 - t12;
    const i1 = z1 * mul[8 + c], i3 = z3 * mul[24 + c], i5 = z5 * mul[40 + c], i7 = z7 * mul[56 + c];
    const z13 = i5 + i3, z10 = i5 - i3, z11 = i1 + i7, z12 = i1 - i7;
    const t7 = z11 + z13;
    t11 = (z11 - z13) * 1.414213562;
    const zz5 = (z10 + z12) * 1.847759065;
    t10 = 1.0823922 * z12 - zz5;
    t12 = -2.61312593 * z10 + zz5;
    const t6 = t12 - t7, t5 = t11 - t6, t4 = t10 + t5;
    ws[c] = t0 + t7; ws[56 + c] = t0 - t7;
    ws[8 + c] = t1 + t6; ws[48 + c] = t1 - t6;
    ws[16 + c] = t2 + t5; ws[40 + c] = t2 - t5;
    ws[32 + c] = t3 + t4; ws[24 + c] = t3 - t4;
  }
  // rows; the 1/8 scale and rounding folded into the output
  for (let r = 0; r < 64; r += 8) {
    let t0 = ws[r], t1 = ws[r + 2], t2 = ws[r + 4], t3 = ws[r + 6];
    let t10 = t0 + t2, t11 = t0 - t2, t13 = t1 + t3, t12 = (t1 - t3) * 1.414213562 - t13;
    t0 = t10 + t13; t3 = t10 - t13; t1 = t11 + t12; t2 = t11 - t12;
    const i1 = ws[r + 1], i3 = ws[r + 3], i5 = ws[r + 5], i7 = ws[r + 7];
    const z13 = i5 + i3, z10 = i5 - i3, z11 = i1 + i7, z12 = i1 - i7;
    const t7 = z11 + z13;
    t11 = (z11 - z13) * 1.414213562;
    const z5 = (z10 + z12) * 1.847759065;
    t10 = 1.0823922 * z12 - z5;
    t12 = -2.61312593 * z10 + z5;
    const t6 = t12 - t7, t5 = t11 - t6, t4 = t10 + t5;
    out[r] = clampS(t0 + t7); out[r + 7] = clampS(t0 - t7);
    out[r + 1] = clampS(t1 + t6); out[r + 6] = clampS(t1 - t6);
    out[r + 2] = clampS(t2 + t5); out[r + 5] = clampS(t2 - t5);
    out[r + 4] = clampS(t3 + t4); out[r + 3] = clampS(t3 - t4);
  }
}
// x/8 rounded, clamped to -128..127
const clampS = (x) => { const v = ((x * 0.125 + 1024.5) | 0) - 1024; return v < -128 ? -128 : v > 127 ? 127 : v; };

// float AAN FDCT of level-shifted samples (natural order, modified in place) + quantize into co (zigzag)
function fdctQuant(d, div, co, o) {
  for (let r = 0; r < 64; r += 8) {
    const t0 = d[r] + d[r + 7], t7 = d[r] - d[r + 7], t1 = d[r + 1] + d[r + 6], t6 = d[r + 1] - d[r + 6];
    const t2 = d[r + 2] + d[r + 5], t5 = d[r + 2] - d[r + 5], t3 = d[r + 3] + d[r + 4], t4 = d[r + 3] - d[r + 4];
    let t10 = t0 + t3, t13 = t0 - t3, t11 = t1 + t2, t12 = t1 - t2;
    d[r] = t10 + t11; d[r + 4] = t10 - t11;
    const z1 = (t12 + t13) * 0.707106781;
    d[r + 2] = t13 + z1; d[r + 6] = t13 - z1;
    t10 = t4 + t5; t11 = t5 + t6; t12 = t6 + t7;
    const z5 = (t10 - t12) * 0.382683433, z2 = 0.5411961 * t10 + z5, z4 = 1.306562965 * t12 + z5, z3 = t11 * 0.707106781;
    const z11 = t7 + z3, z13 = t7 - z3;
    d[r + 5] = z13 + z2; d[r + 3] = z13 - z2; d[r + 1] = z11 + z4; d[r + 7] = z11 - z4;
  }
  for (let c = 0; c < 8; c++) {
    const t0 = d[c] + d[56 + c], t7 = d[c] - d[56 + c], t1 = d[8 + c] + d[48 + c], t6 = d[8 + c] - d[48 + c];
    const t2 = d[16 + c] + d[40 + c], t5 = d[16 + c] - d[40 + c], t3 = d[24 + c] + d[32 + c], t4 = d[24 + c] - d[32 + c];
    let t10 = t0 + t3, t13 = t0 - t3, t11 = t1 + t2, t12 = t1 - t2;
    d[c] = t10 + t11; d[32 + c] = t10 - t11;
    const z1 = (t12 + t13) * 0.707106781;
    d[16 + c] = t13 + z1; d[48 + c] = t13 - z1;
    t10 = t4 + t5; t11 = t5 + t6; t12 = t6 + t7;
    const z5 = (t10 - t12) * 0.382683433, z2 = 0.5411961 * t10 + z5, z4 = 1.306562965 * t12 + z5, z3 = t11 * 0.707106781;
    const z11 = t7 + z3, z13 = t7 - z3;
    d[40 + c] = z13 + z2; d[24 + c] = z13 - z2; d[8 + c] = z11 + z4; d[56 + c] = z11 - z4;
  }
  for (let i = 0; i < 64; i++) co[o + IZ[i]] = ((d[i] * div[i] + 16384.5) | 0) - 16384;
}

/* -------------------------------------------------------------- patching */

const scratch = {
  ws: new Float64Array(64), px: new Float64Array(64), blocks: new Int16Array(10 * 64),
  // parts of one overlay cell as premultiplied level-shifted Y', Cb', Cr' and
  // alpha 0..1 (planar, like the overlay), and flags of its quadrants (drawMCU)
  cell: new Float32Array(1024), quad: new Uint8Array(4),
};

/**
 * Draw an overlay on a base and return JPEG bytes.
 * overlay: from text.js renderOverlay (16x16 cells of premultiplied RGBA), or null
 */
export function patch(base, overlay) {
  const { mcusX, mcusY, mcuW, mcuH } = base;
  const nc = base.comps.length, nMCU = mcusX * mcusY;
  // 1 = drawn on, 2 = only its DC predictors changed
  const touched = new Uint8Array(nMCU + 1);
  const slots = overlay ? overlay.slot : [];
  const cols = overlay ? overlay.cols : 0;
  for (let ci = 0; ci < slots.length; ci++) {
    if (slots[ci] < 0) continue;
    const cell = overlay.pool.subarray(slots[ci], slots[ci] + 1024);
    const cx = (ci % cols) * 16, cy = ((ci / cols) | 0) * 16;
    for (let y0 = 0; y0 < 16; y0 += mcuH) {
      for (let x0 = 0; x0 < 16; x0 += mcuW) {
        const mx = (cx + x0) / mcuW, my = (cy + y0) / mcuH;
        if (mx >= mcusX || my >= mcusY) continue;
        let any = false;
        for (let y = y0; y < y0 + mcuH && !any; y++) for (let x = x0; x < x0 + mcuW; x++) if (cell[768 + y * 16 + x] > 0) { any = true; break; }
        if (any) touched[my * mcusX + mx] = 1;
      }
    }
  }
  for (let m = 0; m < nMCU; m++) if (touched[m] === 1 && !touched[m + 1]) touched[m + 1] = 2;
  touched[nMCU] = 0;

  const w = new BitWriter(base.bits.length + 4096);
  const outPred = new Int32Array(nc);
  const blocks = scratch.blocks;
  const perComp = base.comps.map((c) => c.h * c.v);
  let m = 0;
  while (m < nMCU) {
    if (!touched[m]) {
      let e = m;
      while (e < nMCU && !touched[e]) e++;
      w.copy(base.bits, base.mcuOff[m], base.mcuOff[e]);
      for (let ci = 0; ci < nc; ci++) outPred[ci] = base.dcPred[e * nc + ci];
      m = e;
      continue;
    }
    decodeMCU(base, m, blocks);
    if (touched[m] === 1) drawMCU(base, m, blocks, overlay);
    w.grow(4096);
    let o = 0;
    for (let ci = 0; ci < nc; ci++) {
      const t = ci ? 1 : 0;
      for (let b = 0; b < perComp[ci]; b++, o += 64) outPred[ci] = encodeBlock(w, blocks, o, outPred[ci], base.enc.dc[t], base.enc.ac[t]);
    }
    m++;
  }
  return assemble(base.header, w.finish());
}

function assemble(header, bytes) {
  // byte stuffing: 0xFF -> 0xFF 0x00
  let ff = 0;
  for (let i = bytes.indexOf(0xff); i >= 0; i = bytes.indexOf(0xff, i + 1)) ff++;
  const out = new Uint8Array(header.length + bytes.length + ff + 2);
  out.set(header, 0);
  let o = header.length, s = 0;
  for (let i = ff ? bytes.indexOf(0xff) : -1; i >= 0; i = bytes.indexOf(0xff, i + 1)) {
    out.set(bytes.subarray(s, i + 1), o);
    o += i + 1 - s;
    out[o++] = 0;
    s = i + 1;
  }
  out.set(bytes.subarray(s), o);
  o += bytes.length - s;
  out[o++] = 0xff;
  out[o++] = 0xd9;
  return out;
}

// BT.601 full range, level-shifted (Y - 128); applied to premultiplied RGB
const Y_R = 0.299, Y_G = 0.587, Y_B = 0.114;
const CB_R = -0.168735892, CB_G = -0.331264108, CB_B = 0.5;
const CR_R = 0.5, CR_G = -0.418687589, CR_B = -0.081312411;

// An overlay cell's 8x8 quadrant qd (0..3, row-major) of premultiplied RGBA
// bytes at pool[at]: 0 = nothing drawn, 1 = partly, 2 = opaque, 3 = opaque in
// one colour
function quadFlag(pool, at, qd) {
  const q0 = at + (qd >> 1) * 128 + (qd & 1) * 8;
  let any = false, opaque = true, uni = true;
  const r0 = pool[q0], g0 = pool[q0 + 256], b0 = pool[q0 + 512];
  for (let y = 0; y < 8; y++) {
    for (let x = 0, i = q0 + y * 16; x < 8; x++, i++) {
      const a = pool[i + 768];
      if (a > 0) any = true;
      if (a < 255) { opaque = false; uni = false; } else if (uni && (pool[i] !== r0 || pool[i + 256] !== g0 || pool[i + 512] !== b0)) uni = false;
    }
  }
  return !any ? 0 : !opaque ? 1 : uni ? 3 : 2;
}

// the quadrant's pixels -> scratch.cell (same layout): premultiplied
// level-shifted Y', Cb', Cr' and alpha 0..1
function quadYcc(pool, at, qd) {
  const c = scratch.cell;
  const q0 = (qd >> 1) * 128 + (qd & 1) * 8;
  for (let y = 0; y < 8; y++) {
    for (let x = 0, i = q0 + y * 16; x < 8; x++, i++) {
      const r = pool[at + i], g = pool[at + 256 + i], b = pool[at + 512 + i], a = pool[at + 768 + i] * (1 / 255);
      c[i] = Y_R * r + Y_G * g + Y_B * b - 128 * a;
      c[i + 256] = CB_R * r + CB_G * g + CB_B * b;
      c[i + 512] = CR_R * r + CR_G * g + CR_B * b;
      c[i + 768] = a;
    }
  }
}

// component ci of one opaque pixel (pool[i]) as quadYcc stores it
function yccOf(pool, i, ci) {
  const r = pool[i], g = pool[i + 256], b = pool[i + 512];
  return Math.fround(ci === 0 ? Y_R * r + Y_G * g + Y_B * b - 128 * (pool[i + 768] * (1 / 255)) : ci === 1 ? CB_R * r + CB_G * g + CB_B * b : CR_R * r + CR_G * g + CR_B * b);
}

// draw the overlay onto the decoded blocks of MCU m
function drawMCU(base, m, blocks, overlay) {
  const { mcusX, hmax, vmax, mcuW, mcuH } = base;
  const px0 = (m % mcusX) * mcuW, py0 = ((m / mcusX) | 0) * mcuH;
  const at = overlay.slot[(py0 >> 4) * overlay.cols + (px0 >> 4)];
  if (at < 0) return;
  const pool = overlay.pool;
  const { ws, px, cell, quad } = scratch;
  const cx0 = px0 & 15, cy0 = py0 & 15;
  // the cell's quadrants in this MCU (each quadrant is in exactly one): flags
  // now, pixels converted (conv) when a block needs them
  for (let qy = cy0 >> 3; qy <= (cy0 + mcuH - 1) >> 3; qy++) {
    for (let qx = cx0 >> 3; qx <= (cx0 + mcuW - 1) >> 3; qx++) quad[qy * 2 + qx] = quadFlag(pool, at, qy * 2 + qx);
  }
  let conv = 0;
  const A = 768; // alpha plane
  let o = 0;
  for (let ci = 0; ci < base.comps.length; ci++) {
    const c = base.comps[ci];
    const sx = hmax / c.h, sy = vmax / c.v;
    const P = ci * 256; // this component's plane
    const { idct: mul, fdct: div } = base.dct[ci];
    for (let bv = 0; bv < c.v; bv++) {
      for (let bh = 0; bh < c.h; bh++, o += 64) {
        // the block's pixel area within the cell
        const bx0 = cx0 + bh * 8 * sx, by0 = cy0 + bv * 8 * sy;
        // quadrants it covers
        const qx0 = bx0 >> 3, qx1 = (bx0 + 8 * sx - 1) >> 3, qy0 = by0 >> 3, qy1 = (by0 + 8 * sy - 1) >> 3;
        let any = false, opaque = true, uni = true;
        for (let qy = qy0; qy <= qy1; qy++) {
          for (let qx = qx0; qx <= qx1; qx++) {
            const f = quad[qy * 2 + qx];
            if (f) any = true;
            if (f < 2) opaque = false;
            if (f !== 3) uni = false;
          }
        }
        if (!any) continue;
        if (uni) {
          // one colour all over (and the same in every quadrant): only a DC coefficient
          const q = at + by0 * 16 + bx0;
          let same = true;
          for (let qy = qy0; qy <= qy1 && same; qy++) {
            for (let qx = qx0; qx <= qx1; qx++) {
              const i = at + qy * 128 + qx * 8;
              if (pool[i] !== pool[q] || pool[i + 256] !== pool[q + 256] || pool[i + 512] !== pool[q + 512]) same = false;
            }
          }
          if (same) {
            blocks.fill(0, o, o + 64);
            blocks[o] = ((yccOf(pool, q, ci) * 64 * div[0] + 16384.5) | 0) - 16384;
            continue;
          }
        }
        for (let qy = qy0; qy <= qy1; qy++) {
          for (let qx = qx0; qx <= qx1; qx++) {
            const bit = 1 << (qy * 2 + qx);
            if (!(conv & bit)) { quadYcc(pool, at, qy * 2 + qx); conv |= bit; }
          }
        }
        if (opaque) px.fill(0);
        else idct(blocks, o, mul, px, ws);
        if (sx === 1 && sy === 1) {
          for (let j = 0, n = 0; j < 8; j++) {
            for (let i = 0, q = (by0 + j) * 16 + bx0; i < 8; i++, n++, q++) {
              const a = cell[A + q];
              if (a > 0) px[n] = cell[P + q] + px[n] * (1 - a);
            }
          }
        } else if (sx === 2 && sy === 2) {
          for (let j = 0, n = 0; j < 8; j++) {
            for (let i = 0, q = (by0 + 2 * j) * 16 + bx0; i < 8; i++, n++, q += 2) {
              const a = cell[A + q] + cell[A + q + 1] + cell[A + q + 16] + cell[A + q + 17];
              if (a > 0) { const c = P + q; px[n] = (cell[c] + cell[c + 1] + cell[c + 16] + cell[c + 17]) * 0.25 + px[n] * (1 - a * 0.25); }
            }
          }
        } else {
          const area = sx * sy;
          for (let j = 0, n = 0; j < 8; j++) {
            for (let i = 0; i < 8; i++, n++) {
              let a = 0, v = 0;
              for (let y = 0; y < sy; y++) {
                for (let x = 0, q = (by0 + j * sy + y) * 16 + bx0 + i * sx; x < sx; x++, q++) { a += cell[A + q]; v += cell[P + q]; }
              }
              if (a > 0) px[n] = v / area + px[n] * (1 - a / area);
            }
          }
        }
        fdctQuant(px, div, blocks, o);
      }
    }
  }
}

/* -------------------------------------------------- pixels from a base */

/**
 * Decode a rectangle of a base to RGB (Uint8Array, 3 bytes per pixel).
 * Chroma is upsampled by replication, so any MCU decodes the same on its own.
 */
export function decodeRGB(base, x0 = 0, y0 = 0, w = base.width, h = base.height) {
  const out = new Uint8Array(w * h * 3);
  const { mcusX, mcuW, mcuH, hmax, vmax } = base;
  const blocks = new Int16Array(10 * 64);
  const planes = base.comps.map((c) => new Float64Array(c.h * c.v * 64));
  const { ws } = scratch;
  const tmp = new Float64Array(64);
  const mx0 = Math.floor(x0 / mcuW), mx1 = Math.ceil((x0 + w) / mcuW), my0 = Math.floor(y0 / mcuH), my1 = Math.ceil((y0 + h) / mcuH);
  for (let my = my0; my < my1; my++) {
    for (let mx = mx0; mx < mx1; mx++) {
      decodeMCU(base, my * mcusX + mx, blocks);
      let o = 0;
      base.comps.forEach((c, ci) => {
        const pl = planes[ci], pw = c.h * 8;
        for (let bv = 0; bv < c.v; bv++) {
          for (let bh = 0; bh < c.h; bh++, o += 64) {
            idct(blocks, o, base.dct[ci].idct, tmp, ws);
            for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) pl[(bv * 8 + j) * pw + bh * 8 + i] = tmp[j * 8 + i];
          }
        }
      });
      const Y = planes[0], Cb = planes[1], Cr = planes[2];
      const c1 = base.comps[1];
      const sx = hmax / c1.h, sy = vmax / c1.v, cw = c1.h * 8, yw = base.comps[0].h * 8;
      for (let j = 0; j < mcuH; j++) {
        const py = my * mcuH + j - y0;
        if (py < 0 || py >= h) continue;
        for (let i = 0; i < mcuW; i++) {
          const pxx = mx * mcuW + i - x0;
          if (pxx < 0 || pxx >= w) continue;
          const yy = Y[j * yw + i] + 128;
          const ci = ((j / sy) | 0) * cw + ((i / sx) | 0);
          const cb = Cb[ci], cr = Cr[ci];
          const q = (py * w + pxx) * 3;
          out[q] = clamp8(yy + 1.402 * cr);
          out[q + 1] = clamp8(yy - 0.344136286 * cb - 0.714136286 * cr);
          out[q + 2] = clamp8(yy + 1.772 * cb);
        }
      }
    }
  }
  return out;
}
const clamp8 = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

/* ------------------------------------------------------ base from pixels */

/**
 * RGB(A) pixels -> coefficient frame (YCbCr 4:2:0), ready for makeBase.
 * rgba: 4 bytes per pixel (alpha ignored, composite before) or 3 with stride 3.
 */
export function fromPixels(pix, width, height, quality = 88, bpp = 4) {
  const hmax = 2, vmax = 2;
  const mcusX = Math.ceil(width / 16), mcusY = Math.ceil(height / 16);
  const comps = [
    { id: 1, h: 2, v: 2, qz: qualityTable(quality, false) },
    { id: 2, h: 1, v: 1, qz: qualityTable(quality, true) },
    { id: 3, h: 1, v: 1, qz: qualityTable(quality, true) },
  ];
  for (const c of comps) { c.bw = mcusX * c.h; c.bh = mcusY * c.v; c.coefs = new Int16Array(c.bw * c.bh * 64); }
  const div = comps.map((c) => dctTables(c.qz).fdct);
  const d = new Float64Array(64), cb = new Float64Array(64), cr = new Float64Array(64);
  const at = (x, y) => (Math.min(y, height - 1) * width + Math.min(x, width - 1)) * bpp;
  for (let my = 0; my < mcusY; my++) {
    for (let mx = 0; mx < mcusX; mx++) {
      cb.fill(0); cr.fill(0);
      for (let b = 0; b < 4; b++) {
        const bx = mx * 16 + (b & 1) * 8, by = my * 16 + (b >> 1) * 8;
        for (let j = 0; j < 8; j++) {
          for (let i = 0; i < 8; i++) {
            const q = at(bx + i, by + j);
            const r = pix[q], g = pix[q + 1], bl = pix[q + 2];
            d[j * 8 + i] = Y_R * r + Y_G * g + Y_B * bl - 128;
            const ci = (((b >> 1) * 8 + j) >> 1) * 8 + (((b & 1) * 8 + i) >> 1);
            cb[ci] += (CB_R * r + CB_G * g + CB_B * bl) / 4;
            cr[ci] += (CR_R * r + CR_G * g + CR_B * bl) / 4;
          }
        }
        fdctQuant(d, div[0], comps[0].coefs, ((my * 2 + (b >> 1)) * comps[0].bw + mx * 2 + (b & 1)) * 64);
      }
      fdctQuant(cb, div[1], comps[1].coefs, (my * comps[1].bw + mx) * 64);
      fdctQuant(cr, div[2], comps[2].coefs, (my * comps[2].bw + mx) * 64);
    }
  }
  return { width, height, comps, hmax, vmax, mcusX, mcusY, transform: true };
}

/**
 * Full decode of a coefficient frame to RGBA (for resizing, GIFs, PNG output).
 * Handles 1, 3 (YCbCr or RGB) and 4 (Adobe CMYK/YCCK) components, any sampling.
 */
export function frameToRGBA(frame) {
  const { width, height, comps, hmax, vmax } = frame;
  const out = new Uint8ClampedArray(width * height * 4);
  const { ws } = scratch;
  const tmp = new Float64Array(64);
  // each component to a full-size plane (box upsampling)
  const planes = comps.map((c) => {
    const mul = dctTables(c.qz).idct;
    const pw = c.bw * 8, ph = c.bh * 8;
    const plane = new Uint8ClampedArray(pw * ph);
    for (let by = 0; by < c.bh; by++) {
      for (let bx = 0; bx < c.bw; bx++) {
        idct(c.coefs, (by * c.bw + bx) * 64, mul, tmp, ws);
        for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) plane[(by * 8 + j) * pw + bx * 8 + i] = tmp[j * 8 + i] + 128;
      }
    }
    return { plane, pw, sx: hmax / c.h, sy: vmax / c.v };
  });
  const n = comps.length;
  const [p0, p1 = p0, p2 = p0, p3 = p0] = planes;
  for (let y = 0; y < height; y++) {
    const r0 = ((y / p0.sy) | 0) * p0.pw, r1 = ((y / p1.sy) | 0) * p1.pw, r2 = ((y / p2.sy) | 0) * p2.pw, r3 = ((y / p3.sy) | 0) * p3.pw;
    for (let x = 0; x < width; x++) {
      const v0 = p0.plane[r0 + ((x / p0.sx) | 0)];
      const q = (y * width + x) * 4;
      if (n < 3) { out[q] = out[q + 1] = out[q + 2] = v0; out[q + 3] = 255; continue; }
      const v1 = p1.plane[r1 + ((x / p1.sx) | 0)], v2 = p2.plane[r2 + ((x / p2.sx) | 0)];
      let r = v0, g = v1, b = v2;
      if (frame.transform) {
        const cb = v1 - 128, cr = v2 - 128;
        r = v0 + 1.402 * cr; g = v0 - 0.344136286 * cb - 0.714136286 * cr; b = v0 + 1.772 * cb;
      }
      if (n === 4) {
        // Adobe CMYK/YCCK is stored inverted: rgb = cmy * k
        const k = p3.plane[r3 + ((x / p3.sx) | 0)] / 255;
        r = clamp8(r) * k; g = clamp8(g) * k; b = clamp8(b) * k;
      }
      out[q] = r; out[q + 1] = g; out[q + 2] = b; out[q + 3] = 255;
    }
  }
  return out;
}
