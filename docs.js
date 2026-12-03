'use strict';
// API docs: real host in the examples, code tabs and copy buttons, the sidebar,
// and the playground (drawn instantly in the browser, then replaced by the
// real image from the API).

const $ = (s) => document.querySelector(s);
const apiRoot = new URL('api/', location.href).href;
let templates = [];

/* ------------------------------------------------------------ page chrome */

for (const box of document.querySelectorAll('[data-tabs]')) {
  const buttons = [...box.querySelectorAll('.bar button')];
  const panes = [...box.querySelectorAll('pre')];
  buttons.forEach((b, i) => {
    b.onclick = () => {
      buttons.forEach((x, j) => x.classList.toggle('on', i === j));
      panes.forEach((p, j) => { p.hidden = i !== j; });
    };
  });
}

// a Copy button in each code block's title bar (or on the block itself), copying what's showing
for (const box of document.querySelectorAll('.code, pre.url')) {
  const b = document.createElement('button');
  b.className = 'copy';
  b.textContent = 'Copy';
  b.onclick = async () => {
    const pre = box.matches('pre') ? box : box.querySelector('pre:not([hidden])');
    try { await navigator.clipboard.writeText(pre.querySelector('code').textContent); b.textContent = 'Copied'; } catch { b.textContent = 'Ctrl+C'; }
    setTimeout(() => { b.textContent = 'Copy'; }, 1200);
  };
  (box.querySelector('.bar') || box).append(b);
}

/* ------------------------------------------------------ random example memes */

// [template, text 1, text 2, …]. The quick start and the playground each show a
// different one on every load. Apostrophes are ’ so the links stay valid in the snippets.
const MEMES = [
  ['this-is-where-i-d-put-my-trophy-if-i-had-one', 'this is where i would put my domain for this project', 'if i had one'],
  ['uno-draw-25-cards', 'buy a custom domain', 'ME'],
  ['trade-offer', 'a funny meme', 'SHOUT-OUT ON THE HOME PAGE', 'email me\nfm@thefilip.com'],
  ['woman-yelling-at-cat', 'your app is slop', 'you dont have to use it'],
  ['cmm', 'the solaris IV generation looks way better then the old ones'],
  ['squidward-window', 'PEOPLE IN THE EU', 'everyone else when ai'],
  ['spongebob', 'cars are better then public transit'],
  ['sad-pablo-escobar', 'waiting for my d4kc to arrive'],
  ['pooh', 'flashlight', 'enthusiast flashlight with a million options'],
  ['drake', 'writing tests', 'shipping on friday'],
  ['db', 'a new framework', 'me', 'the project i started yesterday'],
  ['pigeon', 'junior dev', 'a console.log', 'is this observability?'],
  ['fine', 'prod is down', 'this is fine'],
  ['cmm', 'the bug is in your code, not the compiler'],
  ['gru', 'push straight to main', 'skip the tests', 'the build breaks', 'the build breaks'],
  ['buzz', 'javascript frameworks', 'javascript frameworks everywhere'],
  ['both', 'tabs or spaces?', 'why not both?'],
  ['ds', 'fix the bug', 'rewrite it in rust', 'senior dev'],
  ['exit', 'finishing the project', 'starting a new side project', 'me'],
  ['astronaut', 'wait, AI is just if-else?', 'always has been', 'me', 'senior dev'],
  ['woman-cat', 'PM: why isn’t it done yet', 'me: you changed the specs an hour ago'],
  ['stonks', 'delete the untested code', 'stonks'],
  ['rollsafe', 'can’t have bugs', 'if you never ship'],
  ['success', 'it compiled', 'on the first try'],
  ['fry', 'not sure if feature', 'or bug'],
  ['aag', 'worked yesterday, broken today, nobody touched it', 'aliens'],
  ['mordor', 'one does not simply', 'exit vim'],
  ['panik-kalm-panik', 'prod is down', 'it’s just staging', 'you’re on prod'],
  ['gb', 'print', 'console.log', 'debugger', 'deleting the code'],
  ['spiderman', 'frontend blaming backend', 'backend blaming frontend'],
  ['interesting', 'i don’t always test my code', 'but when i do, i do it in production'],
  ['kermit', 'you could write a test for that', 'but that’s none of my business'],
  ['pooh', 'bug', 'undocumented feature'],
  ['handshake', 'frontend devs', 'backend devs', 'blaming the cache'],
  ['disastergirl', 'force pushed to main', 'just as i planned'],
  ['afraid', 'i never learned what kubernetes does', 'and at this point i’m too afraid to ask'],
  ['morpheus', 'what if i told you', 'the bug was a missing semicolon'],
  ['noidea', 'i have no idea', 'what this regex does'],
  ['cheems', 'it’s a one line change', 'nothing will break'],
  ['touch', 'am i writing bad code?', 'no, it’s the compiler that’s wrong'],
  ['right', 'tech lead', 'intern', 'we’ll rewrite it later', 'we’ll rewrite it later, right?', 'we’ll rewrite it later, right?'],
  ['reveal', 'mystery bug', 'let’s see who you really are', 'me, last week', 'i knew it'],
  ['success', 'it compiled 🎉', 'on the first try'],
  ['stonks', 'emoji support shipped 📈', 'stonks'],
  ['aag', 'the api renders emoji now', 'aliens 👽'],
  ['gb', 'print', 'console.log', 'debugger', '🔥 deleting the code 🔥'],
  ['pooh', 'plain text memes', 'emoji memes 💪'],
  ['fry', 'not sure if emoji', 'or tofu boxes 🤔'],
];

