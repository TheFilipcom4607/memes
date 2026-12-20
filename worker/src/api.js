// memegen-style HTTP API.
//
//   GET  /api                                   endpoint index
//   GET  /api/templates[?filter=]               template list
//   GET  /api/templates/:id                     one template
//   GET  /api/fonts                             font ids
//   GET  /api/images/:id.jpg                    blank template
//   GET  /api/images/:id/:line1/:line2.jpg      meme (any other extension, like .png,
//                                               redirects to .jpg)
//   GET  /api/images/:id/:line1/:line2.gif      animated meme (animated templates play,
//                                               still ones reveal the text box by box)
//   GET  /api/images/custom/:line1.jpg?background=<url>
//   POST /api/images  {template_id, text[], font?, color?, ...}  -> {url}
//
// Text in paths uses memegen's escapes: _ or - = space, __ = _, -- = -,
// ~q ? ~a & ~p % ~h # ~s / ~b \ ~l < ~g > ~n newline, '' = "

import core from '../../core.js';
import templateList from '../../templates.json' with { type: 'json' };
import { renderMeme, renderGif, imageInfo, isAnimated } from './render.js';
import { fontIds } from './fonts.js';

const TEMPLATES = new Map(templateList.map((t) => [t.id, t]));
const fullList = new Map(); // origin -> /api/templates body
let hay = null; // per template: the text ?filter= searches
const MAX_LINES = 10;
const MAX_TEXT = 500;
const MAX_IMAGE = 8 * 1024 * 1024;
// decoding is full size whatever the output size, and the Worker has 128 MB
// (the biggest template is 3.7 MP; a 12 MP photo alone needs ~140 MB)
const MAX_PIXELS = 4e6;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data, null, 2), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...CORS, ...extra } });

function templateJSON(t, origin) {
  const lines = t.boxes && t.boxes.length ? t.boxes.length : t.lines || 2;
  // keep empty boxes in place (kermit's text goes in box 2), drop only trailing ones
  const ex = [...(t.ex || [])];
  while (ex.length && !ex[ex.length - 1]) ex.pop();
  const ext = core.defaultExt(t);
  return {
    id: t.id,
    name: t.name,
    lines,
    keywords: t.kw || [],
    blank: `${origin}/api/images/${t.id}.${ext}`,
    example: ex.length ? { text: ex, url: `${origin}/api/images/${t.id}/${ex.map(core.encodeText).join('/')}.${ext}` } : null,
    source: t.src || 'memegen',
    positioned: !!(t.boxes && t.boxes.length),
    animated: !!t.anim,
    _self: `${origin}/api/templates/${t.id}`,
  };
}

// small in-memory cache of fetched images (per isolate), oldest out first.
// Holds promises so requests arriving together share one download. Only
// building a background (render.js) needs the bytes; a render whose
// background is ready needs just the image's size and type (infos).
const IMG_BUDGET = 16e6;
const imgCache = new Map(); // url -> Promise<image>
const imgSize = new Map(); // url -> bytes, once downloaded
let imgBytes = 0;
function fetchImage(url, fetchFn) {
  let p = imgCache.get(url);
  if (p) return p;
  p = downloadImage(url, fetchFn);
  imgCache.set(url, p);
  p.then((img) => {
    if (imgCache.get(url) !== p) return;
    imgSize.set(url, img.bytes.length);
    imgBytes += img.bytes.length;
    for (const [k, n] of imgSize) {
      if (imgBytes <= IMG_BUDGET) break;
      if (k === url) continue;
      imgCache.delete(k);
      imgSize.delete(k);
      imgBytes -= n;
    }
  }, () => { if (imgCache.get(url) === p) imgCache.delete(url); }); // failed: retry next time
  return p;
}

