// Text layers -> premultiplied RGBA pixels, without a vector library.
//
// Glyph outlines (fonts.js) are transformed straight to output pixels and
// filled with an exact-area accumulation rasterizer (the font-rs method). The
// outline (a round-joined stroke under the fill, like the editor's canvas)
// is the glyph shape grown by half the stroke width: pixels within that
// distance of an edge, found by measuring each pixel near the edges.
//
// The result is an "overlay": the output image cut into 16x16 cells, with
// pixels only in the cells that something was drawn on (8-bit premultiplied
// RGBA, like a canvas). The encoders only touch those cells.

import core from '../../core.js';
import { fontStack } from './fonts.js';

// no emoji shaping here (opentype.js applies no GSUB for these), so emoji
// sequences render as their parts; skin tones would add a stray swatch and
// keycaps a stray box, so those modifiers are dropped instead
const EMOJI_MODIFIERS = /[\u20E3\u{1F3FB}-\u{1F3FF}]/gu;
const TAN12 = Math.tan((12 * Math.PI) / 180);
const TOL = 0.15; // curve flattening tolerance, output pixels

const rgbOf = (hex) => {
  const n = parseInt(String(hex).replace('#', ''), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/* --------------------------------------------------------------- geometry */

// collects flattened closed contours in output pixels
class Path {
  constructor() {
    this.pts = []; // flat x,y list
    this.contours = []; // [start, end) indices into pts (point indices)
    this.start = 0;
    this.minX = Infinity; this.minY = Infinity; this.maxX = -Infinity; this.maxY = -Infinity;
  }
  move(x, y) { this.close(); this.start = this.pts.length / 2; this.add(x, y); }
  add(x, y) {
    this.pts.push(x, y);
    if (x < this.minX) this.minX = x;
    if (x > this.maxX) this.maxX = x;
    if (y < this.minY) this.minY = y;
    if (y > this.maxY) this.maxY = y;
  }
  close() {
    const n = this.pts.length / 2;
    if (n - this.start >= 2) this.contours.push([this.start, n]);
    this.start = n;
  }
  get empty() { return this.minX > this.maxX; }
}

// glyph outline (em, y up) at pen position -> path, through the affine m
function addOutline(path, o, size, ox, oy, m, italic, lx, by) {
  const [a, b, c, d, e, f] = m;
  let cx = 0, cy = 0, sx0 = 0, sy0 = 0;
  // em -> line space (y down) -> skew -> output
  const X = (gx, gy) => { const x = ox + gx * size, y = oy - gy * size; return italic ? x - TAN12 * (y - by) : x; };
  const Y = (gx, gy) => oy - gy * size;
  const T = (gx, gy) => { const x = X(gx, gy), y = Y(gx, gy); return [a * x + c * y + e, b * x + d * y + f]; };
  for (let i = 0; i < o.length;) {
    const t = o[i];
    if (t === 0) {
      [cx, cy] = T(o[i + 1], o[i + 2]); sx0 = cx; sy0 = cy;
      path.move(cx, cy); i += 3;
    } else if (t === 1) {
      [cx, cy] = T(o[i + 1], o[i + 2]); path.add(cx, cy); i += 3;
    } else if (t === 2) {
      const [x1, y1] = T(o[i + 1], o[i + 2]), [x2, y2] = T(o[i + 3], o[i + 4]);
      const dd = Math.hypot(cx - 2 * x1 + x2, cy - 2 * y1 + y2);
      const n = Math.max(1, Math.ceil(Math.sqrt(dd / (4 * TOL))));
      for (let k = 1; k <= n; k++) {
        const s = k / n, u = 1 - s;
        path.add(u * u * cx + 2 * u * s * x1 + s * s * x2, u * u * cy + 2 * u * s * y1 + s * s * y2);
      }
      cx = x2; cy = y2; i += 5;
    } else if (t === 3) {
      const [x1, y1] = T(o[i + 1], o[i + 2]), [x2, y2] = T(o[i + 3], o[i + 4]), [x3, y3] = T(o[i + 5], o[i + 6]);
      const dd = Math.max(Math.hypot(cx - 2 * x1 + x2, cy - 2 * y1 + y2), Math.hypot(x1 - 2 * x2 + x3, y1 - 2 * y2 + y3));
      const n = Math.max(1, Math.ceil(Math.sqrt((3 * dd) / (4 * TOL))));
      for (let k = 1; k <= n; k++) {
        const s = k / n, u = 1 - s;
        path.add(u * u * u * cx + 3 * u * u * s * x1 + 3 * u * s * s * x2 + s * s * s * x3, u * u * u * cy + 3 * u * u * s * y1 + 3 * u * s * s * y2 + s * s * s * y3);
      }
      cx = x3; cy = y3; i += 7;
    } else {
      if (cx !== sx0 || cy !== sy0) path.add(sx0, sy0);
      path.close(); i += 1;
    }
  }
  path.close();
}

/* ------------------------------------------------------------ rasterizing */

// signed-area accumulation (font-rs): a = Float32Array(W * H), points relative to the buffer
// (x is clamped to the buffer: what's left of it still counts, what's right of it doesn't matter)
// span: per row, the first and last column written (lo[y], hi[y])
function accumulate(acc, W, H, pts, contours, dx, dy, span) {
  const xmax = W - 2;
  const cx = (x) => (x < 0 ? 0 : x > xmax ? xmax : x);
  for (const [s, e] of contours) {
    for (let i = s; i < e; i++) {
      const j = i + 1 < e ? i + 1 : s;
      line(acc, W, H, cx(pts[2 * i] - dx), pts[2 * i + 1] - dy, cx(pts[2 * j] - dx), pts[2 * j + 1] - dy, span);
    }
  }
}

function line(a, W, H, x0, y0, x1, y1, span) {
  const lo = span.lo, hi = span.hi;
  if (y0 === y1) return;
  let dir = 1;
  if (y0 > y1) { dir = -1; let t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
  const dxdy = (x1 - x0) / (y1 - y0);
  let x = x0;
  if (y0 < 0) { x -= y0 * dxdy; }
  const yEnd = Math.min(H, Math.ceil(y1));
  for (let y = Math.max(0, Math.floor(y0)); y < yEnd; y++) {
    const ls = y * W;
    const dy = Math.min(y + 1, y1) - Math.max(y, y0);
    const xn = x + dxdy * dy;
    const d = dy * dir;
    const xa = x < xn ? x : xn, xb = x < xn ? xn : x;
    const xaf = Math.floor(xa), xai = xaf | 0;
    const xbc = Math.ceil(xb), xbi = xbc | 0;
    if (xai < lo[y]) lo[y] = xai;
    if (xbi + 1 > hi[y]) hi[y] = xbi + 1;
    if (xbi <= xai + 1) {
      const xmf = 0.5 * (x + xn) - xaf;
      a[ls + xai] += d - d * xmf;
      a[ls + xai + 1] += d * xmf;
    } else {
      const s = 1 / (xb - xa);
      const x0f = xa - xaf;
      const a0 = 0.5 * s * (1 - x0f) * (1 - x0f);
      const x1f = xb - xbc + 1;
      const am = 0.5 * s * x1f * x1f;
      a[ls + xai] += d * a0;
      if (xbi === xai + 2) {
        a[ls + xai + 1] += d * (1 - a0 - am);
      } else {
        const a1 = s * (1.5 - x0f);
        a[ls + xai + 1] += d * (a1 - a0);
        for (let xi = xai + 2; xi < xbi - 1; xi++) a[ls + xi] += d * s;
        const a2 = a1 + (xbi - xai - 3) * s;
        a[ls + xbi - 1] += d * (1 - a2 - am);
      }
      a[ls + xbi] += d * am;
    }
    x = xn;
  }
}

// accumulation buffer -> coverage 0..1 (in place), within the row spans
function coverage(a, W, H, span) {
  for (let y = 0; y < H; y++) {
    if (span.hi[y] <= span.lo[y]) continue;
    let s = 0;
    for (let i = y * W + span.lo[y], e = y * W + Math.min(W, span.hi[y] + 1); i < e; i++) {
      s += a[i];
      const v = s < 0 ? -s : s;
      a[i] = v > 1 ? 1 : v;
    }
  }
}

// min squared distance from pixel centres to the contour edges, kept where
// it's below reach^2: dist starts at reach^2 (0 inside a glyph), and pixels
// already closer than inner2 (fully covered by the outline) aren't measured again
function edgeDistance(dist, W, H, pts, contours, dx, dy, reach, inner2, span) {
  for (const [s, e] of contours) {
    for (let i = s; i < e; i++) {
      const j = i + 1 < e ? i + 1 : s;
      segDist(dist, W, H, pts[2 * i] - dx, pts[2 * i + 1] - dy, pts[2 * j] - dx, pts[2 * j + 1] - dy, reach, inner2, span);
    }
  }
}

function segDist(dist, W, H, ax, ay, bx, by, R, inner2, span) {
  const vx = bx - ax, vy = by - ay;
  const ll = vx * vx + vy * vy, L = Math.sqrt(ll), RL = R * L, R2 = R * R;
  const inv = ll > 1e-12 ? 1 / ll : 0;
  const y0 = Math.max(0, Math.floor(Math.min(ay, by) - R)), y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by) + R));
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5 - ay;
    // where this row crosses the points within R of the segment (a capsule,
    // so one interval): the discs around both ends and the band between them,
    // in x relative to the segment's start
    let lo = Infinity, hi = -Infinity;
    let q = R2 - py * py;
    if (q > 0) { q = Math.sqrt(q); lo = -q; hi = q; }
    q = R2 - (py - vy) * (py - vy);
    if (q > 0) { q = Math.sqrt(q); if (vx - q < lo) lo = vx - q; if (vx + q > hi) hi = vx + q; }
    if (vy !== 0) {
      // closer than R to the line: |vx * py - vy * px| < R * L
      let a = (vx * py - RL) / vy, b = (vx * py + RL) / vy;
      if (a > b) { const t = a; a = b; b = t; }
      // and beside the segment: 0 <= px * vx + py * vy <= ll
      if (vx !== 0) {
        let c = -py * vy / vx, d = (ll - py * vy) / vx;
        if (c > d) { const t = c; c = d; d = t; }
        if (c > a) a = c;
        if (d < b) b = d;
      } else if (py * vy < 0 || py * vy > ll) b = -Infinity;
      if (a <= b) { if (a < lo) lo = a; if (b > hi) hi = b; }
    } else if (py * py < R2) {
      if ((vx < 0 ? vx : 0) < lo) lo = vx < 0 ? vx : 0;
      if ((vx < 0 ? 0 : vx) > hi) hi = vx < 0 ? 0 : vx;
    }
    if (hi < lo) continue;
    // pixel centres: px = x + 0.5 - ax (a pixel of slack for rounding)
    const x0 = Math.max(0, Math.ceil(lo + ax - 1.5)), x1 = Math.min(W - 1, Math.floor(hi + ax + 0.5));
    if (x1 < x0) continue;
    const row = y * W;
    if (x0 < span.lo[y]) span.lo[y] = x0;
    if (x1 + 1 > span.hi[y]) span.hi[y] = x1 + 1;
    for (let x = x0; x <= x1; x++) {
      const cur = dist[row + x];
      if (cur <= inner2) continue; // covered anyway (or inside a glyph)
      const px = x + 0.5 - ax;
      let t = (px * vx + py * vy) * inv;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = px - t * vx, ey = py - t * vy;
      const d2 = ex * ex + ey * ey;
      if (d2 < cur) dist[row + x] = d2;
    }
  }
}