// memes about my other projects: these get a link to the project under the quick start image
const PROJECTS = [
  { name: 'TABOR', what: 'an iPhone Pokédex for Warsaw’s buses and trams', url: 'https://thefilip.com/tabor', memes: [
    ['gb', 'riding buses', 'looking at buses', 'remebering side numbers', 'collecting them using TABOR'],
    ['mother-ignoring-kid-drowning-in-a-pool', 'ME', 'A new sideproject', 'tabor', 'all my other stuff'],
    ['drake', 'catching pokémon', 'catching all 2,700 warsaw buses and trams'],
    ['pigeon', 'me', 'a solaris urbino IV', 'is this a legendary?'],
  ] },
  { name: 'ffmep', what: 'a free ffmpeg app for Mac, no flags needed', url: 'https://thefilip.com/projects/ffmep', memes: [
    ['drake', 'googling ffmpeg flags', 'dragging the file into ffmep'],
    ['both', 'HEIC to JPG or background removal?', 'why not both?'],
  ] },
  { name: 'Wattson', what: 'see where every watt of your MacBook battery goes', url: 'https://thefilip.com/projects/wattson', memes: [
    ['fry', 'not sure if my battery is dying', 'or chrome is eating 40 watts'],
    ['pooh', 'battery percentage', 'where every single watt goes'],
  ] },
  { name: 'PlaneGuessr', what: 'name the plane from its side profile', url: 'https://planeguessr.com', memes: [
    ['same', 'A320', '737', 'people who aren’t avgeeks'],
    ['rollsafe', 'can’t lose at planeguessr', 'if every answer is a 737'],
  ] },
  { name: 'FunPlaneViewer', what: 'every plane your ADS-B feeder caught, in one history', url: 'https://thefilip.com/projects/funplaneviewer', memes: [
    ['exit', 'touching grass', 'scrolling through every plane my feeder caught', 'me'],
    ['woman-cat', 'my family: it’s 2 am, go to sleep', 'me: an A380 just flew over'],
  ] },
  { name: 'Block Blast 3DS', what: 'Block Blast as a free 3DS homebrew game', url: 'https://thefilip.com/projects/blockblast3ds', memes: [
    ['gru', 'port block blast to the 3DS', 'it actually runs', 'nobody owns a 3DS anymore', 'nobody owns a 3DS anymore'],
    ['cmm', 'a 3DS is a perfectly good phone for block blast'],
  ] },
  { name: 'SPaaS', what: 'Shitposting as a Service', url: 'https://getspaas.com', memes: [
    ['drake', 'hiring a social media manager', 'shitposting as a service'],
    ['stonks', 'the brand account posts unhinged memes', 'stonks'],
  ] },
];
for (const p of PROJECTS) for (const m of p.memes) MEMES.push(Object.assign(m, { project: p }));

const pick = Math.floor(Math.random() * MEMES.length);
const quickMeme = MEMES[pick];
const playMeme = MEMES[(pick + 1 + Math.floor(Math.random() * (MEMES.length - 1))) % MEMES.length];

