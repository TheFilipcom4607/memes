'use strict';

/* ------------------------------------------------------------------ setup */

const API = 'https://api.memegen.link';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// shared with the API worker, see core.js
const { FONTS, toHex, isLight, fontFor } = MemeCore;

const settings = Object.assign(
  { tplFont: '', fmt: 'png', scale: '1', recent: [] },
  JSON.parse(localStorage.getItem('memes.settings') || '{}'),
);
// v2: '' (template default) replaced 'impact' as the default font choice
if (!settings.v) { if (settings.tplFont === 'impact') settings.tplFont = ''; settings.v = 2; }
const saveSettings = () => localStorage.setItem('memes.settings', JSON.stringify(settings));

let doc = null;            // { w, h, bg, layers: [] }  (bg: '' = transparent)
let sel = null;            // selected layer id
let tplId = null;          // template the doc came from
let templates = [];
const images = new Map();  // key -> HTMLImageElement
const hist = { stack: [], i: -1 };

const cv = $('#cv');
const ctx = cv.getContext('2d');
const stage = $('#stage');

let seq = 0;
const uid = () => 'L' + (++seq) + Math.random().toString(36).slice(2, 6);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const rad = (d) => (d * Math.PI) / 180;
const find = (id) => doc && doc.layers.find((l) => l.id === id);
const selLayer = () => find(sel);

/* ----------------------------------------------------------------- helpers */

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('err', err);
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2200);
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('load failed'));
    img.src = src;
  });
}

async function fileToImage(file) {
  if (file.type === 'image/gif') {
    const anim = await decodeAnim(new Uint8Array(await file.arrayBuffer()));
    if (anim) return anim;
  }
  return loadImage(URL.createObjectURL(file));
}

// any image URL; GIFs come back animated. Needs CORS, like loadImage.
async function loadAny(url) {
  let res;
  try { res = await fetch(url); } catch { return loadImage(url); }
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (MemeGif.isGif(bytes)) {
    const anim = await decodeAnim(bytes);
    if (anim) return anim;
  }
  return loadImage(URL.createObjectURL(new Blob([bytes])));
}

/* -------------------------------------------------------------------- GIFs */

// An animated image. Has naturalWidth/naturalHeight like an <img>, so the rest
// of the editor treats it as one; drawDoc asks it for the frame at a time.
// Decoded frames are big (w*h*4 bytes each), so a GIF that isn't in the
// document lets them go (unload) and decodes its bytes again when drawn.
class Anim {
  constructor(w, h, bytes, frames, delays) {
    this.naturalWidth = this.width = w;
    this.naturalHeight = this.height = h;
    this.bytes = bytes;
    this.frames = frames;
    this.loading = null;
    this.starts = [];
    let t = 0;
    for (const d of delays) { this.starts.push(t); t += d; }
    this.total = t;
  }
  indexAt(t) {
    t %= this.total;
    let lo = 0, hi = this.starts.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.starts[m] <= t) lo = m; else hi = m - 1; }
    return lo;
  }
  // null while unloaded (and starts loading)
  frameAt(t) {
    if (!this.frames) { this.load(); return null; }
    return this.frames[this.indexAt(t)];
  }
  load() {
    if (this.frames) return Promise.resolve();
    this.loading = this.loading || decodeFrames(this.bytes, this.width, this.height).then(({ bitmaps }) => {
      this.frames = bitmaps;
      this.loading = null;
      draw();
    });
    return this.loading;
  }
  unload() {
    if (!this.frames) return;
    for (const f of this.frames) f.close();
    this.frames = null;
  }
}

const GIF_MAX_FRAMES = 400, GIF_MAX_PIXELS = 30e6;

async function decodeFrames(bytes, w, h) {
  const bitmaps = [], delays = [];
  let cut = false;
  MemeGif.decode(bytes, (rgba, delay) => {
    // checked before keeping a frame, so we only report a cut when a frame was really left out
    if (bitmaps.length >= GIF_MAX_FRAMES || bitmaps.length * w * h >= GIF_MAX_PIXELS) { cut = true; return false; }
    bitmaps.push(createImageBitmap(new ImageData(new Uint8ClampedArray(rgba), w, h)));
    delays.push(delay);
    return true;
  });
  return { bitmaps: await Promise.all(bitmaps), delays, cut };
}

// GIF bytes -> Anim, or null if it has a single frame
async function decodeAnim(bytes) {
  let n = 0;
  MemeGif.decode(bytes, () => ++n < 2);
  if (n < 2) return null;
  const w = bytes[6] | (bytes[7] << 8), h = bytes[8] | (bytes[9] << 8);
  const { bitmaps, delays, cut } = await decodeFrames(bytes, w, h);
  if (cut) toast(`Long GIF: kept the first ${bitmaps.length} frames`);
  return new Anim(w, h, bytes, bitmaps, delays);
}

// only GIFs in the current document keep their frames (undo decodes others again)
function releaseAnims() {
  const used = new Set(doc ? doc.layers.map((L) => L.key) : []);
  for (const [k, img] of images) if (img instanceof Anim && !used.has(k)) img.unload();
}

const animStart = performance.now();
const animNow = () => performance.now() - animStart;
const animLayers = () => (doc ? doc.layers.filter((L) => L.type === 'image' && !L.hidden && images.get(L.key) instanceof Anim) : []);
const isAnimated = () => animLayers().length > 0;

// redraw whenever a visible GIF moves to its next frame
let animRaf = 0, animSig = '';
function animTick() {
  animRaf = 0;
  const list = animLayers();
  if (!list.length) return;
  const t = animNow();
  const s = list.map((L) => images.get(L.key).indexAt(t)).join();
  if (s !== animSig) { animSig = s; drawNow(); }
  animRaf = requestAnimationFrame(animTick);
}
function startAnim() {
  if (!animRaf && isAnimated()) animRaf = requestAnimationFrame(animTick);
}

function storeImage(img) {
  const key = 'img:' + uid();
  images.set(key, img);
  return key;
}

function isEditable(el) {
  return el && (el.tagName === 'TEXTAREA' || el.isContentEditable ||
    (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'range', 'color'].includes(el.type)) ||
    el.tagName === 'SELECT');
}

/* ------------------------------------------------------------------ layers */

function textLayer(o = {}) {
  return { ...MemeCore.TEXT_DEFAULTS, ...o, id: uid() };
}

function imageLayer(key, x, y, w, h, o = {}) {
  return { id: uid(), type: 'image', key, x, y, w, h, rot: 0, flipX: false, flipY: false, opacity: 1, hidden: false, lock: false, ...o };
}

function layerName(L) {
  if (L.type === 'image') return L.name || 'Image';
  const t = (L.text || '').replace(/\s+/g, ' ').trim();
  return t || (L.hint ? `(${L.hint})` : '(empty text)');
}

/* -------------------------------------------------------------- documents */

function setDoc(d, keepTpl = false) {
  doc = d;
  sel = null;
  if (!keepTpl) {
    tplId = null;
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }
  commit();
  refresh(true);
}

function docFromImage(img, name) {
  const key = storeImage(img);
  const w = img.naturalWidth, h = img.naturalHeight;
  setDoc({ w, h, bg: '#ffffff', layers: [imageLayer(key, 0, 0, w, h, { lock: true, name: name || 'Background' })] });
  setTab('text');
}

function blankDoc() {
  setDoc({ w: 800, h: 800, bg: '#ffffff', layers: [] });
}

