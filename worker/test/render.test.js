// Runs the API handler directly in Node (no server, no wrangler):
//   NODE_USE_ENV_PROXY=1 node test/render.test.js [outdir]
// Writes rendered images to outdir and checks status codes.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { handleApi } from '../src/api.js';
import { addFont, fontStack } from '../src/fonts.js';
import * as jpeg from '../src/thefjpeg.js';
import { newOverlay, releaseOverlay, renderOverlay } from '../src/text.js';
import core from '../../core.js';

// a 36x20 grayscale JPEG (one component, 1x1 sampling)
const GRAY_JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/wAALCAAUACQBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APhr4f8AhH/V/J6dq+lfh/4R/wBX8np2r6V+H/hH/V/J6dq+lvh/4R/1fyenavh344/8FZPFXhf4m61oXwt8OeF9S8J6TM9imq6ykt22oSxuyyXELW9wiCBiB5f3iygOSN+xPC/h/wCEf9X8np2r6W+H/hH/AFfyenavpX4f+Ef9X8np2r5//wCCj37VX/CsfCrfBzwZdafc+JPEVlLB4kl/1sul2EqKBDsKlBLcI78k7kjG4KDLFIv50aL4R/4l8fyfpX2N8P8ATYP3fyelfS3w/wBNg/d/J6V7B4v8Rz/DX4LeOvF+mW9vPqXh/wAP3+q2sV2rNC8sFtJKiuFKkqWQAgEHGcEda/D8eLda+KfjPUvFnizVLjXPEOqzfaLy/uSN0jYAAAAAVVUKqooCqqqqgAAD17RdNg/s+P5K/9k=';

const out = process.argv[2] || 'test-out';
mkdirSync(out, { recursive: true });
const BASE = 'https://memes.example';
let failed = 0;

// the fonts the worker bundles (index.js)
for (const [id, sub] of [['anton', 'latin'], ['anton', 'latin-ext'], ['arimo', 'latin'], ['arimo', 'latin-ext']]) {
  const b = readFileSync(new URL(`../fonts/${id}-${sub}-400.ttf`, import.meta.url));
  addFont(id, 400, sub, b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}

const check = (name, ok, info = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
};
const pixels = (bytes) => jpeg.frameToRGBA(jpeg.decodeCoefficients(bytes));

// an overlay's pool is reused by the next one: a cell drawn by one request
// must not be mistaken for the same cell of the next
{
  const base = jpeg.makeBase(jpeg.fromPixels(new Uint8ClampedArray(64 * 64 * 4).fill(128), 64, 64, 90));
  const draw = (fn) => {
    const ov = newOverlay(64, 64);
    const s = (ov.slot[5] = ov.used++ * 1024); // cell (1, 1)
    ov.pool.fill(0, s, s + 1024);
    fn(ov.pool, s);
    const out = jpeg.patch(base, ov);
    releaseOverlay(ov);
    return out;
  };
  draw((p, s) => p.fill(255, s, s + 1024)); // opaque white all over
  const px = pixels(draw((p, s) => { p[s + 768] = 255; })); // one opaque black pixel
  const at = (x, y) => px[(y * 64 + x) * 4];
  check('overlay cells are not mixed up between requests', at(16, 16) < 40 && Math.abs(at(20, 20) - 128) < 12, `corner ${at(16, 16)}, next to it ${at(20, 20)}`);
}

// prepare + stamp: an RGBA image drawn on a JPEG changes only the 16x16 blocks it covers
{
  const W = 64, H = 48, g = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) g.set([(i % W) * 4, ((i / W) | 0) * 5, 90, 255], i * 4);
  const src = jpeg.stamp(jpeg.makeBase(jpeg.fromPixels(g, W, H, 90)), null);
  const base = jpeg.prepare(src);
  const red = new Uint8ClampedArray(10 * 10 * 4);
  for (let i = 0; i < 100; i++) red.set([255, 0, 0, 255], i * 4);
  const before = pixels(jpeg.stamp(base, null)), after = pixels(jpeg.stamp(base, red, 20, 20, 10, 10));
  let outside = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (x >= 16 && x < 32 && y >= 16 && y < 32) continue; // the one block the square is in
    for (let c = 0; c < 3; c++) outside = Math.max(outside, Math.abs(after[(y * W + x) * 4 + c] - before[(y * W + x) * 4 + c]));
  }
  const q = (25 * W + 25) * 4;
  check('stamp draws only in the blocks it covers', after[q] > 200 && after[q + 1] < 60 && outside === 0, `rgb ${after[q]},${after[q + 1]},${after[q + 2]}, max change elsewhere ${outside}`);
  const clear = jpeg.stamp(base, new Uint8ClampedArray(10 * 10 * 4), 20, 20, 10, 10);
  const plain = jpeg.stamp(base, null);
  const clipped = pixels(jpeg.stamp(base, red, -5, 40, 10, 10));
  check('stamp: transparent changes nothing, off-edge parts are cut off', clear.length === plain.length && clear.every((b, i) => b === plain[i]) && clipped[(44 * W + 2) * 4] > 200);
}

