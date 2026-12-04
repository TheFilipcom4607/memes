// Cloudflare Worker entry: /api/* is the meme API, everything else is the
// static web app (served from the parent folder via Workers static assets).

import { initWasm } from '@resvg/resvg-wasm';
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm';
import { init as initJpeg } from '@jsquash/jpeg/encode.js';
import jpegWasm from '@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm';
import { handleApi } from './api.js';
import { addFont } from './fonts.js';
import antonLatin from '../fonts/anton-latin-400.ttf';
import antonLatinExt from '../fonts/anton-latin-ext-400.ttf';
import arimoLatin from '../fonts/arimo-latin-400.ttf';
import arimoLatinExt from '../fonts/arimo-latin-ext-400.ttf';

// the default fonts (Impact -> Anton, Arial -> Arimo) ship with the worker
addFont('anton', 400, 'latin', antonLatin);
addFont('anton', 400, 'latin-ext', antonLatinExt);
addFont('arimo', 400, 'latin', arimoLatin);
addFont('arimo', 400, 'latin-ext', arimoLatinExt);
initJpeg(jpegWasm);

let ready = null;

// Cloudflare's cache (per data center) for decoded template images, so a new
// isolate doesn't have to decode them again. Keys live under /api/_cache/,
// which nothing serves.
function sharedCache(origin, ctx) {
  const url = (key) => `${origin}/api/_cache/${encodeURIComponent(key)}`;
  return {
    match: (key) => caches.default.match(url(key)),
    put(key, res) {
      res.headers.set('cache-control', 'public, max-age=86400');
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
    const key = head ? new Request(request.url) : request;
    const cache = caches.default;
    if (cacheable) {
      const hit = await cache.match(key);
      if (hit) return head ? new Response(null, hit) : hit;
    }

    // a failed init would otherwise stick for the isolate's whole life
    ready = ready || initWasm(resvgWasm).catch((e) => { ready = null; throw e; });
    await ready;
    const res = await handleApi(request, { cache: sharedCache(url.origin, ctx) });

    if (cacheable && res.status === 200) ctx.waitUntil(cache.put(key, res.clone()));
    return res;
  },
};