async function openTemplate(t) {
  let img;
  if (t.anim) {
    toast('Loading GIF…');
    try { img = await loadAny(t.anim); } catch { /* fall back to the still image */ }
    $('#toast').classList.remove('show');
  }
  if (!img) try {
    img = await loadImage(t.img);
  } catch {
    // imgflip ids don't tell us the extension; most are .jpg, the rest .png
    const alt = t.src === 'imgflip' && t.img.replace(/\.jpg$/, '.png');
    try {
      if (!alt || alt === t.img) throw new Error();
      img = await loadImage(alt);
      t.img = alt;
    } catch {
      toast("Couldn't load the template image", true);
      return;
    }
  }
  const key = 'tpl:' + t.id;
  images.set(key, img);
  const w = img.naturalWidth, h = img.naturalHeight;
  const layers = [imageLayer(key, 0, 0, w, h, { lock: true, name: t.name })];
  for (const o of MemeCore.templateTextLayers(t, w, h, settings.tplFont)) layers.push(textLayer(o));
  tplId = t.id;
  history.replaceState(null, '', '#' + t.id);
  settings.recent = [t.id, ...settings.recent.filter((x) => x !== t.id)].slice(0, 8);
  saveSettings();
  setDoc({ w, h, bg: '#ffffff', layers }, true);
  renderTemplates();
  setTab('text');
  const first = $('#lines textarea');
  if (first && !isMobile()) first.focus();
}

/* ----------------------------------------------------------------- history */

function snapshot() { return JSON.stringify({ doc, tplId }); }

function commit() {
  if (!doc) return;
  releaseAnims();
  const s = snapshot();
  if (hist.stack[hist.i] === s) return;
  hist.stack.length = hist.i + 1;
  hist.stack.push(s);
  if (hist.stack.length > 150) hist.stack.shift();
  hist.i = hist.stack.length - 1;
  updateButtons();
}
const commitSoon = debounce(commit, 400);

function restore() {
  const s = JSON.parse(hist.stack[hist.i]);
  doc = s.doc;
  tplId = s.tplId;
  if (!find(sel)) sel = null;
  releaseAnims();
  refresh(true);
}
function undo() { commit(); if (hist.i > 0) { hist.i--; restore(); } }
function redo() { if (hist.i < hist.stack.length - 1) { hist.i++; restore(); } }

function updateButtons() {
  $('#bUndo').disabled = hist.i <= 0;
  $('#bRedo').disabled = hist.i >= hist.stack.length - 1;
  const has = !!doc;
  for (const id of ['#bAddText', '#bAddImg', '#bDownload', '#bCopy', '#bShare', '#bLink', '#bAddText2']) $(id).disabled = !has;
  for (const b of $$('#tabs button')) b.disabled = !has && b.dataset.tab !== 'templates';
}

/* ------------------------------------------------------------- text layout */

const layoutCache = new Map();
const lastSize = new Map(); // layer id -> computed font size (for the panel)

function fontStr(L, size) {
  const f = FONTS[L.font] || FONTS.impact;
  return `${L.italic ? 'italic ' : ''}${L.weight} ${size}px ${f.family}`;
}

function layoutText(c, L) {
  const measureAt = (size) => {
    c.font = fontStr(L, size);
    return (str) => c.measureText(str).width;
  };
  const r = MemeCore.layoutText(L, measureAt, layoutCache);
  lastSize.set(L.id, r.size);
  return r;
}

/* --------------------------------------------------------------- rendering */

function drawTextLayer(c, L, ghost) {
  if (L.fillOn) {
    c.fillStyle = L.fill;
    c.fillRect(-L.w / 2, -L.h / 2, L.w, L.h);
  }
  let { size, lines } = layoutText(c, L);
  if (!lines.length) {
    if (!ghost || !L.hint) return;
    // show the template's example text faintly while editing (never exported)
    const tmp = layoutText(c, { ...L, text: L.hint });
    size = tmp.size; lines = tmp.lines;
    c.globalAlpha *= 0.3;
  }
  const { x, ys, lw } = MemeCore.lineLayout(L, size, lines.length);
  c.font = fontStr(L, size);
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
}

// draws the document in doc coordinates
function drawDoc(c, d, ghost, time = animNow()) {
  if (d.bg) {
    c.fillStyle = d.bg;
    c.fillRect(0, 0, d.w, d.h);
  }
  for (const L of d.layers) {
    if (L.hidden) continue;
    c.save();
    c.translate(L.x + L.w / 2, L.y + L.h / 2);
    c.rotate(rad(L.rot));
    if (L.type === 'image') {
      const img = images.get(L.key);
      const src = img instanceof Anim ? img.frameAt(time) : img;
      if (src) {
        c.globalAlpha = L.opacity;
        c.scale(L.flipX ? -1 : 1, L.flipY ? -1 : 1);
        c.drawImage(src, -L.w / 2, -L.h / 2, L.w, L.h);
      }
    } else {
      drawTextLayer(c, L, ghost);
    }
    c.restore();
  }
}

let view = { s: 1, ox: 0, oy: 0, dpr: 1 };
let guides = { x: false, y: false };
let checker = null;

function getChecker() {
  if (checker) return checker;
  const p = document.createElement('canvas');
  p.width = p.height = 16;
  const x = p.getContext('2d');
  x.fillStyle = '#2a2c30'; x.fillRect(0, 0, 16, 16);
  x.fillStyle = '#1f2124'; x.fillRect(0, 0, 8, 8); x.fillRect(8, 8, 8, 8);
  checker = ctx.createPattern(p, 'repeat');
  return checker;
}

function fitView() {
  const r = stage.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  if (!doc) return;
  const m = innerWidth <= 900 ? 14 : 36; // phones: every pixel goes to the image
  const s = Math.min((r.width - m * 2) / doc.w, (r.height - m * 2) / doc.h, 2);
  view = { s, ox: (r.width - doc.w * s) / 2, oy: (r.height - doc.h * s) / 2, dpr };
}

let rafPending = false;
function draw() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; drawNow(); });
}

function drawNow() {
  fitView();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (!doc) return;
  const { s, ox, oy, dpr } = view;
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
  ctx.imageSmoothingQuality = 'high';

  if (!doc.bg) {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, dpr * ox, dpr * oy);
    ctx.fillStyle = getChecker();
    ctx.fillRect(0, 0, doc.w * s, doc.h * s);
    ctx.restore();
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, doc.w, doc.h);
  ctx.clip();
  drawDoc(ctx, doc, true);
  ctx.restore();
  drawUI();
  const L = selLayer();
  const sz = L && L.auto && $('#props [data-k=size]');
  if (sz) sz.value = fmtNum(lastSize.get(L.id) || L.size);
}

// handle sizes in screen px; bigger for fingers
let touchMode = matchMedia('(pointer: coarse)').matches;
const handleSize = () => (touchMode ? 6 : 5);
const handleHit = () => (touchMode ? 20 : 9);
const rotOff = () => (touchMode ? 34 : 22);