// a grayscale JPEG with 2x2 sampling factors is still 8x8 blocks in scan order
{
  const gray = Uint8Array.from(atob(GRAY_JPEG), (c) => c.charCodeAt(0));
  const sof = gray.findIndex((b, i) => b === 0xff && gray[i + 1] === 0xc0);
  const gray22 = gray.slice();
  gray22[sof + 11] = 0x22;
  const res = await handleApi(new Request(BASE + '/api/images/custom.jpg?background=https://fixture.test/g.jpg'), { fetch: async () => new Response(gray22) });
  const a = pixels(new Uint8Array(await res.arrayBuffer())), b = pixels(gray);
  let diff = 0;
  for (let i = 0; i < b.length; i++) diff = Math.max(diff, Math.abs(a[i] - b[i]));
  check('grayscale JPEG with 2x2 sampling', res.status === 200 && a.length === b.length && diff <= 1, `max difference ${diff}`);
}

// a lot of text never grows the overlay past the cells the image has
{
  const layers = core.templateTextLayers({ boxes: [], lines: 10 }, 640, 640, '', 10).map((L) => ({ ...L, text: 'WWWW MMMM WWWW', outline: 20 }));
  const ov = await renderOverlay(layers, 640, 640, 640, 640, fetch);
  const cells = ov.cols * ov.rows;
  check('overlay pool at most one cell per 16x16', ov.pool.length <= Math.max(256, cells) * 1024, `${ov.used} of ${cells} cells drawn, pool ${ov.pool.length / 1024}`);
  releaseOverlay(ov);
}

// emoji fall back to Noto Emoji: real outlines, not the .notdef box
{
  const stack = await fontStack('impact', 400, 'hi 🔥 👨‍👩‍👧', fetch);
  const size = (str) => { let n = 0; stack.eachGlyph(str, (o) => { n += o.length; }); return n; };
  const fire = size('🔥'), fam = size('👨‍👩‍👧'); // ZWJ sequence: parts, but drawn
  const ok = fire > 100 && fam > 100 && stack.fontFor('🔥') !== stack.main;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} emoji fallback outline (${fire} + ${fam} numbers)`);
}

async function call(path, { method = 'GET', body, expect = 200, save } = {}) {
  const t0 = performance.now();
  const res = await handleApi(new Request(BASE + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: body === undefined ? {} : { 'content-type': 'application/json' } }));
  const ms = Math.round(performance.now() - t0);
  const ok = res.status === expect;
  if (!ok) failed++;
  let info = '';
  if (res.headers.get('content-type')?.startsWith('image/')) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (save) writeFileSync(`${out}/${save}`, buf);
    info = `${buf.length} bytes`;
  } else if (res.status >= 300 && res.status < 400) {
    info = '-> ' + res.headers.get('location');
  } else {
    const txt = await res.text();
    info = txt.length > 160 ? txt.slice(0, 160).replace(/\s+/g, ' ') + '…' : txt.replace(/\s+/g, ' ');
  }
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${res.status} ${String(ms).padStart(5)}ms  ${method} ${path}  ${info}`);
  return res;
}

await call('/api');
await call('/api/fonts');
await call('/api/templates?filter=drake');
await call('/api/templates/drake');
await call('/api/templates/nope', { expect: 404 });