async function downloadImage(url, fetchFn) {
  let u;
  try { u = new URL(url); } catch { throw new HttpError(400, 'background must be a valid URL'); }
  if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, 'background must be http(s)');
  const res = await fetchFn(u.toString(), { cf: { cacheEverything: true, cacheTtl: 86400 } });
  if (!res.ok) throw new HttpError(res.status === 404 ? 404 : 502, `image fetch failed: HTTP ${res.status}`);
  const len = +res.headers.get('content-length');
  if (len > MAX_IMAGE) throw new HttpError(413, 'image too large (max 8 MB)');
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_IMAGE) throw new HttpError(413, 'image too large (max 8 MB)');
  const info = imageInfo(bytes);
  if (!info) throw new HttpError(415, 'background is not a PNG, JPEG or GIF');
  if (info.unsupported) throw new HttpError(415, 'WebP backgrounds are not supported, use PNG or JPEG');
  if (info.w * info.h > MAX_PIXELS) throw new HttpError(413, `image too large (${info.w}x${info.h}, max 4 megapixels)`);
  return { url, bytes, ...info };
}

// url -> { url, mime, w, h, animated } of images downloaded once
const infos = new Map();

/** A background for render.js: size and type now, bytes when it asks. */
async function background(url, fetchFn) {
  let info = infos.get(url);
  if (!info) {
    const img = await fetchImage(url, fetchFn);
    info = { url, mime: img.mime, w: img.w, h: img.h, animated: img.mime === 'image/gif' && isAnimated(img.bytes) };
    if (infos.size >= 4096) infos.clear();
    infos.set(url, info);
  }
  const known = info;
  return {
    ...info,
    load: () => fetchImage(url, fetchFn).then((img) => {
      // downloaded again after the image at this URL changed: start over
      if (img.w !== known.w || img.h !== known.h || img.mime !== known.mime) {
        if (infos.get(url) === known) infos.delete(url);
        throw new HttpError(503, 'background image changed, try again');
      }
      return img.bytes;
    }),
  };
}

async function templateImage(t, fetchFn) {
  try {
    return await background(t.img, fetchFn);
  } catch (e) {
    // imgflip ids don't tell us the extension; most are .jpg, the rest .png
    if (t.src === 'imgflip' && /\.jpg$/.test(t.img)) {
      const img = await background(t.img.replace(/\.jpg$/, '.png'), fetchFn);
      t.img = t.img.replace(/\.jpg$/, '.png');
      return img;
    }
    throw e;
  }
}

// options shared by GET query params and POST bodies
function styleOptions(get) {
  const font = get('font') || ''; // '' = the template's default (Impact for most)
  if (font && font !== 'template' && !core.FONTS[font]) throw new HttpError(422, `unknown font "${font}", see /api/fonts`);
  const o = { font };
  const color = get('color');
  if (color) {
    const [fill, stroke] = String(color).split(',');
    o.color = core.parseColor(fill);
    if (!o.color) throw new HttpError(422, `bad color "${fill}"`);
    if (stroke) {
      o.stroke = core.parseColor(stroke);
      if (!o.stroke) throw new HttpError(422, `bad outline color "${stroke}"`);
    } else {
      o.stroke = core.isLight(o.color) ? '#000000' : '#ffffff';
    }
  }
  const outline = get('outline');
  if (outline != null && outline !== '') {
    o.outline = Number(outline);
    if (!(o.outline >= 0 && o.outline <= 20)) throw new HttpError(422, 'outline must be 0-20');
  }
  const kase = get('case');
  if (kase) {
    if (!['upper', 'none', 'lower', 'mock'].includes(kase)) throw new HttpError(422, 'case must be upper, none, lower or mock');
    o.transform = kase;
  }
  const weight = get('weight');
  if (weight) o.weight = Number(weight);
  if (get('italic') === 'true' || get('italic') === '1') o.italic = true;
  for (const k of ['width', 'height']) {
    const v = get(k);
    if (v != null && v !== '') {
      const num = Number(v);
      if (!(num >= 10 && num <= 2000)) throw new HttpError(422, `${k} must be 10-2000`);
      o[k] = Math.round(num);
    }
  }
  return o;
}