function drawUI() {
  const k = 1 / view.s;
  ctx.lineWidth = k;

  // faint outlines for text boxes so you can see where text goes
  for (const L of doc.layers) {
    if (L.hidden || L.type !== 'text' || L.id === sel) continue;
    withLayer(L, () => {
      ctx.setLineDash([4 * k, 4 * k]);
      ctx.strokeStyle = 'rgba(0,0,0,.5)';
      ctx.strokeRect(-L.w / 2, -L.h / 2, L.w, L.h);
      ctx.lineDashOffset = 4 * k;
      ctx.strokeStyle = 'rgba(255,255,255,.55)';
      ctx.strokeRect(-L.w / 2, -L.h / 2, L.w, L.h);
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
    });
  }

  ctx.strokeStyle = '#4a8cff';
  if (guides.x) { ctx.beginPath(); ctx.moveTo(doc.w / 2, -9999); ctx.lineTo(doc.w / 2, 9999); ctx.stroke(); }
  if (guides.y) { ctx.beginPath(); ctx.moveTo(-9999, doc.h / 2); ctx.lineTo(9999, doc.h / 2); ctx.stroke(); }

  const L = selLayer();
  if (!L || L.hidden) return;
  withLayer(L, () => {
    ctx.strokeStyle = '#4a8cff';
    ctx.lineWidth = 1.5 * k;
    ctx.strokeRect(-L.w / 2, -L.h / 2, L.w, L.h);
    if (L.lock) return;
    const hs = handleSize() * k;
    const rp = rotHandlePos(L, k);
    ctx.beginPath(); ctx.moveTo(0, rp.y > 0 ? L.h / 2 : -L.h / 2); ctx.lineTo(0, rp.y); ctx.stroke();
    ctx.fillStyle = '#fff';
    for (const [hx, hy] of handleList(L)) {
      ctx.fillRect(hx * L.w / 2 - hs, hy * L.h / 2 - hs, hs * 2, hs * 2);
      ctx.strokeRect(hx * L.w / 2 - hs, hy * L.h / 2 - hs, hs * 2, hs * 2);
    }
    ctx.beginPath();
    ctx.arc(0, rp.y, hs * 1.1, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  });
}

function withLayer(L, fn) {
  ctx.save();
  ctx.translate(L.x + L.w / 2, L.y + L.h / 2);
  ctx.rotate(rad(L.rot));
  fn();
  ctx.restore();
}

// corners first, then edge midpoints; edge handles are skipped when the box is
// too small on screen to fit them without covering the box itself
function handleList(L) {
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const min = handleHit() * 3;
  const edges = [];
  if (!L || L.w * view.s > min) edges.push([0, -1], [0, 1]);
  if (!L || L.h * view.s > min) edges.push([1, 0], [-1, 0]);
  return [...corners, ...edges];
}

function rotHandlePos(L, k) {
  // put the rotate handle above the box, or below it if the box hugs the top edge
  const off = rotOff() * k;
  const topY = L.y + L.h / 2 - (L.h / 2 + off) * Math.cos(rad(L.rot));
  return { x: 0, y: topY < -10 * k ? L.h / 2 + off : -L.h / 2 - off };
}

/* ------------------------------------------------------------------- export */

function renderExport(scale, fmt, time, c = document.createElement('canvas')) {
  c.width = Math.max(1, Math.round(doc.w * scale));
  c.height = Math.max(1, Math.round(doc.h * scale));
  const x = c.getContext('2d', { willReadFrequently: fmt === 'gif' });
  x.imageSmoothingQuality = 'high';
  if (!doc.bg && fmt === 'jpg') { x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); }
  x.scale(scale, scale);
  drawDoc(x, doc, false, time);
  return c;
}

// every frame of every visible GIF, merged into one timeline
async function renderGif(scale) {
  const anims = animLayers().map((L) => images.get(L.key));
  let times = [0], total = 0;
  if (anims.length) {
    total = Math.min(Math.max(...anims.map((a) => a.total)), 60000);
    const set = new Set([0]);
    for (const a of anims) {
      for (let base = 0; base < total; base += a.total) {
        for (const s of a.starts) if (base + s < total) set.add(Math.round((base + s) / 10) * 10);
      }
    }
    times = [...set].sort((a, b) => a - b).slice(0, 600);
  }
  const c = document.createElement('canvas');
  const W = Math.max(1, Math.round(doc.w * scale)), H = Math.max(1, Math.round(doc.h * scale));
  const enc = new MemeGif.Encoder(W, H, { transparent: !doc.bg });
  let shown = performance.now();
  for (let i = 0; i < times.length; i++) {
    renderExport(scale, 'gif', times[i] + 0.5, c);
    enc.addFrame(c.getContext('2d').getImageData(0, 0, W, H).data, (times[i + 1] ?? total) - times[i] || 100);
    if (performance.now() - shown > 150) {
      toast(`Making GIF… ${Math.round(((i + 1) / times.length) * 100)}%`);
      await new Promise((r) => setTimeout(r));
      shown = performance.now();
    }
  }
  return new Blob([enc.finish()], { type: 'image/gif' });
}

async function exportBlob(fmt) {
  // a GIF brought back by undo may still be decoding
  await Promise.all(animLayers().map((L) => images.get(L.key).load()));
  const scale = +$('#scale').value;
  return fmt === 'gif' ? renderGif(scale) : toBlob(renderExport(scale, fmt), fmt);
}

// auto-pick GIF when an animation shows up, and go back when it's gone
let fmtBefore = null, wasAnimated = false;
function syncFmt() {
  const a = isAnimated(), f = $('#fmt');
  if (a && !wasAnimated && f.value !== 'gif') { fmtBefore = f.value; f.value = 'gif'; }
  if (!a && wasAnimated && fmtBefore) { if (f.value === 'gif') f.value = fmtBefore; fmtBefore = null; }
  wasAnimated = a;
}

function toBlob(c, fmt) {
  const type = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }[fmt];
  return new Promise((res, rej) => {
    try { c.toBlob((b) => (b ? res(b) : rej(new Error('export failed'))), type, 0.92); } catch (e) { rej(e); }
  });
}

async function download() {
  if (!doc) return;
  commit();
  const fmt = $('#fmt').value;
  try {
    const blob = await exportBlob(fmt);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${tplId || 'meme'}-${Date.now().toString(36)}.${fmt}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) {
    toast('Export failed: ' + e.message, true);
  }
}

async function copyImage() {
  if (!doc) return;
  commit();
  if (isAnimated()) {
    // the clipboard only takes PNGs, which would lose the animation
    const f = $('#fmt');
    const prev = f.value;
    f.value = 'gif';
    await download();
    f.value = prev;
    toast("Downloaded the GIF instead (browsers can't copy GIFs)");
    return;
  }
  if (!navigator.clipboard || !window.ClipboardItem) {
    toast('Clipboard not available here (needs https or localhost). Use Download.', true);
    return;
  }
  try {
    const blob = toBlob(renderExport(+$('#scale').value, 'png'), 'png');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toast('Copied to clipboard');
  } catch (e) {
    toast('Copy failed: ' + e.message, true);
  }
}

/* ----------------------------------------------------------------- actions */

function addText(at) {
  if (!doc) return;
  const w = doc.w * 0.8, h = Math.max(40, doc.h * 0.18);
  const prev = [...doc.layers].reverse().find((l) => l.type === 'text');
  const style = prev ? pickStyle(prev) : {};
  const cx = at ? at.x : doc.w / 2, cy = at ? at.y : doc.h / 2;
  const L = textLayer({ ...style, x: cx - w / 2, y: cy - h / 2, w, h, fillOn: false, pad: 0 });
  doc.layers.push(L);
  sel = L.id;
  commit();
  refresh();
  setTab('text');
  focusLine(L.id);
}

const STYLE_KEYS = ['font', 'weight', 'italic', 'transform', 'auto', 'size', 'maxSize', 'lineH', 'color', 'stroke', 'outline', 'align', 'valign'];
function pickStyle(L) {
  const o = {};
  for (const k of STYLE_KEYS) o[k] = L[k];
  return o;
}

function addImageLayer(img, name) {
  if (!doc) return docFromImage(img, name);
  const key = storeImage(img);
  const s = Math.min((doc.w * 0.5) / img.naturalWidth, (doc.h * 0.5) / img.naturalHeight, 1);
  const w = img.naturalWidth * s, h = img.naturalHeight * s;
  const L = imageLayer(key, (doc.w - w) / 2, (doc.h - h) / 2, w, h, { name: name || 'Image' });
  doc.layers.push(L);
  sel = L.id;
  commit();
  refresh();
}

function removeLayer(id) {
  doc.layers = doc.layers.filter((l) => l.id !== id);
  if (sel === id) sel = null;
  commit();
  refresh();
}

function duplicateLayer(id) {
  const L = find(id);
  if (!L) return;
  const c = { ...JSON.parse(JSON.stringify(L)), id: uid(), x: L.x + 20, y: L.y + 20, lock: false };
  doc.layers.splice(doc.layers.indexOf(L) + 1, 0, c);
  sel = c.id;
  commit();
  refresh();
}

