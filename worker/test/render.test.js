// Runs the API handler directly in Node (no server, no wrangler):
//   NODE_USE_ENV_PROXY=1 node test/render.test.js [outdir]
// Writes rendered images to outdir and checks status codes.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { handleApi } from '../src/api.js';
import { addFont, fontStack } from '../src/fonts.js';
import core from '../../core.js';

const out = process.argv[2] || 'test-out';
mkdirSync(out, { recursive: true });
const BASE = 'https://memes.example';
let failed = 0;

// the fonts the worker bundles (index.js)
for (const [id, sub] of [['anton', 'latin'], ['anton', 'latin-ext'], ['arimo', 'latin'], ['arimo', 'latin-ext']]) {
  const b = readFileSync(new URL(`../fonts/${id}-${sub}-400.ttf`, import.meta.url));
  addFont(id, 400, sub, b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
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
