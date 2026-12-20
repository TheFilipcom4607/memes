// Meme -> JPEG or GIF, without decoding or encoding a whole image per request.
//
// Each background is prepared once per output size into a "base" and kept
// (per isolate, and in Cloudflare's cache per data center for new isolates):
//   JPEG: the image's DCT coefficients, entropy coded with per-block offsets
//         (thefjpeg.js). A request draws its text into the 16x16 cells it covers
//         and re-encodes only the 8x8 blocks under them; every other block is
//         copied as bits.
//   GIF:  a palette and pre-encoded LZW bands of every frame (gifout.js). A
//         request re-encodes only the bands its text covers.
// Text is rasterised straight from glyph outlines into those cells (text.js).

import core from '../../core.js';
import gif from '../../gif.js';
import * as jpeg from './thefjpeg.js';
import { decodePng } from './png.js';
import { renderOverlay, newOverlay, drawLayer, loadFonts, releaseOverlay } from './text.js';
import { makeGifBase, renderAnimated, renderReveal, serializeGifBase, deserializeGifBase, gifBaseBytes } from './gifout.js';

export const JPEG_MAX_SIZE = 2000;  // longest side of a JPEG
export const GIF_MAX_SIZE = 800;    // longest side of a GIF
export const GIF_MAX_FRAMES = 200;
const GIF_MAX_PIXELS = 25e6;        // width * height * frames (a base holds a byte per pixel)
const JPEG_QUALITY = 88;            // for backgrounds that aren't a JPEG of the right size

// width/height from the first bytes of a PNG / JPEG / GIF / WebP
export function imageInfo(b) {
  if (b[0] === 0x89 && b[1] === 0x50) {
    return { mime: 'image/png', w: (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0, h: (b[20] << 24 | b[21] << 16 | b[22] << 8 | b[23]) >>> 0 };
  }
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    return { mime: 'image/gif', w: b[6] | b[7] << 8, h: b[8] | b[9] << 8 };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      const len = b[i + 2] << 8 | b[i + 3];
      // SOF0..SOF15 except DHT(c4), JPG(c8), DAC(cc)
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { mime: 'image/jpeg', h: b[i + 5] << 8 | b[i + 6], w: b[i + 7] << 8 | b[i + 8] };
      }
      i += 2 + len;
    }
  }
  if (b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    return { mime: 'image/webp', unsupported: true };
  }
  return null;
}

/**
 * Output size for a w x h background: out.width or out.height (the other side
 * follows the aspect ratio), else the original size; the longest side at most max.
 */
export function outputSize(w, h, out, max) {
  let W = w, H = h;
  if (out.width) { W = out.width; H = (h * W) / w; } else if (out.height) { H = out.height; W = (w * H) / h; }
  const k = Math.min(1, max / Math.max(W, H));
  return { w: Math.max(1, Math.round(W * k)), h: Math.max(1, Math.round(H * k)) };
}

/* ---------------------------------------------------------------- bases */

// bases by key, least recently used first
class Lru {
  constructor(budget) { this.budget = budget; this.map = new Map(); this.bytes = 0; }
  get(key) {
    const e = this.map.get(key);
    if (!e) return null;
    this.map.delete(key);
    this.map.set(key, e);
    return e.v;
  }
  set(key, v, n) {
    if (this.map.has(key)) return;
    this.map.set(key, { v, n });
    this.bytes += n;
    for (const [k, e] of this.map) {
      if (this.bytes <= this.budget || k === key) break;
      this.map.delete(k);
      this.bytes -= e.n;
    }
  }
}
// An isolate has 128 MB for everything: these, the downloaded images
// (api.js, 16 MB) and the request being drawn.
const jpegBases = new Lru(16e6);
const gifBases = new Lru(40e6);
const building = new Map(); // key -> Promise, so requests arriving together build once

const jpegBytes = (b) => b.bits.length + b.mcuOff.byteLength + b.dcPred.byteLength + 4096;

/**
 * A base from the isolate, else from the shared cache, else built (and put
 * in both). shared: { match(key), put(key, Response) } or null.
 */
async function getBase(lru, key, shared, build, kind) {
  const hit = lru.get(key);
  if (hit) return hit;
  if (building.has(key)) return building.get(key);
  const p = (async () => {
    const res = shared && await shared.match(key).catch(() => null);
    if (res) {
      try { return kind.load(new Uint8Array(await res.arrayBuffer())); } catch { /* old or broken entry: build it */ }
    }
    const base = await build();
    if (shared) shared.put(key, new Response(kind.save(base)));
    return base;
  })();
  building.set(key, p);
  try {
    const base = await p;
    lru.set(key, base, kind.bytes(base));
    return base;
  } finally {
    building.delete(key);
  }
}
const JPEG_KIND = { load: jpeg.deserializeBase, save: jpeg.serializeBase, bytes: jpegBytes };
const GIF_KIND = { load: deserializeGifBase, save: serializeGifBase, bytes: (b) => gifBaseBytes(b) * 1.3 + 32768 };

// alpha over white, in place
function flatten(rgba) {
  for (let i = 3; i < rgba.length; i += 4) {
    const a = rgba[i];
    if (a === 255) continue;
    const k = 255 - a;
    rgba[i - 3] = (rgba[i - 3] * a + 255 * k) / 255;
    rgba[i - 2] = (rgba[i - 2] * a + 255 * k) / 255;
    rgba[i - 1] = (rgba[i - 1] * a + 255 * k) / 255;
    rgba[i] = 255;
  }
  return rgba;
}