function moveLayer(id, dir) {
  const i = doc.layers.findIndex((l) => l.id === id);
  let j = dir === 'top' ? doc.layers.length - 1 : dir === 'bottom' ? 0 : i + dir;
  j = clamp(j, 0, doc.layers.length - 1);
  if (i === j) return;
  const [L] = doc.layers.splice(i, 1);
  doc.layers.splice(j, 0, L);
  commit();
  refresh();
}

function shiftAll(dx, dy) {
  for (const L of doc.layers) { L.x += dx; L.y += dy; }
}

function addBar(where) {
  const bh = Math.round(Math.max(60, doc.h * 0.22));
  const y = where === 'top' ? 0 : doc.h;
  if (where === 'top') shiftAll(0, bh);
  doc.h += bh;
  const pad = Math.round(doc.w * 0.04);
  const L = textLayer({
    x: 0, y, w: doc.w, h: bh, pad,
    font: 'arial', weight: 400, transform: 'none', outline: 0,
    color: '#000000', stroke: '#ffffff', fillOn: true, fill: '#ffffff', lineH: 1.2,
  });
  doc.layers.push(L);
  sel = L.id;
  commit();
  refresh();
  focusLine(L.id);
}

function addBorder(px) {
  if (!(px > 0)) return;
  shiftAll(px, px);
  doc.w += px * 2;
  doc.h += px * 2;
  commit();
  refresh();
}

function stackImage(img, where) {
  const key = storeImage(img);
  let L;
  if (where === 'below') {
    const h = Math.round(img.naturalHeight * (doc.w / img.naturalWidth));
    L = imageLayer(key, 0, doc.h, doc.w, h, { lock: true, name: 'Panel' });
    doc.h += h;
  } else {
    const w = Math.round(img.naturalWidth * (doc.h / img.naturalHeight));
    L = imageLayer(key, doc.w, 0, w, doc.h, { lock: true, name: 'Panel' });
    doc.w += w;
  }
  doc.layers.splice(firstTextIndex(), 0, L);
  commit();
  refresh();
}

function firstTextIndex() {
  // keep stacked panels under any text
  const i = doc.layers.findIndex((l) => l.type === 'text');
  return i < 0 ? doc.layers.length : i;
}

// generic "pick a file, then do something with the image"
let fileCb = null;
function pickFile(cb) {
  fileCb = cb;
  const f = $('#file');
  f.value = '';
  f.click();
}
$('#file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file || !fileCb) return;
  try {
    fileCb(await fileToImage(file), file.name.replace(/\.[^.]+$/, ''));
  } catch {
    toast("Couldn't read that image", true);
  }
});

/* ------------------------------------------------------------- pointer i/o */

function toDoc(e) {
  const r = cv.getBoundingClientRect();
  return { x: (e.clientX - r.left - view.ox) / view.s, y: (e.clientY - r.top - view.oy) / view.s };
}

function toLocal(L, p) {
  const cx = L.x + L.w / 2, cy = L.y + L.h / 2;
  const a = -rad(L.rot);
  const dx = p.x - cx, dy = p.y - cy;
  return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
}

function hitLayer(p) {
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const L = doc.layers[i];
    if (L.hidden || L.lock) continue;
    const q = toLocal(L, p);
    if (Math.abs(q.x) <= L.w / 2 && Math.abs(q.y) <= L.h / 2) return L;
  }
  return null;
}

function hitHandle(L, p) {
  if (!L || L.lock || L.hidden) return null;
  const k = 1 / view.s;
  const q = toLocal(L, p);
  const r = handleHit() * k;
  const rp = rotHandlePos(L, k);
  const list = handleList(L);
  for (let i = 0; i < 4; i++) {
    const [hx, hy] = list[i];
    if (Math.abs(q.x - hx * L.w / 2) <= r && Math.abs(q.y - hy * L.h / 2) <= r) return { kind: 'resize', hx, hy };
  }
  if (Math.hypot(q.x - rp.x, q.y - rp.y) <= r) return { kind: 'rotate' };
  for (let i = 4; i < list.length; i++) {
    const [hx, hy] = list[i];
    if (Math.abs(q.x - hx * L.w / 2) <= r && Math.abs(q.y - hy * L.h / 2) <= r) return { kind: 'resize', hx, hy };
  }
  return null;
}

function cursorFor(L, h) {
  if (!h) return 'move';
  if (h.kind === 'rotate') return 'grab';
  const ang = (Math.atan2(h.hy, h.hx) * 180) / Math.PI + L.rot;
  const n = ((Math.round(ang / 45) % 4) + 4) % 4;
  return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][n];
}

let drag = null;
const pointers = new Map(); // active pointers on the canvas (for pinch)
let lastTap = null;

function startPinch() {
  const L = selLayer();
  if (!L || L.lock) { drag = null; return; }
  const [a, b] = [...pointers.values()];
  drag = {
    kind: 'pinch', moved: false, L0: { ...L },
    d0: Math.hypot(b.x - a.x, b.y - a.y) || 1,
    a0: Math.atan2(b.y - a.y, b.x - a.x),
    m0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
  };
}

function updatePinch() {
  const L = selLayer();
  if (!L) return;
  const [a, b] = [...pointers.values()];
  const { L0, d0, a0, m0 } = drag;
  const s = Math.max(0.05, Math.hypot(b.x - a.x, b.y - a.y) / d0);
  let rot = L0.rot + ((Math.atan2(b.y - a.y, b.x - a.x) - a0) * 180) / Math.PI;
  if (Math.abs(rot - Math.round(rot / 90) * 90) < 4) rot = Math.round(rot / 90) * 90;
  const cx = L0.x + L0.w / 2 + ((a.x + b.x) / 2 - m0.x) / view.s;
  const cy = L0.y + L0.h / 2 + ((a.y + b.y) / 2 - m0.y) / view.s;
  L.w = Math.max(8, L0.w * s); L.h = Math.max(8, L0.h * s);
  L.x = cx - L.w / 2; L.y = cy - L.h / 2;
  L.rot = Math.round((((rot + 180) % 360 + 360) % 360 - 180) * 10) / 10;
  drag.moved = true;
  refreshLight();
}

function onDouble(p) {
  const L = hitLayer(p);
  if (L && L.type === 'text') { sel = L.id; refresh(); setTab('text'); focusLine(L.id, true); return; }
  if (!L && p.x >= 0 && p.y >= 0 && p.x <= doc.w && p.y <= doc.h) addText(p);
}

cv.addEventListener('pointerdown', (e) => {
  if (!doc || e.button !== 0) return;
  touchMode = e.pointerType !== 'mouse';
  document.activeElement?.blur?.();
  cv.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) { startPinch(); return; }
  if (pointers.size > 2) return;

  const p = toDoc(e);
  // touch has no dblclick, so detect double taps ourselves
  if (touchMode) {
    const now = performance.now();
    if (lastTap && now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
      lastTap = null;
      onDouble(p);
      return;
    }
    lastTap = { t: now, x: e.clientX, y: e.clientY };
  }

  let L = selLayer();
  const h = hitHandle(L, p);
  if (!h) {
    L = hitLayer(p);
    sel = L ? L.id : null;
    if (L && document.body.dataset.tab === 'templates') setTab('edit');
    refresh();
    if (!L) return;
  }
  drag = { kind: h ? h.kind : 'move', h, p0: p, L0: { ...L }, moved: false };
  if (drag.kind === 'resize') {
    // opposite corner/edge stays put
    const ax = -h.hx * L.w / 2, ay = -h.hy * L.h / 2;
    const a = rad(L.rot);
    drag.anchor = {
      x: L.x + L.w / 2 + ax * Math.cos(a) - ay * Math.sin(a),
      y: L.y + L.h / 2 + ax * Math.sin(a) + ay * Math.cos(a),
    };
  }
});