// put the quick start's meme in its link, image and code snippets (the page ships with drake)
{
  const [id, ...text] = quickMeme;
  const segs = [id, ...text.map(MemeCore.encodeText)];
  const path = `${segs.join('/')}.${id === 'fine' ? 'gif' : 'jpg'}`;
  const shown = segs.map((s) => decodeURIComponent(s)); // ’ instead of %E2%80%99
  const oldPath = 'drake/writing_tests/shipping_on_friday.jpg';

  const code = $('pre.url code');
  while (code.lastChild !== code.querySelector('.origin')) code.lastChild.remove();
  code.insertAdjacentHTML('beforeend', '/<wbr>api/<wbr>images/<wbr>' + shown.map((s) => `<b>${s}</b>`).join('/<wbr>') + path.slice(path.lastIndexOf('.')));

  const link = $('.hello .pic');
  link.href = link.firstElementChild.src = 'api/images/' + path;
  link.firstElementChild.alt = `${id} meme: ${text.join(' / ')}`;

  const p = quickMeme.project;
  if (p) {
    const ad = $('.hello .ad');
    ad.href = p.url;
    ad.innerHTML = `<b>${p.name}</b> · ${p.what} →`;
    ad.hidden = false;
  }

  const walk = document.createTreeWalker($('.hello + .code'), NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) walk.currentNode.nodeValue = walk.currentNode.nodeValue.replace(oldPath, shown.join('/') + path.slice(path.lastIndexOf('.')));
}

// highlight the section you're reading in the sidebar (a scrolling bar on phones)
const side = document.querySelector('.side');
const sideLinks = [...side.querySelectorAll('a')];
const sections = sideLinks.map((a) => document.querySelector(a.getAttribute('href')));
let current = -1;
function markSection() {
  let cur = 0;
  sections.forEach((el, i) => { if (el.getBoundingClientRect().top < 120) cur = i; });
  if (cur === current) return;
  current = cur;
  sideLinks.forEach((a, i) => a.classList.toggle('on', i === cur));
  if (side.scrollWidth > side.clientWidth) side.scrollTo({ left: sideLinks[cur].offsetLeft - 20, behavior: 'smooth' });
}
addEventListener('scroll', markSection, { passive: true });
markSection();

/* ------------------------------------------------------------- playground */

// the fonts the API draws with (Impact and Arial are Anton and Arimo there)
const FAMILY = { impact: 'Anton', arial: 'Arimo', comic: '"Comic Neue"', times: '"Times New Roman", Tinos, serif', mono: '"Courier New", Cousine, monospace' };
const family = (f) => FAMILY[f] || (MemeCore.FONTS[f] || MemeCore.FONTS.impact).family;

const images = new Map();
function loadImage(t) {
  if (!images.has(t.id)) {
    images.set(t.id, new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      // imgflip ids don't say the extension; most are .jpg, the rest .png
      im.onerror = () => (t.src === 'imgflip' && /\.jpg$/.test(im.src) ? (im.src = t.img.replace(/\.jpg$/, '.png')) : reject());
      im.src = t.img;
    }));
  }
  return images.get(t.id);
}

function lineInputs(n) {
  const box = $('#bLines');
  const old = [...box.querySelectorAll('input')].map((i) => i.value);
  n = Math.min(Math.max(n, 1), 6);
  box.innerHTML = '';
  for (let i = 0; i < n; i++) {
    box.insertAdjacentHTML('beforeend', `<div style="margin-bottom:10px"><label>Text ${i + 1}</label><input data-line spellcheck="false"></div>`);
  }
  const inputs = box.querySelectorAll('input');
  inputs.forEach((el, i) => { el.value = old[i] ?? ''; });
  return inputs;
}

const lineValues = () => [...document.querySelectorAll('[data-line]')].map((i) => i.value);
const currentTemplate = () => templates.find((x) => x.id === $('#bTpl').value.trim());

