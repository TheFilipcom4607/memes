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

// the example memes live in examples.js (shared with the gallery page)
const { MEMES } = MemeExamples;

const pick = Math.floor(Math.random() * MEMES.length);
const quickMeme = MEMES[pick];
const playMeme = MEMES[(pick + 1 + Math.floor(Math.random() * (MEMES.length - 1))) % MEMES.length];

// put the quick start's meme in its link, image and code snippets (the page ships with drake)
{
  const [id, ...text] = quickMeme;
  const segs = [id, ...text.map(MemeCore.encodeText)];
  const path = `${segs.join('/')}.${MemeExamples.ext(id)}`;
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