cv.addEventListener('pointermove', (e) => {
  if (!doc) return;
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (drag && drag.kind === 'pinch') { if (pointers.size >= 2) updatePinch(); return; }
  if (drag && drag.kind === 'pinch-done') return;
  const p = toDoc(e);
  if (!drag) {
    if (e.pointerType !== 'mouse') return;
    const L = selLayer();
    const h = hitHandle(L, p);
    cv.style.cursor = h ? cursorFor(L, h) : hitLayer(p) ? 'move' : 'default';
    return;
  }
  const L = selLayer();
  if (!L) return;
  const { L0, p0 } = drag;
  // ignore tiny finger jitter so a tap doesn't nudge things
  if (!drag.moved && touchMode && Math.hypot(p.x - p0.x, p.y - p0.y) * view.s < 4) return;
  drag.moved = true;
  guides = { x: false, y: false };

  if (drag.kind === 'move') {
    let x = L0.x + (p.x - p0.x), y = L0.y + (p.y - p0.y);
    if (!e.altKey) {
      const t = (touchMode ? 10 : 6) / view.s;
      if (Math.abs(x + L.w / 2 - doc.w / 2) < t) { x = doc.w / 2 - L.w / 2; guides.x = true; }
      if (Math.abs(y + L.h / 2 - doc.h / 2) < t) { y = doc.h / 2 - L.h / 2; guides.y = true; }
    }
    L.x = x; L.y = y;
  } else if (drag.kind === 'rotate') {
    const cx = L.x + L.w / 2, cy = L.y + L.h / 2;
    const below = rotHandlePos(L0, 1 / view.s).y > 0;
    let a = (Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI + (below ? -90 : 90);
    if (e.shiftKey) a = Math.round(a / 15) * 15;
    else if (!e.altKey && Math.abs(a - Math.round(a / 90) * 90) < 3) a = Math.round(a / 90) * 90;
    a = ((a + 180) % 360 + 360) % 360 - 180;
    L.rot = Math.round(a * 10) / 10;
  } else if (drag.kind === 'resize') {
    const { hx, hy } = drag.h;
    const a = rad(L0.rot);
    const dx = p.x - drag.anchor.x, dy = p.y - drag.anchor.y;
    const lx = dx * Math.cos(-a) - dy * Math.sin(-a);
    const ly = dx * Math.sin(-a) + dy * Math.cos(-a);
    let w = hx ? Math.max(8, lx * hx) : L0.w;
    let h = hy ? Math.max(8, ly * hy) : L0.h;
    const keep = (L.type === 'image') !== e.shiftKey; // images keep aspect by default
    if (keep && hx && hy) {
      const s = Math.max(w / L0.w, h / L0.h);
      w = L0.w * s; h = L0.h * s;
    }
    // new centre = anchor + half the new size in the dragged direction (rotated)
    const ox = hx * w / 2, oy = hy * h / 2;
    const cx = drag.anchor.x + ox * Math.cos(a) - oy * Math.sin(a);
    const cy = drag.anchor.y + ox * Math.sin(a) + oy * Math.cos(a);
    L.w = w; L.h = h;
    L.x = cx - w / 2; L.y = cy - h / 2;
  }
  refreshLight();
});

function endDrag(e) {
  pointers.delete(e.pointerId);
  if (!drag) return;
  // lifting one finger of a pinch ends it; don't turn the other finger into a drag
  if (drag.kind === 'pinch' && pointers.size > 0) {
    if (drag.moved) commit();
    drag = { kind: 'pinch-done' };
    return;
  }
  if (pointers.size > 0) return;
  const moved = drag.moved;
  drag = null;
  guides = { x: false, y: false };
  if (moved) {
    const L = selLayer();
    if (L) { L.x = Math.round(L.x * 10) / 10; L.y = Math.round(L.y * 10) / 10; L.w = Math.round(L.w * 10) / 10; L.h = Math.round(L.h * 10) / 10; }
    commit();
  }
  refresh();
}
cv.addEventListener('pointerup', endDrag);
cv.addEventListener('pointercancel', endDrag);

cv.addEventListener('dblclick', (e) => {
  if (!doc || touchMode) return;
  onDouble(toDoc(e));
});

/* ------------------------------------------------------------------ panels */

let sig = { lines: '', layers: '', props: '' };

function refresh(force = false) {
  updateButtons();
  syncFmt();
  startAnim();
  $('#empty').hidden = !!doc;
  $('#canvasWrap').hidden = !doc;
  draw();
  renderLines(force);
  renderLayers(force);
  renderProps(force);
  syncCanvasProps();
}

// cheap refresh used while dragging
function refreshLight() {
  draw();
  syncProps();
}

function renderLines(force) {
  const box = $('#lines');
  const texts = doc ? doc.layers.filter((l) => l.type === 'text') : [];
  const s = texts.map((l) => l.id).join(',');
  if (force || s !== sig.lines) {
    sig.lines = s;
    if (!texts.length) {
      box.innerHTML = `<p class="muted">${doc ? 'No text boxes. Double-click the image or press T.' : 'Open a template or image first.'}</p>`;
    } else {
      box.innerHTML = texts.map((l, i) => `
        <div class="line" data-id="${l.id}">
          <b>${i + 1}</b>
          <textarea rows="1" spellcheck="true" placeholder="${escapeAttr(l.hint || 'Text')}"></textarea>
        </div>`).join('');
    }
  }
  for (const row of $$('.line', box)) {
    const L = find(row.dataset.id);
    if (!L) continue;
    const ta = $('textarea', row);
    if (document.activeElement !== ta && ta.value !== L.text) ta.value = L.text;
    autoGrow(ta);
    row.classList.toggle('on', L.id === sel);
  }
}

function autoGrow(ta) {
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight + 2, 160) + 'px';
}

function focusLine(id, selectAll) {
  const ta = $(`.line[data-id="${id}"] textarea`);
  if (!ta) return;
  ta.focus();
  if (selectAll) ta.select();
  else ta.setSelectionRange(ta.value.length, ta.value.length);
}

$('#lines').addEventListener('input', (e) => {
  const row = e.target.closest('.line');
  const L = row && find(row.dataset.id);
  if (!L) return;
  L.text = e.target.value;
  autoGrow(e.target);
  draw();
  renderLayers();
  commitSoon();
});
$('#lines').addEventListener('focusin', (e) => {
  const row = e.target.closest('.line');
  if (!row || sel === row.dataset.id) return;
  sel = row.dataset.id;
  draw();
  renderLayers();
  renderProps();
  for (const r of $$('.line')) r.classList.toggle('on', r.dataset.id === sel);
});

function escapeAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
const escapeHtml = escapeAttr;

const ICON = {
  eye: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z"/><circle cx="8" cy="8" r="2"/></svg>',
  eyeOff: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z"/><path d="M2 14L14 2"/></svg>',
  lock: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3" y="7" width="10" height="7" rx="1"/><path d="M5 7V5a3 3 0 016 0v2"/></svg>',
  unlock: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3" y="7" width="10" height="7" rx="1"/><path d="M5 7V5a3 3 0 015.8-1"/></svg>',
  up: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 10l4-4 4 4"/></svg>',
  down: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 6l4 4 4-4"/></svg>',
  x: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  // text alignment: lines; vertical alignment: bars against an edge
  alignLeft: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2.5 4h11M2.5 8h7M2.5 12h9"/></svg>',
  alignCenter: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2.5 4h11M4.5 8h7M3.5 12h9"/></svg>',
  alignRight: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2.5 4h11M6.5 8h7M4.5 12h9"/></svg>',
  alignTop: '<svg viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2.5 2.5h11"/><rect x="4.5" y="5" width="2.5" height="8" rx=".5" stroke="none"/><rect x="9" y="5" width="2.5" height="5" rx=".5" stroke="none"/></svg>',
  alignMiddle: '<svg viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2.5 8h11"/><rect x="4.5" y="3.5" width="2.5" height="9" rx=".5" stroke="none"/><rect x="9" y="5.5" width="2.5" height="5" rx=".5" stroke="none"/></svg>',
  alignBottom: '<svg viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2.5 13.5h11"/><rect x="4.5" y="3" width="2.5" height="8" rx=".5" stroke="none"/><rect x="9" y="6" width="2.5" height="5" rx=".5" stroke="none"/></svg>',
};