/* ----------------------------------------------------------------- layers */

/**
 * Draw one text layer onto an overlay (see newOverlay).
 * L: text layer in background pixels; sx, sy: output size / background size.
 */
export async function drawLayer(overlay, L, sx, sy, fetchFn) {
  const outW = overlay.width, outH = overlay.height;
  if (L.hidden) return;
  const text = core.transformText(L).replace(EMOJI_MODIFIERS, '');
  const hasText = !!text.trim();
  if (!hasText && !L.fillOn) return;

  // layer space -> output pixels: scale(sx, sy) . translate(centre) . rotate(rot)
  const rad = ((L.rot || 0) * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const cxp = L.x + L.w / 2, cyp = L.y + L.h / 2;
  const m = [sx * cos, sy * sin, -sx * sin, sy * cos, sx * cxp, sy * cyp];
  const tf = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

  const glyphs = new Path();
  let lw = 0;
  if (hasText) {
    const stack = await fontStack(L.font, L.weight, text, fetchFn);
    // transform: 'none', the text is already transformed (layoutText would
    // otherwise re-derive it from L.text, unstripped)
    const { size, lines } = core.layoutText({ ...L, text, transform: 'none' }, (s) => (str) => stack.measure(str, s));
    if (lines.length) {
      const lay = core.lineLayout(L, size, lines.length);
      lw = lay.lw;
      const off = stack.middleToBaseline(size);
      lines.forEach((ln, i) => {
        if (!ln) return;
        const width = stack.measure(ln, size);
        const lx = L.align === 'left' ? lay.x : L.align === 'right' ? lay.x - width : lay.x - width / 2;
        const by = lay.ys[i] + off;
        stack.eachGlyph(ln, (o, pen) => addOutline(glyphs, o, size, lx + pen * size, by, m, L.italic, lx, by));
      });
    }
  }

  let box = null;
  if (L.fillOn) {
    box = new Path();
    const hw = L.w / 2, hh = L.h / 2;
    box.move(...tf(-hw, -hh)); box.add(...tf(hw, -hh)); box.add(...tf(hw, hh)); box.add(...tf(-hw, hh)); box.close();
  }
  if (glyphs.empty && !box) return;

  // stroke radius in output pixels (strokes scale with the image)
  const r = lw > 0 && !glyphs.empty ? (lw / 2) * Math.sqrt(Math.abs(sx * sy)) : 0;
  const pad = Math.ceil(r) + 2;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of [glyphs, box]) {
    if (!p || p.empty) continue;
    minX = Math.min(minX, p.minX); minY = Math.min(minY, p.minY); maxX = Math.max(maxX, p.maxX); maxY = Math.max(maxY, p.maxY);
  }
  const x0 = Math.max(0, Math.floor(minX) - pad), y0 = Math.max(0, Math.floor(minY) - pad);
  const x1 = Math.min(outW, Math.ceil(maxX) + pad), y1 = Math.min(outH, Math.ceil(maxY) + pad);
  if (x1 <= x0 || y1 <= y0) return;
  const w = x1 - x0, h = y1 - y0, W = w + 2; // 2 spare columns for the accumulator

  const span = { lo: new Int32Array(h).fill(W), hi: new Int32Array(h) };
  let fill = null;
  if (!glyphs.empty) {
    fill = new Float32Array(W * h);
    accumulate(fill, W, h, glyphs.pts, glyphs.contours, x0, y0, span);
  }
  let boxCov = null;
  if (box) {
    boxCov = new Float32Array(W * h);
    accumulate(boxCov, W, h, box.pts, box.contours, x0, y0, span);
  }
  if (fill) coverage(fill, W, h, span);
  if (boxCov) coverage(boxCov, W, h, span);
  // the outline: pixel centres closer than rr to an edge are covered (fully
  // closer than rr - 1, then fading out)
  const rr = r + 0.5, inner2 = rr > 1 ? (rr - 1) * (rr - 1) : 0;
  let dist = null;
  if (r > 0) {
    dist = new Float32Array(W * h).fill(rr * rr);
    for (let y = 0; y < h; y++) {
      for (let i = y * W + span.lo[y], e = y * W + Math.min(W, span.hi[y] + 1); i < e; i++) if (fill[i] >= 1) dist[i] = 0;
    }
    edgeDistance(dist, W, h, glyphs.pts, glyphs.contours, x0, y0, rr, inner2, span);
  }

  const [f0, f1, f2] = rgbOf(L.color), [s0, s1, s2] = rgbOf(L.stroke), [b0, b1, b2] = rgbOf(L.fill);
  // room for every cell this layer could touch, so the pool can't move while drawing
  reserve(overlay, (Math.ceil(w / 16) + 1) * (Math.ceil(h / 16) + 1));
  composite(overlay, W, w, h, x0, y0, span, fill, dist, boxCov, rr, inner2,
    f0, f1, f2, s0, s1, s2, b0, b1, b2);
  return { x0, y0, x1, y1 };
}