// apostrophes are %27 in the links we hand out (crawlers cut links at a bare ')
{
  const ex = await (await handleApi(new Request(BASE + '/api/templates/interesting'))).json();
  const post = await (await handleApi(new Request(BASE + '/api/images', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ template_id: 'interesting', text: ["I don't", "it's \"fine\""] }) }))).json();
  const back = core.decodeText(decodeURIComponent(core.encodeText("y'all can't")));
  const legacy = core.decodeText("say_''hi''"); // memegen's '' for " still works in old links
  const ok = !ex.example.url.includes("'") && ex.example.url.includes('%27') && !post.url.includes("'") && back === "y'all can't" && legacy === 'say "hi"';
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} apostrophes encoded as %27 (${post.url.split('/').slice(-2).join('/')})`);
}
await call("/api/images/interesting/I_don't/old_links_still_work.jpg");

// first render includes font + image downloads, second shows render cost
await call('/api/images/drake/writing_code/asking_claude_to_write_code_but_it_is_a_really_long_line_that_should_wrap.jpg', { save: 'drake-long.jpg' });
await call('/api/images/drake/writing_code/asking_claude_to_write_code_but_it_is_a_really_long_line_that_should_wrap.jpg');
await call('/api/images/ds/tabs/spaces/me.jpg', { save: 'ds.jpg' });
await call('/api/images/pigeon/me/a_bug/is_this_a_feature~q.jpg?font=template', { save: 'pigeon-template-font.jpg' });
await call('/api/images/woman-yelling-at-cat/when_the_build~nfails/it_worked_on_my_machine.jpg', { save: 'imgflip.jpg' });
await call('/api/images/don-draper-whiteboard/zażółć_gęślą_jaźń/привет_мир.jpg?font=oswald&color=yellow,black', { save: 'unicode.jpg' });
await call('/api/images/drake/emoji_🔥_work/shipping_on_friday.jpg', { save: 'emoji.jpg' });
await call('/api/images/drake/thumbs_up_👍🏻/keycap_1️⃣.jpg', { save: 'emoji-modifiers.jpg' });
await call('/api/images/drake/i_am_italic/so--called_100~p_mock.jpg?case=mock&italic=true&width=400', { save: 'options.jpg' });
await call('/api/images/drake.jpg', { save: 'blank.jpg' });
await call('/api/images/drake/writing_tests/shipping_on_friday.jpg', { save: 'drake.jpg' });
await call('/api/images/ds/tabs/spaces/me.jpeg?width=300', { save: 'ds-300.jpg' });
await call('/api/images/custom/top_text/bottom_text.jpg?background=https://api.memegen.link/images/ds.jpg', { save: 'custom.jpg' });
// PNG template (decoded and re-encoded as a JPEG), and a GIF background as a JPEG (its first frame)
await call('/api/images/anakin-padme-4-panel/going_to_ship_it/on_friday~q/on_friday~q~q.jpg', { save: 'png-template.jpg' });
await call('/api/images/custom/first_frame.jpg?background=https://raw.githubusercontent.com/jacebrowning/memegen/main/templates/patrick/default.gif', { save: 'gif-first-frame.jpg' });
// GIFs: animated template, still template (text reveal), custom GIF background, size cap
await call('/api/images/fine/_/this_is_fine.gif', { save: 'fine.gif' });
await call('/api/images/oprah/you_get_a_gif/everybody_gets_a_gif.gif?width=300', { save: 'oprah-300.gif' });
await call('/api/images/drake/writing_tests/shipping_on_friday.gif', { save: 'drake-reveal.gif' });
await call('/api/images/custom/when_the_gif/loads.gif?background=https://raw.githubusercontent.com/jacebrowning/memegen/main/templates/patrick/default.gif', { save: 'custom.gif' });
await call('/api/images/bongo/big_bongo.gif?width=2000', { save: 'bongo-capped.gif' });
await call('/api/templates/fine');
await call('/api/images', { method: 'POST', body: { template_id: 'fine', text: ['', 'this is fine'] }, expect: 201 });
await call('/api/images/drake/a/b.webp', { expect: 301 });
await call('/api/images/drake/old/png_links.png?width=300', { expect: 301 });
await call('/api/images', { method: 'POST', body: { template_id: 'drake', text: ['a'], extension: 'bmp' }, expect: 422 });
await call('/api/images', { method: 'POST', body: { template_id: 'drake', text: ['a'], extension: 'png' }, expect: 201 });
await call('/api/images/drake/a/b.jpg?font=papyrus', { expect: 422 });
await call('/api/images/drake/a/b.jpg?color=notacolor', { expect: 422 });
await call('/api/images/nope/a.jpg', { expect: 404 });
await call('/api/images/custom/a.jpg', { expect: 400 });
await call('/api/images', { method: 'POST', body: { template_id: 'drake', text: ['top?', 'bottom & more'], font: 'arial' }, expect: 201 });
await call('/api/images', { method: 'POST', body: null, expect: 400 });
await call('/api/images', { method: 'POST', body: { template_id: 'drake', text: 'one string' }, expect: 422 });
await call('/notapi', { expect: 404 }).catch(() => {});

console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