function renderLayers(force) {
  const box = $('#layers');
  if (!doc) { box.innerHTML = '<p class="muted" style="margin:0">Nothing here yet.</p>'; sig.layers = ''; return; }
  const list = [...doc.layers].reverse();
  const s = list.map((l) => [l.id, l.hidden, l.lock, layerName(l)].join(':')).join('|') + '#' + sel;
  if (!force && s === sig.layers) return;
  sig.layers = s;
  box.innerHTML = list.map((l) => `
    <div class="layer${l.id === sel ? ' on' : ''}${l.hidden ? ' off' : ''}" data-id="${l.id}">
      <span class="kind">${l.type === 'text' ? 'T' : '▢'}</span>
      <span class="name" title="${escapeAttr(layerName(l))}">${escapeHtml(layerName(l))}</span>
      <span class="acts">
        <button data-a="up" title="Move up">${ICON.up}</button>
        <button data-a="down" title="Move down">${ICON.down}</button>
        <button data-a="hide" title="${l.hidden ? 'Show' : 'Hide'}">${l.hidden ? ICON.eyeOff : ICON.eye}</button>
        <button data-a="lock" class="${l.lock ? 'on' : ''}" title="${l.lock ? 'Unlock' : 'Lock (click-through)'}">${l.lock ? ICON.lock : ICON.unlock}</button>
        <button data-a="del" title="Delete">${ICON.x}</button>
      </span>
    </div>`).join('');
}

$('#layers').addEventListener('click', (e) => {
  const row = e.target.closest('.layer');
  if (!row) return;
  const id = row.dataset.id;
  const L = find(id);
  const a = e.target.closest('button')?.dataset.a;
  if (!a) { sel = id; refresh(); return; }
  if (a === 'up') moveLayer(id, 1);
  else if (a === 'down') moveLayer(id, -1);
  else if (a === 'del') removeLayer(id);
  else {
    if (a === 'hide') L.hidden = !L.hidden;
    if (a === 'lock') L.lock = !L.lock;
    commit();
    refresh();
  }
});

/* ------------------------------------------------------- selected layer UI */

function num(k, label, step = 1) {
  return `<label class="f"><span>${label}</span><input type="number" data-k="${k}" step="${step}"></label>`;
}
function seg(k, opts) {
  return `<div class="seg">${opts.map(([v, t, title]) => `<button data-set="${k}" data-v="${v}" title="${title}" aria-label="${title}">${t}</button>`).join('')}</div>`;
}

function propsHTML(L) {
  let h = '';
  if (L.type === 'text') {
    h += `
      <div class="grid2">
        <label class="f"><span>Font</span><select data-k="font">${Object.entries(FONTS).map(([k, f]) => `<option value="${k}">${f.label}</option>`).join('')}</select></label>
        <label class="f"><span>Weight</span><select data-k="weight" data-num>
          <option value="400">Regular</option><option value="600">Semibold</option><option value="700">Bold</option><option value="900">Black</option>
        </select></label>
      </div>
      <div class="grid2">
        <label class="f"><span>Case</span><select data-k="transform">
          <option value="upper">UPPERCASE</option><option value="none">As typed</option><option value="lower">lowercase</option><option value="mock">mOcKiNg</option>
        </select></label>
        <label class="f"><span>Size <label class="chk" style="display:inline-flex;margin-left:6px"><input type="checkbox" data-k="auto"> auto-fit</label></span><input type="number" data-k="size" min="4" step="1"></label>
      </div>
      <div class="grid3">
        <label class="f"><span>Text</span><input type="color" data-k="color"></label>
        <label class="f"><span>Outline</span><input type="color" data-k="stroke"></label>
        <label class="f"><span>Box fill</span><input type="color" data-k="fill"></label>
      </div>
      <div class="row">
        <span class="lbl">Outline width</span>
        <div class="rangeval grow"><input type="range" data-k="outline" min="0" max="20" step="0.5"><output data-o="outline"></output></div>
      </div>
      <div class="row">
        ${seg('align', [['left', ICON.alignLeft, 'Align left'], ['center', ICON.alignCenter, 'Align center'], ['right', ICON.alignRight, 'Align right']])}
        ${seg('valign', [['top', ICON.alignTop, 'Align top'], ['middle', ICON.alignMiddle, 'Align middle'], ['bottom', ICON.alignBottom, 'Align bottom']])}
      </div>
      <div class="row">
        <label class="chk"><input type="checkbox" data-k="italic"> italic</label>
        <label class="chk"><input type="checkbox" data-k="fillOn"> fill box</label>
      </div>
      <div class="grid2">
        ${num('lineH', 'Line height', 0.05)}
        ${num('pad', 'Padding', 1)}
      </div>
      <div class="row"><button data-do="styleAll" title="Copy this text style to every text box">Apply style to all text</button></div>
      <hr>`;
  } else {
    h += `
      <div class="row">
        <span class="lbl">Opacity</span>
        <div class="rangeval grow"><input type="range" data-k="opacity" min="0" max="1" step="0.01"><output data-o="opacity"></output></div>
      </div>
      <div class="row">
        <button data-do="flipX">Flip H</button>
        <button data-do="flipY">Flip V</button>
        <button data-do="aspect" title="Restore the image's original proportions">Fix aspect</button>
      </div>
      <div class="row">
        <button data-do="fitW" title="Stretch to canvas width, keep aspect">Fit width</button>
        <button data-do="fill" title="Cover the whole canvas">Fill canvas</button>
        <button data-do="toBack" title="Send to back and lock as background">Make background</button>
      </div>
      <hr>`;
  }
  h += `
    <div class="grid5">
      ${num('x', 'X')}${num('y', 'Y')}${num('w', 'W')}${num('h', 'H')}${num('rot', 'Rot°')}
    </div>
    <div class="row">
      <button data-do="dup" title="Ctrl+D">Duplicate</button>
      <button data-do="front">Front</button>
      <button data-do="back">Back</button>
      <button data-do="del" class="danger" title="Del">Delete</button>
    </div>`;
  return h;
}

function renderProps(force) {
  const L = selLayer();
  $('#propsWrap').hidden = !L;
  if (!L) {
    if (sig.props !== 'none') {
      sig.props = 'none';
      $('#propsTitle').textContent = 'Edit';
      $('#props').innerHTML = '<p class="muted" style="margin:0">Tap a text box or image to edit it.</p>';
    }
    return;
  }
  const s = L.id + L.type;
  if (force || s !== sig.props) {
    sig.props = s;
    $('#propsTitle').textContent = L.type === 'text' ? 'Text style' : 'Image';
    $('#props').innerHTML = propsHTML(L);
  }
  syncProps();
}

function fmtNum(v) {
  return Math.round(v * 100) / 100;
}

function syncProps() {
  const L = selLayer();
  if (!L) return;
  for (const el of $$('#props [data-k]')) {
    const k = el.dataset.k;
    if (el === document.activeElement && el.type !== 'checkbox') continue;
    if (el.type === 'checkbox') el.checked = !!L[k];
    else if (k === 'size' && L.auto) { el.value = fmtNum(lastSize.get(L.id) || L.size); el.disabled = true; }
    else if (el.type === 'number') { el.value = ['x', 'y', 'w', 'h'].includes(k) ? Math.round(L[k]) : fmtNum(L[k]); el.disabled = false; }
    else el.value = String(L[k]);
  }
  for (const o of $$('#props output')) o.textContent = fmtNum(L[o.dataset.o]);
  for (const b of $$('#props [data-set]')) b.classList.toggle('on', String(L[b.dataset.set]) === b.dataset.v);
}

