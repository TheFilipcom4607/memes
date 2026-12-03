// Font loading, measuring and glyph outlines for the API, via opentype.js.
// Fonts come from Fontsource on jsDelivr, split by unicode subset, and are
// loaded on demand. Characters missing from a font fall back to Noto Sans,
// then to monochrome Noto Emoji for emoji.
// The default fonts ship with the worker (see addFont) so they need no download.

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

const parsed = new Map(); // url -> Promise<Font|null>
const bundled = new Map(); // url -> ArrayBuffer

/** A font file that ships with the worker, e.g. addFont('anton', 400, 'latin', buffer) */
export function addFont(id, w, sub, buf) {
  bundled.set(CDN(id, w, sub), buf);
}

// opentype.js's font.hasChar() is true for every character, check the cmap instead
const has = (font, ch) => font.charToGlyphIndex(ch) > 0;

function nearest(weights, w) {
  return weights.reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a));
}

function load(url, fetchFn) {
  if (!parsed.has(url)) {
    parsed.set(url, (async () => {
      try {
        if (bundled.has(url)) return opentype.parse(bundled.get(url));
        const res = await fetchFn(url, { cf: { cacheEverything: true, cacheTtl: 2592000 } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return opentype.parse(await res.arrayBuffer());
      } catch (e) {
        parsed.delete(url); // retry next time
        console.error('font load failed', url, e.message);
        return null;
      }
    })());
  }
  return parsed.get(url);
}

/**
 * A loaded font stack for one (font id, weight), able to cover `text`.
 * Loads the primary font's subsets; characters it doesn't have fall back to
 * Noto Sans (accents, Cyrillic, Greek, …) and then to Noto Emoji (emoji),
 * each only loaded when some character needs it.
 */
export async function fontStack(fontId, weight, text, fetchFn = fetch) {
  const fam = FAMILIES[fontId] || FAMILIES.impact;
  const w = nearest(fam.weights, weight || 400);
  const primary = (await Promise.all((fam.subsets || PRIMARY_SUBSETS).map((s) => load(CDN(fam.id, w, s), fetchFn)))).filter(Boolean);
  if (!primary.length) throw new Error(`could not load font ${fontId}`);
  const covered = (ch, fonts) => /\s/.test(ch) || fonts.some((f) => has(f, ch));
  let fonts = primary;
  if ([...text].some((ch) => !covered(ch, fonts))) {
    const fw = nearest(FALLBACK.weights, w);
    const fb = (await Promise.all(FALLBACK.subsets.map((s) => load(CDN(FALLBACK.id, fw, s), fetchFn)))).filter(Boolean);
    fonts = [...primary, ...fb];
  }
  if ([...text].some((ch) => !covered(ch, fonts))) {
    const em = await load(EMOJI_FONT, fetchFn);
    if (em) fonts = [...fonts, em];
  }
  return new Stack(fonts);
}

class Stack {
  constructor(fonts) {
    this.fonts = fonts;
    this.main = fonts[0];
    this.pick = new Map();
  }

  fontFor(ch) {
    let f = this.pick.get(ch);
    if (!f) {
      f = /\s/.test(ch) ? null : this.fonts.find((x) => has(x, ch));
      f = f || this.main;
      this.pick.set(ch, f);
    }
    return f;
  }

  // split a string into runs that use the same font
  runs(str) {
    const out = [];
    for (const ch of str) {
      const f = /\s/.test(ch) && out.length ? out[out.length - 1].font : this.fontFor(ch);
      const last = out[out.length - 1];
      if (last && last.font === f) last.s += ch;
      else out.push({ font: f, s: ch });
    }
    return out;
  }

  measure(str, size) {
    let w = 0;
    for (const r of this.runs(str)) w += r.font.getAdvanceWidth(r.s, size, { kerning: true });
    return w;
  }

  // SVG path data for one line, starting at x on baseline y
  path(str, x, y, size) {
    let d = '';
    for (const r of this.runs(str)) {
      d += r.font.getPath(r.s, x, y, size, { kerning: true }).toPathData(2);
      x += r.font.getAdvanceWidth(r.s, size, { kerning: true });
    }
    return d;
  }

  // offset from canvas textBaseline 'middle' to the alphabetic baseline.
  // Browsers normalise ascent+descent to 1em and take the middle of that.
  middleToBaseline(size) {
    const a = this.main.ascender, d = -this.main.descender;
    return ((a - d) / (a + d) / 2) * size;
  }
}

export const fontIds = Object.keys(FAMILIES);