async function render(id, lines, opts, bgUrl, fetchFn, ext = 'jpg', cache = null) {
  if (lines.length > MAX_LINES) throw new HttpError(414, `too many lines (max ${MAX_LINES})`);
  if (lines.join('').length > MAX_TEXT) throw new HttpError(414, `text too long (max ${MAX_TEXT} characters)`);

  let t, bg;
  if (id === 'custom') {
    if (!bgUrl) throw new HttpError(400, 'custom images need ?background=<image url>');
    t = { id: 'custom', lines: Math.max(1, lines.length), boxes: [] };
    bg = await background(bgUrl, fetchFn);
  } else {
    t = TEMPLATES.get(id);
    if (!t) throw new HttpError(404, `no template "${id}", see /api/templates`);
    if (bgUrl) bg = await background(bgUrl, fetchFn);
    else if (ext === 'gif' && t.anim) bg = await background(t.anim, fetchFn);
    else bg = await templateImage(t, fetchFn);
  }

  const layers = core.templateTextLayers(t, bg.w, bg.h, opts.font, lines.length);
  layers.forEach((L, i) => {
    L.text = lines[i] || '';
    if (opts.color) { L.color = opts.color; L.stroke = opts.stroke; }
    if (opts.outline != null) L.outline = opts.outline;
    if (opts.transform) L.transform = opts.transform;
    if (opts.weight) L.weight = opts.weight;
    if (opts.italic) L.italic = true;
  });
  const size = { width: opts.width, height: opts.height };
  return ext === 'gif' ? renderGif(bg, layers, size, fetchFn, cache) : renderMeme(bg, layers, size, fetchFn, cache);
}

// what browsers and apps are told; the edge keeps images longer (index.js)
export const IMAGE_CACHE_CONTROL = 'public, max-age=86400';

function imageResponse(bytes, ext) {
  return new Response(bytes, {
    headers: { 'content-type': ext === 'jpg' ? 'image/jpeg' : `image/${ext}`, 'cache-control': IMAGE_CACHE_CONTROL, ...CORS },
  });
}

function indexJSON(origin) {
  return {
    docs: `${origin}/docs`,
    templates: `${origin}/api/templates`,
    fonts: `${origin}/api/fonts`,
    images: `${origin}/api/images/{template}/{line1}/{line2}.jpg`,
    gif: `${origin}/api/images/{template}/{line1}/{line2}.gif  (animated templates play; still ones reveal the text box by box)`,
    custom: `${origin}/api/images/custom/{line1}/{line2}.jpg?background={image url}`,
    example: `${origin}/api/images/drake/writing_tests/shipping_on_friday.jpg`,
    params: {
      font: `one of ${Object.keys(core.FONTS).join(', ')}, or "template" for memegen's font (default: impact, or arial on templates with white text panels like drake)`,
      color: 'text color, optionally followed by an outline color: white,black or ff0000',
      outline: 'outline width 0-20 (default 5)',
      case: 'upper (default), none, lower, mock',
      weight: '400, 700, 900 ...',
      italic: 'true',
      width: 'output width 10-2000 (longest side at most 2000, GIFs 800)',
      height: 'output height 10-2000 (longest side at most 2000, GIFs 800)',
      background: 'image URL to use instead of the template image',
    },
    escapes: { _: 'space', '-': 'space', __: '_', '--': '-', '~n': 'newline', '~q': '?', '~a': '&', '~p': '%', '~h': '#', '~s': '/', '~b': '\\', '~l': '<', '~g': '>', "''": '"' },
    post: `POST ${origin}/api/images  {"template_id": "drake", "text": ["top", "bottom"], "font": "impact", "extension": "jpg"}  ->  {"url": ...}`,
  };
}

/**
 * Handle an /api request. Returns a Response, or null if the path isn't ours.
 * deps.fetch lets tests swap the network. deps.cache ({ match, put }) shares
 * decoded template images between isolates (render.js).
 */
