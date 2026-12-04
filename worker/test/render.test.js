// Runs the API handler directly in Node (no server, no wrangler):
//   NODE_USE_ENV_PROXY=1 node test/render.test.js [outdir]
// Writes rendered images to outdir and checks status codes.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { initWasm } from '@resvg/resvg-wasm';
import { init as initJpeg } from '@jsquash/jpeg/encode.js';
import { handleApi } from '../src/api.js';
import { fontStack } from '../src/fonts.js';
import core from '../../core.js';

const wasm = (p) => readFileSync(fileURLToPath(import.meta.resolve(p)));
await initWasm(wasm('@resvg/resvg-wasm/index_bg.wasm'));
initJpeg(await WebAssembly.compile(wasm('@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm')));

// emoji fall back to Noto Emoji: real outline paths, not the .notdef box
{
  const stack = await fontStack('impact', 400, 'hi 🔥', fetch);
  const d = stack.path('hi 🔥', 0, 0, 100);
  const fam = stack.path('👨‍👩‍👧', 0, 0, 100); // ZWJ sequence: parts, but drawn
  const ok = d.length > 200 && fam.length > 200;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} emoji fallback outline (${d.length} + ${fam.length} chars)`);
}

const out = process.argv[2] || 'test-out';
mkdirSync(out, { recursive: true });
const BASE = 'https://memes.example';
let failed = 0;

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
await call('/api/images/drake/writing_code/asking_claude_to_write_code_but_it_is_a_really_long_line_that_should_wrap.png', { save: 'drake.png' });
await call('/api/images/drake/writing_code/asking_claude_to_write_code_but_it_is_a_really_long_line_that_should_wrap.png');
await call('/api/images/ds/tabs/spaces/me.png', { save: 'ds.png' });
await call('/api/images/pigeon/me/a_bug/is_this_a_feature~q.png?font=template', { save: 'pigeon-template-font.png' });
await call('/api/images/woman-yelling-at-cat/when_the_build~nfails/it_worked_on_my_machine.png', { save: 'imgflip.png' });
await call('/api/images/don-draper-whiteboard/zażółć_gęślą_jaźń/привет_мир.png?font=oswald&color=yellow,black', { save: 'unicode.png' });
await call('/api/images/drake/emoji_🔥_work/shipping_on_friday.png', { save: 'emoji.png' });
await call('/api/images/drake/thumbs_up_👍🏻/keycap_1️⃣.png', { save: 'emoji-modifiers.png' });
await call('/api/images/drake/i_am_italic/so--called_100~p_mock.png?case=mock&italic=true&width=400', { save: 'options.png' });
await call('/api/images/drake.png', { save: 'blank.png' });
await call('/api/images/drake/writing_tests/shipping_on_friday.jpg', { save: 'drake.jpg' });
await call('/api/images/ds/tabs/spaces/me.jpeg?width=300', { save: 'ds-300.jpg' });
await call('/api/images/custom/top_text/bottom_text.png?background=https://api.memegen.link/images/ds.jpg', { save: 'custom.png' });
// GIFs: animated template, still template (text reveal), custom GIF background, size cap
await call('/api/images/fine/_/this_is_fine.gif', { save: 'fine.gif' });
await call('/api/images/oprah/you_get_a_gif/everybody_gets_a_gif.gif?width=300', { save: 'oprah-300.gif' });
await call('/api/images/drake/writing_tests/shipping_on_friday.gif', { save: 'drake-reveal.gif' });
await call('/api/images/custom/when_the_gif/loads.gif?background=https://raw.githubusercontent.com/jacebrowning/memegen/main/templates/patrick/default.gif', { save: 'custom.gif' });
await call('/api/images/bongo/big_bongo.gif?width=2000', { save: 'bongo-capped.gif' });
await call('/api/templates/fine');
await call('/api/images', { method: 'POST', body: { template_id: 'fine', text: ['', 'this is fine'] }, expect: 201 });
await call('/api/images/drake/a/b.webp', { expect: 302 });
await call('/api/images', { method: 'POST', body: { template_id: 'drake', text: ['a'], extension: 'bmp' }, expect: 422 });
await call('/api/images/drake/a/b.png?font=papyrus', { expect: 422 });
await call('/api/images/drake/a/b.png?color=notacolor', { expect: 422 });
await call('/api/images/nope/a.png', { expect: 404 });
await call('/api/images/custom/a.png', { expect: 400 });
await call('/api/images', { method: 'POST', body: { template_id: 'drake', text: ['top?', 'bottom & more'], font: 'arial' }, expect: 201 });
await call('/api/images', { method: 'POST', body: null, expect: 400 });
await call('/api/images', { method: 'POST', body: { template_id: 'drake', text: 'one string' }, expect: 422 });
await call('/notapi', { expect: 404 }).catch(() => {});

console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
