/*
 * Shared meme logic: used by the browser app (app.js) and the Cloudflare
 * Worker API (worker/), so a meme looks the same in the editor and from a URL.
 *
 * Nothing in here touches the DOM or a canvas. Text measuring is passed in.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MemeCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FONTS = {
    impact:    { label: 'Impact',        family: 'Impact, Anton, sans-serif',                       w: 400 },
    anton:     { label: 'Anton',         family: 'Anton, Impact, sans-serif',                       w: 400 },
    titillium: { label: 'Titillium Web', family: '"Titillium Web", sans-serif',                     w: 900 },
    oswald:    { label: 'Oswald',        family: 'Oswald, sans-serif',                              w: 700 },
    arial:     { label: 'Arial',         family: 'Arial, "Liberation Sans", Helvetica, sans-serif', w: 400 },
    roboto:    { label: 'Roboto',        family: 'Roboto, sans-serif',                              w: 700 },
    comic:     { label: 'Comic Sans',    family: '"Comic Sans MS", "Comic Neue", cursive',          w: 700 },
    kalam:     { label: 'Kalam',         family: 'Kalam, cursive',                                  w: 700 },
    times:     { label: 'Times',         family: '"Times New Roman", Times, serif',                 w: 400 },
    mono:      { label: 'Courier',       family: '"Courier New", Courier, monospace',               w: 700 },
  };

  // memegen's font names -> ours
  const MG_FONTS = { thick: ['titillium', 900], thin: ['titillium', 600], comic: ['kalam', 700], impact: ['impact', 400] };

  const TEXT_DEFAULTS = {
    type: 'text', x: 0, y: 0, w: 300, h: 100, rot: 0,
    text: '', hint: '',
    font: 'impact', weight: 400, italic: false, transform: 'upper',
    auto: true, size: 48, maxSize: 0, lineH: 1.1, pad: 0,
    color: '#ffffff', stroke: '#000000', outline: 5,
    align: 'center', valign: 'middle',
    fillOn: false, fill: '#ffffff',
    hidden: false, lock: false,
  };

  /* ---------------------------------------------------------------- colors */

  // CSS named colors (so the API understands ?color=red without a browser)
  const NAMED = 'aliceblue:f0f8ff,antiquewhite:faebd7,aqua:00ffff,aquamarine:7fffd4,azure:f0ffff,beige:f5f5dc,bisque:ffe4c4,black:000000,blanchedalmond:ffebcd,blue:0000ff,blueviolet:8a2be2,brown:a52a2a,burlywood:deb887,cadetblue:5f9ea0,chartreuse:7fff00,chocolate:d2691e,coral:ff7f50,cornflowerblue:6495ed,cornsilk:fff8dc,crimson:dc143c,cyan:00ffff,darkblue:00008b,darkcyan:008b8b,darkgoldenrod:b8860b,darkgray:a9a9a9,darkgreen:006400,darkgrey:a9a9a9,darkkhaki:bdb76b,darkmagenta:8b008b,darkolivegreen:556b2f,darkorange:ff8c00,darkorchid:9932cc,darkred:8b0000,darksalmon:e9967a,darkseagreen:8fbc8f,darkslateblue:483d8b,darkslategray:2f4f4f,darkslategrey:2f4f4f,darkturquoise:00ced1,darkviolet:9400d3,deeppink:ff1493,deepskyblue:00bfff,dimgray:696969,dimgrey:696969,dodgerblue:1e90ff,firebrick:b22222,floralwhite:fffaf0,forestgreen:228b22,fuchsia:ff00ff,gainsboro:dcdcdc,ghostwhite:f8f8ff,gold:ffd700,goldenrod:daa520,gray:808080,green:008000,greenyellow:adff2f,grey:808080,honeydew:f0fff0,hotpink:ff69b4,indianred:cd5c5c,indigo:4b0082,ivory:fffff0,khaki:f0e68c,lavender:e6e6fa,lavenderblush:fff0f5,lawngreen:7cfc00,lemonchiffon:fffacd,lightblue:add8e6,lightcoral:f08080,lightcyan:e0ffff,lightgoldenrodyellow:fafad2,lightgray:d3d3d3,lightgreen:90ee90,lightgrey:d3d3d3,lightpink:ffb6c1,lightsalmon:ffa07a,lightseagreen:20b2aa,lightskyblue:87cefa,lightslategray:778899,lightslategrey:778899,lightsteelblue:b0c4de,lightyellow:ffffe0,lime:00ff00,limegreen:32cd32,linen:faf0e6,magenta:ff00ff,maroon:800000,mediumaquamarine:66cdaa,mediumblue:0000cd,mediumorchid:ba55d3,mediumpurple:9370db,mediumseagreen:3cb371,mediumslateblue:7b68ee,mediumspringgreen:00fa9a,mediumturquoise:48d1cc,mediumvioletred:c71585,midnightblue:191970,mintcream:f5fffa,mistyrose:ffe4e1,moccasin:ffe4b5,navajowhite:ffdead,navy:000080,oldlace:fdf5e6,olive:808000,olivedrab:6b8e23,orange:ffa500,orangered:ff4500,orchid:da70d6,palegoldenrod:eee8aa,palegreen:98fb98,paleturquoise:afeeee,palevioletred:db7093,papayawhip:ffefd5,peachpuff:ffdab9,peru:cd853f,pink:ffc0cb,plum:dda0dd,powderblue:b0e0e6,purple:800080,rebeccapurple:663399,red:ff0000,rosybrown:bc8f8f,royalblue:4169e1,saddlebrown:8b4513,salmon:fa8072,sandybrown:f4a460,seagreen:2e8b57,seashell:fff5ee,sienna:a0522d,silver:c0c0c0,skyblue:87ceeb,slateblue:6a5acd,slategray:708090,slategrey:708090,snow:fffafa,springgreen:00ff7f,steelblue:4682b4,tan:d2b48c,teal:008080,thistle:d8bfd8,tomato:ff6347,turquoise:40e0d0,violet:ee82ee,wheat:f5deb3,white:ffffff,whitesmoke:f5f5f5,yellow:ffff00,yellowgreen:9acd32'
    .split(',').reduce((o, kv) => { const [k, v] = kv.split(':'); o[k] = '#' + v; return o; }, {});

  // any CSS-ish color ("red", "#f00", "ff0000") -> "#rrggbb", or null
  function parseColor(c) {
    if (!c) return null;
    const s = String(c).trim().toLowerCase();
    if (NAMED[s]) return NAMED[s];
    const m = s.replace(/^#/, '');
    if (/^[0-9a-f]{6}$/.test(m)) return '#' + m;
    if (/^[0-9a-f]{3}$/.test(m)) return '#' + m.split('').map((x) => x + x).join('');
    return null;
  }
  const toHex = (c) => parseColor(c) || '#ffffff';

  function isLight(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return 0.299 * r + 0.587 * g + 0.114 * b > 140;
  }

  /* ------------------------------------------------------------- templates */

  // fallback when we have no position data: spread lines top to bottom
  function genericBoxes(n) {
    if (n <= 1) return [[0.025, 0.01, 0.95, 0.2]];
    if (n === 2) return [[0.025, 0.01, 0.95, 0.2], [0.025, 0.79, 0.95, 0.2]];
    return Array.from({ length: n }, (_, i) => [0.025, (i / n) + 0.01, 0.95, 1 / n - 0.02]);
  }

  function fontFor(id) {
    const f = FONTS[id] ? id : 'impact';
    return { font: f, weight: FONTS[f].w };
  }

  /**
   * Text layers for a template at image size w x h.
   * fontPref: one of FONTS ids, 'template' for memegen's own fonts, or ''
   *   for the default (Impact, unless the template's box asks for a font).
   * A box is [ax, ay, sx, sy, angle, align, color, style, font, extra?], all
   * relative to the image; extra = { font: FONTS id, max: max text size / height }.
   * minLines: for templates without position data, make at least this many boxes.
   * Returns plain objects (no ids).
   */
  function templateTextLayers(t, w, h, fontPref = '', minLines = 0) {
    const boxes = t.boxes && t.boxes.length ? t.boxes : genericBoxes(Math.max(t.lines || 2, minLines));
    return boxes.map((b, i) => {
      const [ax, ay, sx, sy, angle = 0, align = 'center', color = 'white', style = 'upper', font = 'thick', extra = {}] = b;
      const hex = toHex(color);
      let f;
      if (fontPref === 'template') {
        const m = MG_FONTS[font] || MG_FONTS.thick;
        f = { font: m[0], weight: m[1] };
      } else {
        f = fontFor(fontPref || extra.font || 'impact');
      }
      return {
        ...TEXT_DEFAULTS,
        x: ax * w, y: ay * h, w: sx * w, h: sy * h, rot: -angle,
        align: ['left', 'right', 'center'].includes(align) ? align : 'center',
        color: hex,
        stroke: isLight(hex) ? '#000000' : '#ffffff',
        outline: font === 'thin' ? 0 : 5,
        transform: style === 'none' ? 'none' : style === 'mock' ? 'mock' : 'upper',
        maxSize: extra.max ? Math.round(extra.max * h) : 0,
        hint: (t.ex && t.ex[i]) || '',
        ...f,
      };
    });
  }

  /* ---------------------------------------------------------------- layout */

  function transformText(L) {
    const t = L.text || '';
    if (L.transform === 'upper') return t.toUpperCase();
    if (L.transform === 'lower') return t.toLowerCase();
    if (L.transform === 'mock') {
      let i = 0;
      return [...t].map((c) => (/\p{L}/u.test(c) ? (i++ % 2 ? c.toUpperCase() : c.toLowerCase()) : c)).join('');
    }
    return t;
  }

  // greedy word wrap; measure(str) -> width
  function wrap(text, maxW, measure) {
    const out = [];
    let broke = false;
    const fits = (s) => measure(s) <= maxW;
    for (const para of text.split('\n')) {
      let line = '';
      for (const word of para.split(/ +/)) {
        const test = line ? line + ' ' + word : word;
        if (fits(test)) { line = test; continue; }
        if (line) { out.push(line); line = ''; }
        if (fits(word)) { line = word; continue; }
        broke = true; // word wider than the box: split it
        for (const ch of word) {
          if (line && !fits(line + ch)) { out.push(line); line = ch; } else line += ch;
        }
      }
      out.push(line);
    }
    return { lines: out, broke };
  }

  /**
   * Pick a font size and wrap lines for a text layer.
   * measureAt(size) -> (str) => width   (font of L at that size)
   * cache: optional Map
   */
  function layoutText(L, measureAt, cache) {
    const text = transformText(L);
    const pad = L.pad || 0;
    const bw = Math.max(1, L.w - pad * 2), bh = Math.max(1, L.h - pad * 2);
    const key = cache && [text, L.font, L.weight, L.italic, L.auto, L.size, L.maxSize, L.lineH, L.outline, Math.round(bw), Math.round(bh)].join('\u0001');
    let r = cache && cache.get(key);
    if (r) return r;
    const run = (s) => wrap(text, bw - (s * L.outline) / 50, measureAt(s));
    if (!text.trim()) {
      r = { size: L.auto ? Math.min(bh / L.lineH, L.maxSize || 200) : L.size, lines: [] };
    } else if (L.auto) {
      // maxSize: optional cap, so one short word doesn't fill a big box
      let lo = 4, hi = Math.max(8, L.maxSize ? Math.min(bh / L.lineH, L.maxSize) : bh / L.lineH), best = lo;
      for (let i = 0; i < 14; i++) {
        const mid = (lo + hi) / 2;
        const w = run(mid);
        if (!w.broke && w.lines.length * mid * L.lineH <= bh) { best = mid; lo = mid; } else hi = mid;
      }
      best = Math.floor(best * 10) / 10;
      r = { size: best, lines: run(best).lines };
    } else {
      r = { size: L.size, lines: run(L.size).lines };
    }
    if (cache) {
      if (cache.size > 600) cache.clear();
      cache.set(key, r);
    }
    return r;
  }

  /**
   * Where each line goes, in the layer's local coordinates (origin = box centre).
   * ys are the visual middle of each line; renderers turn that into a baseline.
   */
  function lineLayout(L, size, n) {
    const pad = L.pad || 0;
    const lh = size * L.lineH;
    const total = n * lh;
    const top = -L.h / 2 + pad, bottom = L.h / 2 - pad;
    const y0 = L.valign === 'top' ? top : L.valign === 'bottom' ? bottom - total : -total / 2;
    const lw = (size * L.outline) / 50;
    const x = L.align === 'left' ? -L.w / 2 + pad + lw / 2 : L.align === 'right' ? L.w / 2 - pad - lw / 2 : 0;
    // 'middle' sits a bit high for caps, nudge down slightly
    const nudge = size * 0.04;
    const ys = Array.from({ length: n }, (_, i) => y0 + (i + 0.5) * lh + nudge);
    return { x, ys, lw };
  }

  // API image format for a template: animated ones play as GIF, photos are
  // much smaller (and faster) as JPEG, the rest stay PNG
  // the API's format for a template: GIF for animated ones, else JPEG (the
  // API makes no PNGs: .png links redirect to .jpg)
  function defaultExt(t) {
    return t.anim || t.animated ? 'gif' : 'jpg';
  }

  /* ---------------------------------------------------- memegen URL escaping */

  // text -> one URL path segment, memegen style ("top text?" -> "top_text~q")
  function encodeText(s) {
    if (!s) return '_';
    let out = '';
    for (const ch of s) {
      switch (ch) {
        case '_': out += '__'; break;
        case '-': out += '--'; break;
        case ' ': out += '_'; break;
        case '\n': out += '~n'; break;
        case '?': out += '~q'; break;
        case '&': out += '~a'; break;
        case '%': out += '~p'; break;
        case '#': out += '~h'; break;
        case '/': out += '~s'; break;
        case '\\': out += '~b'; break;
        case '<': out += '~l'; break;
        case '>': out += '~g'; break;
        case '~': out += '~t'; break;
        // ' is valid in a URL, but crawlers, chat apps and Markdown linkifiers often end a
        // link there; so " is %22 rather than memegen's '' (both still decode, see below)
        case "'": out += '%27'; break;
        case '"': out += '%22'; break;
        default: out += encodeURIComponent(ch);
      }
    }
    return out;
  }

  // one (already percent-decoded) URL path segment -> text
  function decodeText(seg) {
    if (seg === '_' || seg === '-' || seg === '') return '';
    const MAP = { n: '\n', q: '?', a: '&', p: '%', h: '#', s: '/', b: '\\', l: '<', g: '>', t: '~' };
    let out = '';
    for (let i = 0; i < seg.length; i++) {
      const c = seg[i], d = seg[i + 1];
      if ((c === '_' || c === '-') && d === c) { out += c; i++; }
      else if (c === '_' || c === '-') out += ' ';
      else if (c === '~' && d && MAP[d]) { out += MAP[d]; i++; }
      else if (c === "'" && d === "'") { out += '"'; i++; }
      else out += c;
    }
    return out;
  }

  return {
    FONTS, MG_FONTS, TEXT_DEFAULTS,
    parseColor, toHex, isLight,
    genericBoxes, fontFor, templateTextLayers, defaultExt,
    transformText, wrap, layoutText, lineLayout,
    encodeText, decodeText,
  };
});