export async function handleApi(request, deps = {}) {
  const fetchFn = deps.fetch || fetch;
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (path !== '/api' && !path.startsWith('/api/')) return null;
  const origin = url.origin;

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  try {
    if (path === '/api') return json(indexJSON(origin));

    if (path === '/api/fonts') {
      return json(Object.entries(core.FONTS).map(([id, f]) => ({ id, name: f.label, default_weight: f.w })).filter((f) => fontIds.includes(f.id)));
    }

    if (path === '/api/templates') {
      const q = (url.searchParams.get('filter') || '').toLowerCase().trim();
      const headers = { 'cache-control': 'public, max-age=3600' };
      if (!q) {
        // the whole list (half a megabyte of JSON) is made once per isolate
        let body = fullList.get(origin);
        if (!body) {
          body = new TextEncoder().encode(JSON.stringify(templateList.map((t) => templateJSON(t, origin)), null, 2));
          if (fullList.size > 8) fullList.clear();
          fullList.set(origin, body);
        }
        return new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', ...CORS, ...headers } });
      }
      const terms = q.split(/\s+/);
      hay = hay || templateList.map((t) => (t.id + ' ' + t.name + ' ' + (t.kw || []).join(' ') + ' ' + (t.ex || []).join(' ')).toLowerCase());
      const list = templateList.filter((t, i) => terms.every((x) => hay[i].includes(x)));
      return json(list.map((t) => templateJSON(t, origin)), 200, headers);
    }

    let m = path.match(/^\/api\/templates\/([^/]+)$/);
    if (m) {
      let t;
      try { t = TEMPLATES.get(decodeURIComponent(m[1])); } catch { /* bad encoding: no such template */ }
      if (!t) throw new HttpError(404, 'no such template');
      return json(templateJSON(t, origin));
    }

    if (path === '/api/images' && request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch { throw new HttpError(400, 'body must be JSON'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'body must be a JSON object');
      const id = body.template_id || body.template;
      if (!id) throw new HttpError(400, 'template_id is required');
      if (id !== 'custom' && !TEMPLATES.has(id)) throw new HttpError(404, `no template "${id}"`);
      if (body.text != null && !Array.isArray(body.text)) throw new HttpError(422, 'text must be a list of strings, one per box');
      const text = (body.text || []).map((s) => (s == null ? '' : String(s)));
      styleOptions((k) => body[k]); // validate
      const qs = new URLSearchParams();
      for (const k of ['font', 'color', 'outline', 'case', 'weight', 'italic', 'width', 'height', 'background']) {
        if (body[k] != null && body[k] !== '') qs.set(k, String(body[k]));
      }
      // PNG was a format once; asking for it now gets a JPEG
      let ext = body.extension ? String(body.extension).toLowerCase() : id === 'custom' ? 'jpg' : core.defaultExt(TEMPLATES.get(id));
      if (ext === 'jpeg' || ext === 'png') ext = 'jpg';
      if (!['jpg', 'gif'].includes(ext)) throw new HttpError(422, 'extension must be jpg or gif');
      const segs = text.length ? '/' + text.map(core.encodeText).join('/') : '';
      const q = qs.toString();
      return json({ url: `${origin}/api/images/${encodeURIComponent(id)}${segs}.${ext}${q ? '?' + q : ''}` }, 201);
    }

    if (path.startsWith('/api/images/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const parts = path.slice('/api/images/'.length).split('/');
      // extension: JPEG and GIF are rendered; anything else (.png, .webp, none)
      // redirects to .jpg, for good (.png used to be a format)
      const last = parts[parts.length - 1];
      const em = last.match(/\.([a-z0-9]+)$/i);
      let ext = em && em[1].toLowerCase();
      if (ext === 'jpeg') ext = 'jpg';
      if (ext !== 'jpg' && ext !== 'gif') {
        const fixed = [...parts.slice(0, -1), (em ? last.slice(0, -em[0].length) : last) + '.jpg'].join('/');
        return new Response(null, { status: 301, headers: { location: `${origin}/api/images/${fixed}${url.search}`, 'cache-control': IMAGE_CACHE_CONTROL, ...CORS } });
      }
      parts[parts.length - 1] = last.slice(0, -em[0].length);
      let id, lines;
      try {
        id = decodeURIComponent(parts[0]);
        lines = parts.slice(1).map((p) => core.decodeText(decodeURIComponent(p)));
      } catch {
        throw new HttpError(400, 'bad URL encoding');
      }
      const opts = styleOptions((k) => url.searchParams.get(k));
      const img = await render(id, lines, opts, url.searchParams.get('background'), fetchFn, ext, deps.cache);
      return imageResponse(img, ext);
    }

    throw new HttpError(404, 'not found, see /api');
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: 'render failed: ' + e.message }, 500);
  }
}