// coverage buffers -> the layer's colours, over what the overlay's cells hold
function composite(ov, W, w, h, x0, y0, span, fill, dist, boxCov, rr, inner2, f0, f1, f2, s0, s1, s2, b0, b1, b2) {
  const r2 = Math.fround(rr * rr); // what dist holds where no edge is in reach
  const hasFill = !!fill, hasDist = !!dist, hasBox = !!boxCov;
  const fl = fill || EMPTY, dl = dist || EMPTY, bl = boxCov || EMPTY;
  const lo = span.lo, hi = span.hi;
  const cols = ov.cols, slot = ov.slot, pool = ov.pool;
  for (let y = 0; y < h; y++) {
    const xs = lo[y] > 0 ? lo[y] : 0, xe = hi[y] < w ? hi[y] : w;
    if (xe <= xs) continue;
    const oy = y0 + y, crow = (oy >> 4) * cols, cyo = (oy & 15) * 16;
    // one cell (up to 16 pixels of this row) at a time
    for (let x = xs; x < xe;) {
      const ox0 = x0 + x;
      const ci = crow + (ox0 >> 4);
      const run = Math.min(xe - x, 16 - (ox0 & 15));
      let base = slot[ci]; // -1 until something is drawn in the cell
      for (let i = y * W + x, end = i + run, o = cyo + (ox0 & 15); i < end; i++, o++) {
        const fa = hasFill ? fl[i] : 0;
        if (fa >= 1) {
          // inside a glyph: the fill colour, opaque
          if (base < 0) { base = slot[ci] = ov.used++ * 1024; pool.fill(0, base, base + 1024); }
          const q = base + o;
          pool[q] = f0; pool[q + 256] = f1; pool[q + 512] = f2; pool[q + 768] = 255;
          continue;
        }
        let oa = fa;
        if (hasDist) {
          const d2 = dl[i];
          if (d2 <= inner2) oa = 1;
          else if (d2 < r2) {
            const v = rr - Math.sqrt(d2);
            if (v > oa) oa = v > 1 ? 1 : v;
          }
        }
        const bc = hasBox ? bl[i] * (1 - oa) : 0;
        const A = oa + bc;
        if (A <= 0.001) continue;
        const sa = oa - fa;
        if (base < 0) { base = slot[ci] = ov.used++ * 1024; pool.fill(0, base, base + 1024); }
        const q = base + o;
        const k = 1 - A;
        // this layer over what's there (premultiplied, planar: R, G, B, alpha;
        // the clamped array rounds)
        pool[q] = fa * f0 + sa * s0 + bc * b0 + pool[q] * k;
        pool[q + 256] = fa * f1 + sa * s1 + bc * b1 + pool[q + 256] * k;
        pool[q + 512] = fa * f2 + sa * s2 + bc * b2 + pool[q + 512] * k;
        pool[q + 768] = A * 255 + pool[q + 768] * k;
      }
      x += run;
    }
  }
}
const EMPTY = new Float32Array(0);

