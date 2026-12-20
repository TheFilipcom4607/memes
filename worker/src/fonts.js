// Fonts for the API: loading, measuring and glyph outlines.
// Fonts come from Fontsource on jsDelivr, split by unicode subset, and are
// loaded on demand. Characters missing from a font fall back to Noto Sans,
// then to monochrome Noto Emoji for emoji.
// The default fonts ship with the worker (see addFont) so they need no download.
//
// opentype.js parses the files; everything a render needs again (glyphs of a
// word, advances, kerning pairs, outlines, widths of whole strings) is cached
// per font for the isolate's life, in em units so any size can reuse it.

import opentype from 'opentype.js';

const CDN = (id, w, sub) => `https://cdn.jsdelivr.net/fontsource/fonts/${id}@latest/${sub}-${w}-normal.ttf`;

// our font ids (see core.js FONTS) -> Fontsource family
const FAMILIES = {
  impact:    { id: 'anton',         weights: [400] },
  anton:     { id: 'anton',         weights: [400] },
  titillium: { id: 'titillium-web', weights: [200, 300, 400, 600, 700, 900] },
  oswald:    { id: 'oswald',        weights: [200, 300, 400, 500, 600, 700] },
  arial:     { id: 'arimo',         weights: [400, 500, 600, 700] },
  roboto:    { id: 'roboto',        weights: [100, 300, 400, 500, 700, 900] },
  comic:     { id: 'comic-neue',    weights: [300, 400, 700], subsets: ['latin'] },
  kalam:     { id: 'kalam',         weights: [300, 400, 700] },
  times:     { id: 'tinos',         weights: [400, 700] },
  mono:      { id: 'cousine',       weights: [400, 700] },
};
const PRIMARY_SUBSETS = ['latin', 'latin-ext'];
const FALLBACK = { id: 'noto-sans', weights: [400, 700], subsets: ['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext', 'greek', 'vietnamese'] };
// monochrome emoji outlines that take the text color and stroke; a variable
// font, and opentype.js reads its 400 default instance
const EMOJI_FONT = 'https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/notoemoji/NotoEmoji%5Bwght%5D.ttf';

const parsed = new Map(); // url -> Promise<Face|null>
const bundled = new Map(); // url -> ArrayBuffer

/** A font file that ships with the worker, e.g. addFont('anton', 400, 'latin', buffer) */
export function addFont(id, w, sub, buf) {
  bundled.set(CDN(id, w, sub), buf);
}

function nearest(weights, w) {
  return weights.reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a));
}

function load(url, fetchFn) {
  if (!parsed.has(url)) {
    parsed.set(url, (async () => {
      try {
        let buf = bundled.get(url);
        if (!buf) {
          const res = await fetchFn(url, { cf: { cacheEverything: true, cacheTtl: 2592000 } });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          buf = await res.arrayBuffer();
        }
        return new Face(opentype.parse(buf));
      } catch (e) {
        parsed.delete(url); // retry next time
        console.error('font load failed', url, e.message);
        return null;
      }
    })());
  }
  return parsed.get(url);
}

/** Parse the bundled fonts now (call at startup so requests don't pay for it). */
export function preloadBundled() {
  for (const url of bundled.keys()) load(url, null);
}

const isSpace = (ch) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ' ' || ch === '　' || /\s/.test(ch);

// one parsed font with its caches (all lengths in em)
class Face {
  constructor(font) {
    this.font = font;
    this.em = 1 / font.unitsPerEm;
    this.ascender = font.ascender * this.em;
    this.descender = font.descender * this.em;
    this.cmap = new Map(); // char -> glyph index
    this.adv = new Float64Array(font.numGlyphs).fill(NaN);
    this.words = new Map(); // word -> glyph indexes (ligatures applied)
    this.kern = new Map();
    this.outlines = new Map(); // glyph index -> Float64Array commands (em, y up)
    const pos = font.position;
    this.kernTables = pos && pos.getKerningTables ? pos.getKerningTables(pos.getDefaultScriptName()) : null;
    this.space = this.glyphIndex(' ');
  }

  glyphIndex(ch) {
    let g = this.cmap.get(ch);
    if (g === undefined) { g = this.font.charToGlyphIndex(ch) || 0; this.cmap.set(ch, g); }
    return g;
  }

  has(ch) { return this.glyphIndex(ch) > 0; }

  advance(g) {
    let a = this.adv[g];
    if (a !== a) { a = (this.font.glyphs.get(g).advanceWidth || 0) * this.em; this.adv[g] = a; }
    return a;
  }

  kerning(a, b) {
    const key = a * 65536 + b;
    let k = this.kern.get(key);
    if (k === undefined) {
      const f = this.font;
      k = (this.kernTables ? f.position.getKerningValue(this.kernTables, a, b) : f.getKerningValue(a, b)) * this.em;
      this.kern.set(key, k);
    }
    return k;
  }

  // glyphs of a string, words mapped (with ligatures) once each
  glyphs(str) {
    const out = [];
    let word = '';
    const flush = () => {
      if (!word) return;
      let g = this.words.get(word);
      if (!g) {
        g = this.font.stringToGlyphs(word).map((x) => x.index);
        if (this.words.size > 20000) this.words.clear();
        this.words.set(word, g);
      }
      for (const x of g) out.push(x);
      word = '';
    };
    for (const ch of str) {
      if (ch === ' ') { flush(); out.push(this.space); } else word += ch;
    }
    flush();
    return out;
  }