function buildUrl() {
  const id = $('#bTpl').value.trim() || 'drake';
  const lines = lineValues().map(MemeCore.encodeText);
  while (lines.length && lines[lines.length - 1] === '_') lines.pop();
  const qs = new URLSearchParams();
  if ($('#bFont').value) qs.set('font', $('#bFont').value);
  if ($('#bColor').value.trim()) qs.set('color', $('#bColor').value.trim().replace(/#/g, ''));
  if ($('#bCase').value) qs.set('case', $('#bCase').value);
  const q = qs.toString();
  return `${apiRoot}images/${encodeURIComponent(id)}${lines.length ? '/' + lines.join('/') : ''}.${$('#bExt').value}${q ? '?' + q : ''}`;
}

// the same layout code as the editor and the API (core.js), on a canvas
function drawText(c, L) {
  const font = (size) => `${L.italic ? 'italic ' : ''}${L.weight} ${size}px ${family(L.font)}`;
  const { size, lines } = MemeCore.layoutText(L, (s) => { c.font = font(s); return (str) => c.measureText(str).width; });
  if (!lines.length) return;
  const { x, ys, lw } = MemeCore.lineLayout(L, size, lines.length);
  c.save();
  c.translate(L.x + L.w / 2, L.y + L.h / 2);
  c.rotate((L.rot * Math.PI) / 180);
  c.font = font(size);
  c.textAlign = L.align;
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.miterLimit = 2;
  if (lw > 0) {
    c.strokeStyle = L.stroke;
    c.lineWidth = lw;
    lines.forEach((ln, i) => c.strokeText(ln, x, ys[i]));
  }
  c.fillStyle = L.color;
  lines.forEach((ln, i) => c.fillText(ln, x, ys[i]));
  c.restore();
}

// v: the update() call this is for; a newer one wins, so a slow image or font
// can't draw an older preview over a newer one
async function drawPreview(t, v) {
  let im;
  try { im = await loadImage(t); } catch { return false; }
  const lines = lineValues();
  const fontPref = $('#bFont').value;
  const [fill, stroke] = $('#bColor').value.trim().replace(/#/g, '').split(',');
  const color = fill && MemeCore.parseColor(fill);
  const layers = MemeCore.templateTextLayers(t, im.naturalWidth, im.naturalHeight, fontPref, lines.length);
  const fonts = new Set(layers.map((L) => `${L.weight} 20px ${family(L.font)}`));
  await Promise.all([...fonts].map((f) => document.fonts.load(f).catch(() => {})));
  if (v !== version) return false;
  const canvas = $('#bCanvas');
  canvas.width = im.naturalWidth;
  canvas.height = im.naturalHeight;
  const c = canvas.getContext('2d');
  c.fillStyle = '#fff';
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.drawImage(im, 0, 0);
  layers.forEach((L, i) => {
    L.text = lines[i] || '';
    if (color) {
      L.color = color;
      L.stroke = (stroke && MemeCore.parseColor(stroke)) || (MemeCore.isLight(color) ? '#000000' : '#ffffff');
    }
    if ($('#bCase').value) L.transform = $('#bCase').value;
    drawText(c, L);
  });
  return true;
}

let pending, version = 0;
async function update() {
  const url = buildUrl();
  $('#bUrl').value = url;
  const v = ++version;
  const t = currentTemplate();
  $('#bTplName').textContent = t ? `· ${t.name}` : '';

  // half-typed id: wait for a real template instead of asking the API
  if (templates.length && !t) {
    clearTimeout(pending);
    $('#bState').textContent = 'type a template id or pick one from the list';
    return;
  }

  // instant: draw it here, and show that until the API's image arrives
  if (t && await drawPreview(t, v)) {
    $('#bCanvas').hidden = false;
    $('#bImg').hidden = true;
    $('#bState').textContent = 'preview';
  }

  clearTimeout(pending);
  pending = setTimeout(() => {
    const img = new Image();
    const t0 = performance.now();
    img.onload = () => {
      if (v !== version) return;
      $('#bImg').src = url;
      $('#bImg').hidden = false;
      $('#bCanvas').hidden = true;
      $('#bState').textContent = `from the API · ${Math.round(performance.now() - t0)} ms`;
    };
    img.onerror = () => { if (v === version) $('#bState').textContent = 'the API returned an error'; };
    img.src = url;
  }, 250);
}

function onTemplate() {
  const t = currentTemplate();
  if (t) {
    $('#bExt').value = MemeCore.defaultExt(t);
    const inputs = lineInputs(t.boxes && t.boxes.length ? t.boxes.length : t.lines || 2);
    inputs.forEach((el, i) => { el.placeholder = (t.ex && t.ex[i]) || ''; });
  }
  update();
}

document.addEventListener('input', (e) => {
  if (e.target.id === 'bTpl') onTemplate();
  else if (e.target.closest('.builder')) update();
});
$('#bCopy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('#bUrl').value);
    $('#bCopy').textContent = 'Copied';
  } catch {
    $('#bUrl').select();
    $('#bCopy').textContent = 'Ctrl+C';
  }
  setTimeout(() => { $('#bCopy').textContent = 'Copy'; }, 1200);
};

// start with a filled-in example
$('#bTpl').value = playMeme[0];
lineInputs(playMeme.length - 1).forEach((el, i) => { el.value = playMeme[i + 1]; });

fetch('templates.json')
  .then((r) => r.json())
  .then((list) => {
    templates = list;
    // the box takes ids (they go in the URL); the list shows names to find them by
    $('#tplList').innerHTML = list.map((x) => `<option value="${x.id}">${x.name.replace(/</g, '&lt;')} (${x.id})</option>`).join('');
    onTemplate(); // the template's format, box count and placeholders
  });

fetch(apiRoot, { headers: { accept: 'application/json' } })
  .then((r) => (r.ok && /json/.test(r.headers.get('content-type') || '') ? r.json() : Promise.reject()))
  .then(() => { for (const el of document.querySelectorAll('.origin')) el.textContent = location.origin; })
  .catch(() => { $('#noApi').hidden = false; });
