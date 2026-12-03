// Meme -> PNG, JPEG or GIF. The background is decoded once (resvg, WebAssembly)
// and kept per isolate; each request only rasterises its text (as outlined
// paths in an SVG, so it's tiny) and lays it over the background pixels.

import { Resvg } from '@resvg/resvg-wasm';
import encodeJpeg from '@jsquash/jpeg/encode.js';
import core from '../../core.js';
import gif from '../../gif.js';
import { fontStack } from './fonts.js';

export const GIF_MAX_SIZE = 800;     // longest side of a GIF
export const GIF_MAX_FRAMES = 200;
const GIF_MAX_PIXELS = 40e6;         // width * height * frames

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const n = (v) => Math.round(v * 100) / 100;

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

function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// no emoji shaping here (opentype.js applies no GSUB for these), so emoji
// sequences render as their parts; skin tones would add a stray swatch and
// keycaps a stray box, so those modifiers are dropped instead
const EMOJI_MODIFIERS = /[\u20E3\u{1F3FB}-\u{1F3FF}]/gu;

// text layers -> SVG elements
async function textElements(layers, fetchFn) {
  let body = '';
  for (const L of layers) {
    if (L.hidden) continue;
    const text = core.transformText(L).replace(EMOJI_MODIFIERS, '');
    const stack = await fontStack(L.font, L.weight, text, fetchFn);
    // transform: 'none', the text is already transformed (layoutText would
    // otherwise re-derive it from L.text, unstripped)
    const { size, lines } = core.layoutText({ ...L, text, transform: 'none' }, (s) => (str) => stack.measure(str, s));
    let g = '';
    if (L.fillOn) g += `<rect x="${n(-L.w / 2)}" y="${n(-L.h / 2)}" width="${n(L.w)}" height="${n(L.h)}" fill="${esc(L.fill)}"/>`;
    if (lines.length) {
      const { x, ys, lw } = core.lineLayout(L, size, lines.length);
      const off = stack.middleToBaseline(size);
      // one path per line; italic is a skew around the line's own baseline
      const paths = lines.map((ln, i) => {
        const width = stack.measure(ln, size);
        const lx = L.align === 'left' ? x : L.align === 'right' ? x - width : x - width / 2;
        const by = ys[i] + off;
        const t = L.italic ? ` transform="translate(${n(lx)} ${n(by)}) skewX(-12) translate(${n(-lx)} ${n(-by)})"` : '';
        return { d: stack.path(ln, lx, by, size), t };
      }).filter((p) => p.d);
      // all outlines first, then all fills, so a line's outline never covers another line
      if (lw > 0) {
        for (const p of paths) g += `<path${p.t} d="${p.d}" fill="none" stroke="${esc(L.stroke)}" stroke-width="${n(lw)}" stroke-linejoin="round" stroke-miterlimit="2"/>`;
      }
      for (const p of paths) g += `<path${p.t} d="${p.d}" fill="${esc(L.color)}"/>`;
    }
    body += `<g transform="translate(${n(L.x + L.w / 2)} ${n(L.y + L.h / 2)}) rotate(${n(L.rot)})">${g}</g>`;
  }
  return body;
}

const bgElements = (bg) =>
  `<rect width="${bg.w}" height="${bg.h}" fill="#fff"/>` +
  `<image href="data:${bg.mime};base64,${base64(bg.bytes)}" x="0" y="0" width="${bg.w}" height="${bg.h}" preserveAspectRatio="none"/>`;

function fitFor(w, h, out, max) {
  if (out.width) return { mode: 'width', value: Math.min(out.width, max) };
  if (out.height) return { mode: 'height', value: Math.min(out.height, max) };
  if (Math.max(w, h) > max) return w >= h ? { mode: 'width', value: max } : { mode: 'height', value: max };
  return { mode: 'original' };
}

// SVG -> { pixels (premultiplied RGBA), width, height }
function rasterize(w, h, body, fitTo) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;
  const r = new Resvg(svg, { fitTo, font: { loadSystemFonts: false } });
  const img = r.render();
  const res = { pixels: img.pixels, width: img.width, height: img.height };
  img.free();
  r.free();
  return res;
}

// Decoded backgrounds at output size, most recently used last. A 1200x1200
// template is 5.8 MB of pixels, so this holds a handful. A new isolate first
// looks in the shared cache (Cloudflare's cache, per data center), so a
// template is decoded about once per data center rather than once per isolate.
const BG_BUDGET = 40e6;
const bgCache = new Map();
const bgLoading = new Map(); // key -> Promise, so requests arriving together decode once
let bgBytes = 0;

async function loadBg(bg, fitTo, shared, key) {
  const hit = shared && await shared.match(key);
  if (hit) return { pixels: new Uint8Array(await hit.arrayBuffer()), width: +hit.headers.get('x-width'), height: +hit.headers.get('x-height') };
  const img = rasterize(bg.w, bg.h, bgElements(bg), fitTo);
  if (shared) shared.put(key, new Response(img.pixels.slice(), { headers: { 'x-width': img.width, 'x-height': img.height } }));
  return img;
}

async function bgPixels(bg, fitTo, shared) {
  const key = bg.url + ' ' + JSON.stringify(fitTo);
  let img = bgCache.get(key);
  if (img) {
    bgCache.delete(key);
    bgCache.set(key, img);
    return img;
  }
  if (bgLoading.has(key)) return bgLoading.get(key); // another request is decoding it and will cache it
  const p = loadBg(bg, fitTo, shared, key);
  bgLoading.set(key, p);
  try {
    img = await p;
  } finally {
    bgLoading.delete(key);
  }
  bgBytes += img.pixels.length;
  while (bgBytes > BG_BUDGET && bgCache.size) {
    const [k, old] = bgCache.entries().next().value;
    bgCache.delete(k);
    bgBytes -= old.pixels.length;
  }
  bgCache.set(key, img);
  return img;
}