  // glyph outline as commands in em: [0 x y] move, [1 x y] line, [2 cx cy x y] quad, [3 c1x c1y c2x c2y x y] cubic, [4] close
  outline(g) {
    let o = this.outlines.get(g);
    if (!o) {
      const cmds = this.font.glyphs.get(g).path.commands, em = this.em;
      const a = [];
      for (const c of cmds) {
        if (c.type === 'M') a.push(0, c.x * em, c.y * em);
        else if (c.type === 'L') a.push(1, c.x * em, c.y * em);
        else if (c.type === 'Q') a.push(2, c.x1 * em, c.y1 * em, c.x * em, c.y * em);
        else if (c.type === 'C') a.push(3, c.x1 * em, c.y1 * em, c.x2 * em, c.y2 * em, c.x * em, c.y * em);
        else if (c.type === 'Z') a.push(4);
      }
      o = Float64Array.from(a);
      this.outlines.set(g, o);
    }
    return o;
  }
}

const stacks = new Map(); // font urls -> Stack, so caches outlive a request

/**
 * A loaded font stack for one (font id, weight), able to cover `text`.
 * Loads the primary font's subsets; characters it doesn't have fall back to
 * Noto Sans (accents, Cyrillic, Greek, …) and then to Noto Emoji (emoji),
 * each only loaded when some character needs it.
 */
export async function fontStack(fontId, weight, text, fetchFn = fetch) {
  const fam = FAMILIES[fontId] || FAMILIES.impact;
  const w = nearest(fam.weights, weight || 400);
  const urls = (fam.subsets || PRIMARY_SUBSETS).map((s) => CDN(fam.id, w, s));
  const faces = (await Promise.all(urls.map((u) => load(u, fetchFn))));
  let used = urls.filter((_, i) => faces[i]);
  let fonts = faces.filter(Boolean);
  if (!fonts.length) throw new Error(`could not load font ${fontId}`);
  const covered = (ch, fs) => isSpace(ch) || fs.some((f) => f.has(ch));
  const missing = (fs) => { for (const ch of text) if (!covered(ch, fs)) return true; return false; };
  if (missing(fonts)) {
    const fw = nearest(FALLBACK.weights, w);
    const fbUrls = FALLBACK.subsets.map((s) => CDN(FALLBACK.id, fw, s));
    const fb = await Promise.all(fbUrls.map((u) => load(u, fetchFn)));
    used = used.concat(fbUrls.filter((_, i) => fb[i]));
    fonts = fonts.concat(fb.filter(Boolean));
  }
  if (missing(fonts)) {
    const em = await load(EMOJI_FONT, fetchFn);
    if (em) { fonts = [...fonts, em]; used = [...used, EMOJI_FONT]; }
  }
  const key = used.join(' ');
  let s = stacks.get(key);
  if (!s) { s = new Stack(fonts); stacks.set(key, s); }
  return s;
}

class Stack {
  constructor(fonts) {
    this.fonts = fonts;
    this.main = fonts[0];
    this.pick = new Map();
    this.widths = new Map(); // string -> width in em
  }

  fontFor(ch) {
    let f = this.pick.get(ch);
    if (!f) {
      f = isSpace(ch) ? null : this.fonts.find((x) => x.has(ch));
      f = f || this.main;
      this.pick.set(ch, f);
    }
    return f;
  }

  // split a string into runs that use the same font
  runs(str) {
    const out = [];
    for (const ch of str) {
      const last = out[out.length - 1];
      const f = isSpace(ch) && last ? last.font : this.fontFor(ch);
      if (last && last.font === f) last.s += ch;
      else out.push({ font: f, s: ch });
    }
    return out;
  }

  // width in em
  units(str) {
    let w = this.widths.get(str);
    if (w !== undefined) return w;
    w = 0;
    for (const r of this.runs(str)) {
      const f = r.font, g = f.glyphs(r.s);
      for (let i = 0; i < g.length; i++) {
        w += f.advance(g[i]);
        if (i < g.length - 1) w += f.kerning(g[i], g[i + 1]);
      }
    }
    if (this.widths.size > 20000) this.widths.clear();
    this.widths.set(str, w);
    return w;
  }

  measure(str, size) {
    return this.units(str) * size;
  }

  /**
   * Glyphs of one line for drawing: calls fn(outline, x) for each glyph,
   * x = pen position in em from the line start.
   */
  eachGlyph(str, fn) {
    let x = 0;
    for (const r of this.runs(str)) {
      const f = r.font, g = f.glyphs(r.s);
      for (let i = 0; i < g.length; i++) {
        fn(f.outline(g[i]), x);
        x += f.advance(g[i]);
        if (i < g.length - 1) x += f.kerning(g[i], g[i + 1]);
      }
    }
    return x;
  }

  // offset from canvas textBaseline 'middle' to the alphabetic baseline.
  // Browsers normalise ascent+descent to 1em and take the middle of that.
  middleToBaseline(size) {
    const a = this.main.ascender, d = -this.main.descender;
    return ((a - d) / (a + d) / 2) * size;
  }
}

export const fontIds = Object.keys(FAMILIES);
