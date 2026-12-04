// Cloudflare Worker entry: /api/* is the meme API, everything else is the
// static web app (served from the parent folder via Workers static assets).

import { handleApi, IMAGE_CACHE_CONTROL } from './api.js';
import { addFont, preloadBundled } from './fonts.js';
import antonLatin from '../fonts/anton-latin-400.ttf';
import antonLatinExt from '../fonts/anton-latin-ext-400.ttf';
import arimoLatin from '../fonts/arimo-latin-400.ttf';
import arimoLatinExt from '../fonts/arimo-latin-ext-400.ttf';

// the default fonts (Impact -> Anton, Arial -> Arimo) ship with the worker
addFont('anton', 400, 'latin', antonLatin);
addFont('anton', 400, 'latin-ext', antonLatinExt);
addFont('arimo', 400, 'latin', arimoLatin);
addFont('arimo', 400, 'latin-ext', arimoLatinExt);
// parse them while the isolate starts, not during its first request
preloadBundled();

// Bump this when a deploy changes how images look (core.js layout, fonts,
// templates.json, the renderer): every cache key below includes it, so the
// edge cache starts empty and nothing old has to be purged.
const RENDER_VERSION = '2';
// How long Cloudflare's cache may keep a rendered image or a decoded template.
// It drops entries nobody asks for sooner. Browsers and apps are still told
// IMAGE_CACHE_CONTROL (a day), since their copies can't be purged.
const EDGE_TTL = 30 * 86400;
// Keys live under /api/_cache/, which nothing serves.
const KEY_PARAMS = ['background', 'case', 'color', 'font', 'height', 'italic', 'outline', 'weight', 'width'];
const CACHE_ROOT = `/api/_cache/v${RENDER_VERSION}`;

// Cloudflare's cache (per data center) for prepared backgrounds (render.js),
// so a new isolate doesn't have to prepare them again.
function sharedCache(origin, ctx) {
  const url = (key) => `${origin}${CACHE_ROOT}/bg/${encodeURIComponent(key)}`;
  return {
    match: (key) => caches.default.match(url(key)),
    put(key, res) {
      res.headers.set('cache-control', `public, max-age=${EDGE_TTL}`);
      ctx.waitUntil(caches.default.put(url(key), res));
    },
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // browsers and apps ask for /favicon.ico whatever the page links to
    if (url.pathname === '/favicon.ico') {
      return Response.redirect(`${url.origin}/favicon.png`, 301);
    }
    if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) {
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    }

    // rendered images are deterministic: serve repeats from the edge cache
    // (HEAD shares the GET entry, the cache only stores GETs)
    const head = request.method === 'HEAD';
    const cacheable = (request.method === 'GET' || head) && url.pathname.startsWith('/api/images/');
    // only parameters the renderer reads, sorted, so ?fbclid= and the like
    // share one entry
    const q = new URLSearchParams();
    for (const k of KEY_PARAMS) { const v = url.searchParams.get(k); if (v != null) q.set(k, v); }
    const qs = q.toString();
    const key = new Request(`${url.origin}${CACHE_ROOT}${url.pathname}${qs ? '?' + qs : ''}`);
    const cache = caches.default;
    if (cacheable) {
      const hit = await cache.match(key);
      if (hit) {
        const res = new Response(head ? null : hit.body, hit);
        res.headers.set('cache-control', IMAGE_CACHE_CONTROL);
        return res;
      }
    }

    const res = await handleApi(request, { cache: sharedCache(url.origin, ctx) });

    if (cacheable && res.status === 200) {
      const stored = new Response(res.clone().body, res);
      stored.headers.set('cache-control', `public, max-age=${EDGE_TTL}`);
      ctx.waitUntil(cache.put(key, stored));
    }
    return res;
  },
};