function onPropInput(e, final) {
  const el = e.target.closest('[data-k]');
  const L = selLayer();
  if (!el || !L) return;
  const k = el.dataset.k;
  let v;
  if (el.type === 'checkbox') v = el.checked;
  else if (el.type === 'number' || el.type === 'range' || el.hasAttribute('data-num')) {
    v = parseFloat(el.value);
    if (!Number.isFinite(v)) return;
  } else v = el.value;
  if (k === 'w' || k === 'h') v = Math.max(1, v);
  if (k === 'font' && FONTS[v]) {
    // pick a sensible weight for the new font
    L.weight = FONTS[v].w;
  }
  if (k === 'auto' && !v) L.size = Math.round(lastSize.get(L.id) || L.size);
  if (k === 'fill') L.fillOn = true;
  L[k] = v;
  draw();
  renderLayers();
  syncProps();
  if (final) commit(); else commitSoon();
}
$('#props').addEventListener('input', (e) => onPropInput(e, false));
$('#props').addEventListener('change', (e) => onPropInput(e, true));

$('#props').addEventListener('click', (e) => {
  const L = selLayer();
  if (!L) return;
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.set) {
    L[b.dataset.set] = b.dataset.v;
    commit(); refresh(); return;
  }
  const img = L.type === 'image' && images.get(L.key);
  switch (b.dataset.do) {
    case 'dup': return duplicateLayer(L.id);
    case 'del': return removeLayer(L.id);
    case 'front': return moveLayer(L.id, 'top');
    case 'back': return moveLayer(L.id, 'bottom');
    case 'flipX': L.flipX = !L.flipX; break;
    case 'flipY': L.flipY = !L.flipY; break;
    case 'aspect': if (img) L.h = L.w * img.naturalHeight / img.naturalWidth; break;
    case 'fitW': if (img) { L.w = doc.w; L.h = doc.w * img.naturalHeight / img.naturalWidth; L.x = 0; L.y = (doc.h - L.h) / 2; L.rot = 0; } break;
    case 'fill': if (img) {
      const s = Math.max(doc.w / img.naturalWidth, doc.h / img.naturalHeight);
      L.w = img.naturalWidth * s; L.h = img.naturalHeight * s; L.x = (doc.w - L.w) / 2; L.y = (doc.h - L.h) / 2; L.rot = 0;
    } break;
    case 'toBack':
      doc.layers = [L, ...doc.layers.filter((l) => l !== L)];
      L.lock = true;
      break;
    case 'styleAll': {
      const st = pickStyle(L);
      for (const o of doc.layers) if (o.type === 'text' && o !== L) Object.assign(o, st);
      toast('Style applied to all text');
      break;
    }
    default: return;
  }
  commit();
  refresh();
});

/* ------------------------------------------------------------ canvas panel */

function syncCanvasProps() {
  if (!doc) return;
  const set = (id, v) => { const el = $(id); if (el !== document.activeElement) el.value = v; };
  set('#cw', Math.round(doc.w));
  set('#ch', Math.round(doc.h));
  $('#cbg').value = doc.bg || '#ffffff';
  $('#cbgNone').checked = !doc.bg;
}

$('#cw').addEventListener('change', (e) => { const v = +e.target.value; if (v > 0) { doc.w = v; commit(); refresh(); } });
$('#ch').addEventListener('change', (e) => { const v = +e.target.value; if (v > 0) { doc.h = v; commit(); refresh(); } });
$('#cbg').addEventListener('input', (e) => { doc.bg = e.target.value; draw(); commitSoon(); syncCanvasProps(); });
$('#cbgNone').addEventListener('change', (e) => { doc.bg = e.target.checked ? '' : $('#cbg').value; commit(); refresh(); });

$('#canvasProps').addEventListener('click', (e) => {
  const a = e.target.closest('button')?.dataset.act;
  if (!a || !doc) return;
  if (a === 'barTop') addBar('top');
  if (a === 'barBottom') addBar('bottom');
  if (a === 'border') addBorder(+$('#borderPx').value);
  if (a === 'stackBelow') pickFile((img) => stackImage(img, 'below'));
  if (a === 'stackRight') pickFile((img) => stackImage(img, 'right'));
});

$('#empty').addEventListener('click', (e) => {
  const a = e.target.closest('button')?.dataset.act;
  if (a === 'open') pickFile(docFromImage);
  if (a === 'blank') blankDoc();
});

/* --------------------------------------------------------------- templates */

function tileHTML(t) {
  return `<button class="tile${t.id === tplId ? ' on' : ''}" data-id="${t.id}" title="${escapeAttr(t.name)}">
    <img loading="lazy" src="${t.th || t.img + '?width=240'}" alt="" onerror="this.onerror=null;this.src='${t.img}'">${t.anim ? '<i class="badge">GIF</i>' : ''}
    <span>${escapeHtml(t.name)}</span>
  </button>`;
}

function renderTemplates() {
  const q = $('#q').value.trim().toLowerCase();
  const box = $('#tpls');
  let html = '';
  if (!templates.length) {
    box.innerHTML = '<p class="muted">Loading templates…</p>';
    return;
  }
  let list = templates;
  if (q) {
    const terms = q.split(/\s+/);
    list = templates.filter((t) => {
      const hay = (t.id + ' ' + t.name + ' ' + (t.kw || []).join(' ') + ' ' + (t.ex || []).join(' ') + (t.anim ? ' gif animated' : '')).toLowerCase();
      return terms.every((x) => hay.includes(x));
    });
    $('#tplCount').textContent = `${list.length} of ${templates.length}`;
  } else {
    $('#tplCount').textContent = `${templates.length} templates`;
    const recent = settings.recent.map((id) => templates.find((t) => t.id === id)).filter(Boolean);
    if (recent.length) html += `<div class="tgroup">Recent</div><div class="tgrid">${recent.map(tileHTML).join('')}</div><div class="tgroup">All</div>`;
  }
  html += list.length ? `<div class="tgrid">${list.map(tileHTML).join('')}</div>` : '<p class="muted">No matches.</p>';
  box.innerHTML = html;
}

$('#tpls').addEventListener('click', (e) => {
  const tile = e.target.closest('.tile');
  if (!tile) return;
  const t = templates.find((x) => x.id === tile.dataset.id);
  if (t) openTemplate(t);
});
$('#q').addEventListener('input', renderTemplates);
$('#q').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { const t = $('#tpls .tgrid:last-of-type .tile') || $('#tpls .tile'); t?.click(); }
  if (e.key === 'Escape') { e.target.value = ''; renderTemplates(); e.target.blur(); }
});

function setupTplFont() {
  const sel = $('#tplFont');
  sel.innerHTML = '<option value="">Default</option><option value="template">memegen\'s</option>' +
    Object.entries(FONTS).map(([k, f]) => `<option value="${k}">${f.label}</option>`).join('');
  sel.value = settings.tplFont;
  sel.addEventListener('change', () => { settings.tplFont = sel.value; saveSettings(); });
}

async function loadTemplates() {
  try {
    const r = await fetch('templates.json');
    if (!r.ok) throw new Error();
    templates = await r.json();
  } catch {
    // opened from file:// or templates.json missing: fall back to the live API (no box positions)
    try {
      const r = await fetch(API + '/templates');
      templates = (await r.json()).map((t) => ({ id: t.id, name: t.name, kw: t.keywords || [], img: t.blank, ex: t.example?.text || [], lines: t.lines, boxes: [] }));
    } catch {
      $('#tpls').innerHTML = '<p class="muted">Couldn\'t load templates. You can still open your own images.</p>';
      return;
    }
  }
  renderTemplates();
  const id = decodeURIComponent(location.hash.slice(1));
  const t = id && templates.find((x) => x.id === id);
  if (t) openTemplate(t);
}

/* ------------------------------------------------------- paste, drop, keys */