// the background's (first frame's) pixels at full size, over white
async function sourcePixels(bg, bytes) {
  if (bg.mime === 'image/jpeg') return jpeg.frameToRGBA(jpeg.decodeCoefficients(bytes));
  if (bg.mime === 'image/png') return flatten((await decodePng(bytes)).rgba);
  if (bg.mime === 'image/gif') {
    let first = null;
    gif.decode(bytes, (rgba) => { first = rgba.slice(); return false; });
    if (!first) throw new Error('GIF without frames');
    return flatten(first);
  }
  throw new Error(`can't decode ${bg.mime}`);
}

function jpegBase(bg, W, H, shared) {
  return getBase(jpegBases, `jpg ${W}x${H} ${bg.url}`, shared, async () => {
    const bytes = await bg.load();
    if (bg.mime === 'image/jpeg' && W === bg.w && H === bg.h) {
      // the JPEG's own coefficients: no loss, nothing to decode
      const frame = jpeg.decodeCoefficients(bytes);
      if (jpeg.canUseCoefficients(frame)) return jpeg.makeBase(frame);
      return jpeg.makeBase(jpeg.fromPixels(jpeg.frameToRGBA(frame), W, H, JPEG_QUALITY));
    }
    const px = gif.resize(await sourcePixels(bg, bytes), bg.w, bg.h, W, H);
    return jpeg.makeBase(jpeg.fromPixels(px, W, H, JPEG_QUALITY));
  }, JPEG_KIND);
}

/** Whether a GIF has more than one frame, without decoding them. */
export function isAnimated(b) {
  if (!gif.isGif(b)) return false;
  let p = 13 + (b[10] & 0x80 ? 3 * (2 << (b[10] & 7)) : 0), n = 0;
  const skip = () => { while (p < b.length) { const k = b[p++]; if (!k) break; p += k; } };
  while (p < b.length) {
    const c = b[p++];
    if (c === 0x21) { p++; skip(); } else if (c === 0x2c) {
      if (++n > 1) return true;
      const f = b[p + 8];
      p += 9 + (f & 0x80 ? 3 * (2 << (f & 7)) : 0) + 1;
      skip();
    } else break;
  }
  return false;
}

function gifBase(bg, W, H, animated, shared) {
  return getBase(gifBases, `gif ${W}x${H} ${animated ? 'anim' : 'still'} ${bg.url}`, shared, async () => {
    const bytes = await bg.load();
    if (!animated) {
      const px = gif.resize(await sourcePixels(bg, bytes), bg.w, bg.h, W, H);
      return makeGifBase(W, H, (fn) => fn(px, 0));
    }
    return makeGifBase(W, H, (fn) => {
      let frames = 0, pixels = 0;
      gif.decode(bytes, (rgba, delay) => {
        const px = gif.resize(rgba, bg.w, bg.h, W, H);
        fn(flatten(px === rgba ? rgba.slice() : px), delay);
        pixels += W * H;
        return ++frames < GIF_MAX_FRAMES && pixels < GIF_MAX_PIXELS;
      });
    });
  }, GIF_KIND);
}

/* --------------------------------------------------------------- render */

/**
 * JPEG.
 * bg: { url, mime, w, h, animated (GIFs), load(): Promise<Uint8Array> (the
 *       image's bytes, only needed when a base has to be built) }
 * layers: text layers (core.TEXT_DEFAULTS shape) in background pixel coordinates
 * out: { width?, height? } output size
 * shared: optional { match(key), put(key, Response) } cache for bases
 */
export async function renderMeme(bg, layers, out = {}, fetchFn = fetch, shared = null) {
  const { w, h } = outputSize(bg.w, bg.h, out, JPEG_MAX_SIZE);
  const [base, overlay] = await Promise.all([
    jpegBase(bg, w, h, shared),
    renderOverlay(layers, bg.w, bg.h, w, h, fetchFn),
  ]);
  try {
    return jpeg.patch(base, overlay);
  } finally {
    releaseOverlay(overlay);
  }
}

/**
 * Animated GIF. An animated background plays with the text on top. A still
 * background gets memegen's "reveal": the text boxes appear one at a time.
 */
export async function renderGif(bg, layers, out = {}, fetchFn = fetch, shared = null) {
  const { w, h } = outputSize(bg.w, bg.h, out, GIF_MAX_SIZE);
  const animated = bg.mime === 'image/gif' && !!bg.animated;
  const [base] = await Promise.all([gifBase(bg, w, h, animated, shared), loadFonts(layers, fetchFn)]);
  if (base.frames.length > 1) {
    const overlay = await renderOverlay(layers, bg.w, bg.h, w, h, fetchFn);
    try {
      return renderAnimated(base, overlay, layers);
    } finally {
      releaseOverlay(overlay);
    }
  }
  // still background: text boxes appear in order, like memegen
  const shown = layers.filter((L) => !L.hidden && (L.fillOn || core.transformText(L).trim()));
  const overlay = newOverlay(w, h);
  try {
    return await renderReveal(base, overlay, shown, (k) => drawLayer(overlay, shown[k], w / bg.w, h / bg.h, fetchFn));
  } finally {
    releaseOverlay(overlay);
  }
}