/* ---------------------------------------------------------------- overlay */

/**
 * An empty overlay: the output image as 16x16 cells. slot[cell] is -1 where
 * nothing was drawn, else the offset of the cell's 1024 bytes in pool: four
 * 16x16 planes of premultiplied R, G, B and alpha (0..255).
 */
export function newOverlay(width, height) {
  const cols = Math.ceil(width / 16), rows = Math.ceil(height / 16);
  const pool = pools.pop() || new Uint8ClampedArray(POOL_START * 1024);
  return { width, height, cols, rows, slot: new Int32Array(cols * rows).fill(-1), pool, used: 0 };
}

// cell pools to reuse (cells are zeroed as they're taken). Only small ones
// are kept: a big text can need megabytes, and an isolate has 128 MB.
const POOL_START = 256; // cells
const POOL_KEEP = 2048; // cells, 2 MB
const pools = [];

/** Done with an overlay: its pool can serve the next one. */
export function releaseOverlay(ov) {
  if (ov.pool && pools.length < 2 && ov.pool.length <= POOL_KEEP * 1024) pools.push(ov.pool);
  ov.pool = null;
}

// make sure n more cells fit in the pool (never more than the image has)
function reserve(ov, n) {
  const all = ov.cols * ov.rows;
  const need = Math.min(ov.used + n, all) * 1024;
  if (need <= ov.pool.length) return;
  const p = new Uint8ClampedArray(Math.min(all * 1024, Math.max(need, ov.pool.length * 2)));
  p.set(ov.pool.subarray(0, ov.used * 1024));
  ov.pool = p;
}

/** Load the fonts of all layers at once (drawing them is then synchronous work). */
export function loadFonts(layers, fetchFn) {
  return Promise.all(layers.map((L) => (L.hidden || !L.text ? null : fontStack(L.font, L.weight, core.transformText(L).replace(EMOJI_MODIFIERS, ''), fetchFn))));
}

/** All layers -> one overlay. Layers are drawn in order (fonts load in parallel first). */
export async function renderOverlay(layers, bgW, bgH, outW, outH, fetchFn) {
  const sx = outW / bgW, sy = outH / bgH;
  const ov = newOverlay(outW, outH);
  await loadFonts(layers, fetchFn);
  for (const L of layers) await drawLayer(ov, L, sx, sy, fetchFn);
  return ov;
}
