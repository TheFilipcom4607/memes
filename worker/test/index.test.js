// Checks the Worker entry (src/index.js) in Node: routing to the static
// pages, the favicon redirect and the edge cache for rendered images.
//   NODE_USE_ENV_PROXY=1 node test/index.test.js
// Fetches the Drake template like render.test.js, so it needs the network.

import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

// wrangler imports .ttf files as ArrayBuffers; do the same here
registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.ttf')) return next(url, context);
    return {
      format: 'module',
      shortCircuit: true,
      source: `import { readFileSync } from 'node:fs';
const b = readFileSync(new URL(${JSON.stringify(url)}));
export default b.buffer.slice(b.byteOffset, b.byteOffset + b.length);`,
    };
  },
});

// Cloudflare's caches.default, kept in a Map
const store = new Map();
let hits = 0;
globalThis.caches = {
  default: {
    async match(req) {
      const e = store.get(typeof req === 'string' ? req : req.url);
      if (!e) return undefined;
      hits++;
      return new Response(e.body, { status: e.status, headers: e.headers });
    },
    async put(req, res) {
      store.set(typeof req === 'string' ? req : req.url, { body: await res.arrayBuffer(), status: res.status, headers: [...res.headers] });
    },
  },
};

const { default: worker } = await import('../src/index.js');
const { IMAGE_CACHE_CONTROL } = await import('../src/api.js');

const BASE = 'https://memes.example';
let failed = 0;
const check = (name, ok, info = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
};

const ASSETS = { fetch: (req) => new Response(`asset ${new URL(req.url).pathname}`) };
async function get(path, { method = 'GET', body, env = { ASSETS } } = {}) {
  const waits = [];
  const res = await worker.fetch(new Request(BASE + path, { method, body, redirect: 'manual' }), env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  return res;
}
const imageKeys = () => [...store.keys()].filter((k) => !k.includes('/bg/'));

/* ------------------------------------------------------------------- routing */

{
  const res = await get('/favicon.ico');
  check('/favicon.ico redirects to /favicon.png', res.status === 301 && res.headers.get('location') === `${BASE}/favicon.png`, `${res.status} ${res.headers.get('location')}`);
}
for (const path of ['/', '/app', '/docs', '/assets/editor.jpg', '/apiary']) {
  const text = await (await get(path)).text();
  check(`${path} goes to the static pages`, text === `asset ${path}`, text);
}
{
  const res = await get('/app', { env: {} });
  check('no static pages: 404', res.status === 404, String(res.status));
}
{
  const res = await get('/api');
  check('/api is the API', res.status === 200 && /json/.test(res.headers.get('content-type')), `${res.status} ${res.headers.get('content-type')}`);
}

/* ---------------------------------------------------------------- edge cache */

const IMG = '/api/images/drake/cache_me/if_you_can.jpg';
let first;
{
  const res = await get(`${IMG}?width=300&color=yellow`);
  first = new Uint8Array(await res.arrayBuffer());
  const keys = imageKeys();
  check('first request renders a JPEG', res.status === 200 && res.headers.get('content-type') === 'image/jpeg' && first.length > 1000, `${res.status} ${first.length} bytes`);
  check('first request is stored under /api/_cache/', keys.length === 1 && keys[0].startsWith(`${BASE}/api/_cache/v`) && keys[0].includes(IMG), keys.join(', '));
  const stored = store.get(keys[0]);
  const cc = new Headers(stored.headers).get('cache-control');
  check('stored copy is kept 30 days at the edge', cc === `public, max-age=${30 * 86400}`, cc);
  check('browsers are told a day', res.headers.get('cache-control') === IMAGE_CACHE_CONTROL, res.headers.get('cache-control'));
}
{
  const before = hits;
  const res = await get(`${IMG}?color=yellow&width=300`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  check('parameter order shares one entry', hits === before + 1 && imageKeys().length === 1 && Buffer.compare(bytes, first) === 0);
  check('cache hit tells browsers a day', res.headers.get('cache-control') === IMAGE_CACHE_CONTROL, res.headers.get('cache-control'));
}
{
  const before = hits;
  await get(`${IMG}?width=300&color=yellow&fbclid=abc&utm_source=x`);
  check('tracking parameters share the entry', hits === before + 1 && imageKeys().length === 1, `${imageKeys().length} entries`);
}
{
  const before = hits;
  const res = await get(`${IMG}?width=300&color=yellow`, { method: 'HEAD' });
  check('HEAD uses the GET entry, with no body', hits === before + 1 && res.status === 200 && res.body === null && res.headers.get('content-type') === 'image/jpeg', `${res.status} ${res.headers.get('content-type')}`);
}
{
  await get(`${IMG}?width=300&color=red`);
  check('a different option is its own entry', imageKeys().length === 2, `${imageKeys().length} entries`);
}
{
  const n = imageKeys().length;
  const res = await get('/api/images/nope/a.jpg');
  check('errors are not cached', res.status === 404 && imageKeys().length === n, `${res.status}, ${imageKeys().length} entries`);
}
{
  const n = imageKeys().length;
  const res = await get('/api/images', { method: 'POST', body: JSON.stringify({ template_id: 'drake', text: ['a', 'b'] }) });
  check('POST is not cached', res.status === 201 && imageKeys().length === n, `${res.status}, ${imageKeys().length} entries`);
}

console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