async function handleFiles(files) {
  const imgs = [...files].filter((f) => f.type.startsWith('image/'));
  if (!imgs.length) return false;
  for (const f of imgs) {
    try {
      const img = await fileToImage(f);
      const name = f.name && f.name !== 'image.png' ? f.name.replace(/\.[^.]+$/, '') : '';
      if (!doc) docFromImage(img, name); else addImageLayer(img, name);
    } catch {
      toast("Couldn't read that image", true);
    }
  }
  return true;
}

async function handleUrl(url) {
  try {
    const img = await loadAny(url);
    if (!doc) docFromImage(img); else addImageLayer(img);
  } catch {
    toast("That site doesn't allow loading its images. Save it and drop the file instead.", true);
  }
}

window.addEventListener('paste', async (e) => {
  const dt = e.clipboardData;
  if (!dt) return;
  const files = [...dt.items].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
  if (files.some((f) => f.type.startsWith('image/'))) {
    e.preventDefault();
    handleFiles(files);
    return;
  }
  // some sites and apps copy an image only as HTML (<img src>), with no file
  const html = !dt.getData('text/plain').trim() && dt.getData('text/html');
  const src = html && new DOMParser().parseFromString(html, 'text/html').querySelector('img')?.getAttribute('src');
  if (src && /^(https?:|data:image\/)/i.test(src)) { e.preventDefault(); handleUrl(src); return; }
  if (isEditable(e.target)) return;
  const text = dt.getData('text/plain').trim();
  if (/^https?:\/\/\S+$/i.test(text)) { e.preventDefault(); handleUrl(text); }
});

let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files') || e.dataTransfer?.types.includes('text/uri-list')) { dragDepth++; stage.classList.add('drop'); } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; stage.classList.remove('drop'); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  stage.classList.remove('drop');
  const dt = e.dataTransfer;
  if (await handleFiles(dt.files)) return;
  const url = (dt.getData('text/uri-list') || dt.getData('text/plain') || '').split('\n')[0].trim();
  if (/^https?:\/\//i.test(url)) handleUrl(url);
});

window.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && key === 'enter') { e.preventDefault(); copyImage(); return; }
  if (mod && key === 's') { e.preventDefault(); download(); return; }
  if (isEditable(e.target)) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  if (mod && key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && key === 'y') { e.preventDefault(); redo(); return; }
  if (mod && key === 'c') {
    if (!String(window.getSelection())) { e.preventDefault(); copyImage(); }
    return;
  }
  if (e.key === '/') { e.preventDefault(); $('#q').focus(); $('#q').select(); return; }
  if (!doc) return;
  const L = selLayer();
  if (mod && key === 'd') { e.preventDefault(); if (L) duplicateLayer(L.id); return; }
  if (mod || e.altKey) return;
  if (key === 't') { e.preventDefault(); addText(); return; }
  if (e.key === 'Escape') { sel = null; refresh(); return; }
  if (!L) return;
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeLayer(L.id); return; }
  if (e.key === 'Enter' && L.type === 'text') { e.preventDefault(); focusLine(L.id); return; }
  const step = e.shiftKey ? 10 : 1;
  const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
  if (d) {
    e.preventDefault();
    L.x += d[0]; L.y += d[1];
    refreshLight();
    commitSoon();
  }
});

/* ------------------------------------------------------------ mobile tabs */

const mobileMQ = matchMedia('(max-width: 900px)');
const isMobile = () => mobileMQ.matches;

// only affects layout on small screens (see style.css)
function setTab(t) {
  document.body.dataset.tab = t;
  for (const b of $$('#tabs button')) b.classList.toggle('on', b.dataset.tab === t);
}

$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  // tapping the open tab closes the panel for a bigger canvas
  setTab(document.body.dataset.tab === b.dataset.tab ? '' : b.dataset.tab);
});

/* ------------------------------------------------------------------- share */

async function share() {
  if (!doc) return;
  commit();
  try {
    const fmt = isAnimated() ? 'gif' : 'png';
    const blob = await exportBlob(fmt);
    const file = new File([blob], `${tplId || 'meme'}.${fmt}`, { type: blob.type });
    await navigator.share({ files: [file] });
  } catch (e) {
    if (e.name !== 'AbortError') toast('Share failed: ' + e.message, true);
  }
}

try {
  const probe = new File([new Blob()], 'x.png', { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [probe] }) && matchMedia('(pointer: coarse)').matches) $('#bShare').hidden = false;
} catch { /* no share support */ }
$('#bShare').onclick = share;

/* --------------------------------------------------------------- API link */

// when served by the Cloudflare worker, /api renders memes from a URL
let apiBase = null;
fetch('api', { headers: { accept: 'application/json' } })
  .then((r) => (r.ok && /json/.test(r.headers.get('content-type') || '') ? r.json() : null))
  .then((j) => {
    if (!j || !j.images) return;
    apiBase = new URL('api/', location.href).href;
    $('#bLink').hidden = false;
    updateButtons();
  })
  .catch(() => {});

function apiLink() {
  const texts = doc.layers.filter((l) => l.type === 'text');
  const segs = texts.map((l) => MemeCore.encodeText(l.text));
  while (segs.length && segs[segs.length - 1] === '_') segs.pop();
  const t = templates.find((x) => x.id === tplId);
  const ext = !t ? 'png' : t.anim && isAnimated() ? 'gif' : MemeCore.defaultExt({ img: t.img });
  let url = `${apiBase}images/${encodeURIComponent(tplId)}${segs.length ? '/' + segs.join('/') : ''}.${ext}`;
  // add ?font= when every box uses a font other than the template's default
  const fonts = new Set(texts.map((l) => l.font));
  const def = t ? (MemeCore.templateTextLayers(t, 1, 1, '')[0] || {}).font : 'impact';
  if (fonts.size === 1 && !fonts.has(def || 'impact')) url += '?font=' + [...fonts][0];
  return url;
}

async function copyLink() {
  if (!doc || !apiBase) return;
  if (!tplId) { toast('Links only work for templates, not your own images', true); return; }
  const url = apiLink();
  try {
    await navigator.clipboard.writeText(url);
    toast("Link copied (uses the template's default layout)");
  } catch {
    prompt('Image URL:', url);
  }
}
$('#bLink').onclick = copyLink;

/* -------------------------------------------------------------------- init */

$('#bBlank').onclick = blankDoc;
$('#bOpen').onclick = () => pickFile(docFromImage);
$('#bAddText').onclick = () => addText();
$('#bAddText2').onclick = () => addText();
$('#bAddImg').onclick = () => pickFile(addImageLayer);
$('#bUndo').onclick = undo;
$('#bRedo').onclick = redo;
$('#bDownload').onclick = download;
$('#bCopy').onclick = copyImage;

$('#fmt').value = settings.fmt;
$('#scale').value = settings.scale;
$('#fmt').onchange = (e) => {
  fmtBefore = null;
  if (e.target.value !== 'gif') { settings.fmt = e.target.value; saveSettings(); }
};
$('#scale').onchange = (e) => { settings.scale = e.target.value; saveSettings(); };

window.addEventListener('hashchange', () => {
  const id = decodeURIComponent(location.hash.slice(1));
  const t = id && id !== tplId && templates.find((x) => x.id === id);
  if (t) openTemplate(t);
});

new ResizeObserver(() => draw()).observe(stage);
document.fonts?.addEventListener?.('loadingdone', () => { layoutCache.clear(); draw(); });
// make sure canvas fonts are actually downloaded (canvas doesn't trigger loads reliably)
document.fonts?.ready.then(() => {
  const loads = [];
  for (const f of Object.values(FONTS)) for (const w of [400, 700, 900]) loads.push(document.fonts.load(`${w} 40px ${f.family}`).catch(() => {}));
  Promise.all(loads).then(() => { layoutCache.clear(); draw(); });
});

setupTplFont();
setTab('templates');
refresh(true);
loadTemplates();
