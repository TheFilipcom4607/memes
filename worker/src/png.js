// PNG decoding (for PNG templates and backgrounds): every bit depth and colour
// type, palettes with transparency, Adam7 interlacing. Inflate is the
// runtime's own (DecompressionStream), the rest is here.

export const isPng = (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

async function inflate(data) {
  const ds = new DecompressionStream('deflate');
  const w = ds.writable.getWriter();
  w.write(data).catch(() => {});
  w.close().catch(() => {});
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}

/** PNG bytes -> { width, height, rgba: Uint8ClampedArray } */
export async function decodePng(b) {
  if (!isPng(b)) throw new Error('not a PNG');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 8;
  let width = 0, height = 0, depth = 8, type = 0, interlace = 0;
  let palette = null, trns = null;
  const idat = [];
  let idatLen = 0;
  while (p + 8 <= b.length) {
    const len = dv.getUint32(p), t = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    const d = b.subarray(p + 8, p + 8 + len);
    if (t === 'IHDR') {
      width = dv.getUint32(p + 8); height = dv.getUint32(p + 12);
      depth = d[8]; type = d[9]; interlace = d[12];
    } else if (t === 'PLTE') palette = d;
    else if (t === 'tRNS') trns = d;
    else if (t === 'IDAT') { idat.push(d); idatLen += d.length; }
    else if (t === 'IEND') break;
    p += 12 + len;
  }
  if (!width || !height) throw new Error('PNG without a header');
  const z = new Uint8Array(idatLen);
  let o = 0;
  for (const d of idat) { z.set(d, o); o += d.length; }
  const raw = await inflate(z);

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!channels) throw new Error('bad PNG colour type');
  const bpp = Math.max(1, (channels * depth) >> 3); // bytes per pixel for filtering
  const rgba = new Uint8ClampedArray(width * height * 4);

  // transparency key for grey / RGB
  const key = trns && (type === 0 ? [(trns[0] << 8) | trns[1]] : type === 2 ? [(trns[0] << 8) | trns[1], (trns[2] << 8) | trns[3], (trns[4] << 8) | trns[5]] : null);
  const maxv = (1 << depth) - 1;

  let pos = 0;
  // decode one (sub)image of w x h whose pixel (x, y) goes to (x0 + x*dx, y0 + y*dy)
  const pass = (w, h, x0, y0, dx, dy) => {
    if (!w || !h) return;
    const stride = Math.ceil((w * channels * depth) / 8);
    let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
    for (let y = 0; y < h; y++) {
      const f = raw[pos++];
      cur.set(raw.subarray(pos, pos + stride));
      pos += stride;
      unfilter(f, cur, prev, bpp);
      for (let x = 0; x < w; x++) {
        const q = ((y0 + y * dy) * width + x0 + x * dx) * 4;
        let r, g, bl, a = 255;
        const sample = (i) => {
          if (depth === 8) return cur[x * channels + i];
          if (depth === 16) return (cur[(x * channels + i) * 2] << 8) | cur[(x * channels + i) * 2 + 1];
          const bit = (x * channels + i) * depth;
          return (cur[bit >> 3] >> (8 - depth - (bit & 7))) & maxv;
        };
        if (type === 3) {
          const i = sample(0);
          r = palette ? palette[i * 3] : 0; g = palette ? palette[i * 3 + 1] : 0; bl = palette ? palette[i * 3 + 2] : 0;
          if (trns && i < trns.length) a = trns[i];
        } else {
          const s0 = sample(0);
          const scale = (v) => (depth === 16 ? v >> 8 : depth === 8 ? v : (v * 255) / maxv);
          if (type === 0 || type === 4) {
            r = g = bl = scale(s0);
            if (type === 4) a = scale(sample(1));
            else if (key && s0 === key[0]) a = 0;
          } else {
            const s1 = sample(1), s2 = sample(2);
            r = scale(s0); g = scale(s1); bl = scale(s2);
            if (type === 6) a = scale(sample(3));
            else if (key && s0 === key[0] && s1 === key[1] && s2 === key[2]) a = 0;
          }
        }
        rgba[q] = r; rgba[q + 1] = g; rgba[q + 2] = bl; rgba[q + 3] = a;
      }
      const t = prev; prev = cur; cur = t;
    }
  };

  if (interlace) {
    const P = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
    for (const [x0, y0, dx, dy] of P) pass(Math.ceil((width - x0) / dx), Math.ceil((height - y0) / dy), x0, y0, dx, dy);
  } else {
    pass(width, height, 0, 0, 1, 1);
  }
  return { width, height, rgba };
}

function unfilter(f, cur, prev, bpp) {
  const n = cur.length;
  if (f === 1) for (let i = bpp; i < n; i++) cur[i] += cur[i - bpp];
  else if (f === 2) for (let i = 0; i < n; i++) cur[i] += prev[i];
  else if (f === 3) for (let i = 0; i < n; i++) cur[i] += ((i >= bpp ? cur[i - bpp] : 0) + prev[i]) >> 1;
  else if (f === 4) {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      cur[i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
  }
}