// premultiplied text pixels over an opaque background, into out
function over(out, base, top) {
  for (let i = 0; i < out.length; i += 4) {
    const ta = top[i + 3];
    if (ta === 0) {
      out[i] = base[i]; out[i + 1] = base[i + 1]; out[i + 2] = base[i + 2];
    } else if (ta === 255) {
      out[i] = top[i]; out[i + 1] = top[i + 1]; out[i + 2] = top[i + 2];
    } else {
      const k = 1 - ta / 255;
      out[i] = top[i] + base[i] * k; out[i + 1] = top[i + 1] + base[i + 1] * k; out[i + 2] = top[i + 2] + base[i + 2] * k;
    }
    out[i + 3] = 255;
  }
  return out;
}

// background + text as RGBA pixels at output size
async function composite(bg, layers, fitTo, fetchFn, shared) {
  const base = await bgPixels(bg, fitTo, shared);
  const text = rasterize(bg.w, bg.h, await textElements(layers, fetchFn), fitTo);
  return { pixels: over(new Uint8ClampedArray(base.pixels.length), base.pixels, text.pixels), width: base.width, height: base.height };
}

// PNG (RGB, no filtering) using the runtime's native zlib
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let c = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8);
  v.setUint32(8 + data.length, (c ^ 0xffffffff) >>> 0);
  return out;
}
async function encodePng({ pixels, width, height }) {
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0, o = 0, i = 0; y < height; y++) {
    raw[o++] = 0;
    for (let x = 0; x < width; x++, i += 4) { raw[o++] = pixels[i]; raw[o++] = pixels[i + 1]; raw[o++] = pixels[i + 2]; }
  }
  const z = new CompressionStream('deflate');
  const w = z.writable.getWriter();
  w.write(raw);
  w.close();
  const idat = new Uint8Array(await new Response(z.readable).arrayBuffer());
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width); v.setUint32(4, height);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// baseline (not progressive) MozJPEG: about twice as fast, barely bigger
const JPEG = { quality: 85, progressive: false };

/**
 * bg: { url, bytes: Uint8Array, mime, w, h }
 * layers: text layers (core.TEXT_DEFAULTS shape) in image pixel coordinates
 * out: { width?, height?, max? } output size
 * ext: 'png' or 'jpg'
 * shared: optional { match(key), put(key, Response) } cache for decoded backgrounds
 */
export async function renderMeme(bg, layers, out = {}, fetchFn = fetch, ext = 'png', shared = null) {
  const img = await composite(bg, layers, fitFor(bg.w, bg.h, out, out.max || 2000), fetchFn, shared);
  if (ext === 'jpg') return new Uint8Array(await encodeJpeg({ data: img.pixels, width: img.width, height: img.height }, JPEG));
  return encodePng(img);
}

/**
 * Animated GIF. An animated background plays with the text on top. A still
 * background gets memegen's "reveal": the text boxes appear one at a time.
 */
export async function renderGif(bg, layers, out = {}, fetchFn = fetch, shared = null) {
  const fitTo = fitFor(bg.w, bg.h, out, GIF_MAX_SIZE);
  const frameCount = bg.mime === 'image/gif' ? countFrames(bg.bytes) : 1;

  if (frameCount > 1) {
    const text = rasterize(bg.w, bg.h, await textElements(layers, fetchFn), fitTo);
    const W = text.width, H = text.height, top = text.pixels;
    const enc = new gif.Encoder(W, H);
    const frame = new Uint8ClampedArray(W * H * 4);
    let pixels = 0, frames = 0;
    gif.decode(bg.bytes, (rgba, delay) => {
      const src = gif.resize(rgba, bg.w, bg.h, W, H);
      for (let i = 0; i < frame.length; i += 4) {
        // frame over white, then the text (premultiplied) over that
        const a = src[i + 3], ta = top[i + 3];
        if (a === 255 && ta === 0) {
          frame[i] = src[i]; frame[i + 1] = src[i + 1]; frame[i + 2] = src[i + 2];
        } else {
          const af = a / 255, k = 1 - ta / 255;
          for (let c = 0; c < 3; c++) frame[i + c] = top[i + c] + (src[i + c] * af + 255 * (1 - af)) * k;
        }
        frame[i + 3] = 255;
      }
      enc.addFrame(frame, delay);
      pixels += W * H;
      frames++;
      return frames < GIF_MAX_FRAMES && pixels < GIF_MAX_PIXELS;
    });
    return enc.finish();
  }

  // still background: text boxes appear in order, like memegen
  const shown = layers.filter((L) => !L.hidden && (L.fillOn || core.transformText(L).trim()));
  const base = await bgPixels(bg, fitTo, shared);
  const enc = new gif.Encoder(base.width, base.height);
  const frame = new Uint8ClampedArray(base.pixels.length);
  for (let k = 0; k <= shown.length; k++) {
    // (no text at all: a one-frame GIF)
    const text = rasterize(bg.w, bg.h, await textElements(shown.slice(0, k), fetchFn), fitTo);
    enc.addFrame(over(frame, base.pixels, text.pixels), k === 0 ? 800 : k === shown.length ? 3000 : 1500);
  }
  return enc.finish();
}

function countFrames(bytes) {
  let n = 0;
  gif.decode(bytes, () => ++n < 2);
  return n;
}
