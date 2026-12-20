#!/usr/bin/env node
// Builds gallery.html (every example meme from examples.js as a plain <img>,
// so search engines see all of them, not just the one the docs shuffle shows)
// and sitemap.xml (the site's pages, with the gallery's images listed).
//
//   node tools/build_gallery.js
//
// The page reuses docs.html's <head> styles and nav, so run it again after
// changing those, examples.js or the template names in templates.json.

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const ORIGIN = 'https://memes.thefilip.com';
const core = require(path.join(root, 'core.js'));
const { MEMES, ext } = require(path.join(root, 'examples.js'));
const names = new Map(JSON.parse(fs.readFileSync(path.join(root, 'templates.json'), 'utf8')).map((t) => [t.id, t.name]));

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const oneLine = (s) => s.replace(/\s*\n\s*/g, ' ');

// memes with an email address in them stay in the docs' shuffle but not on the
// gallery page, where the caption would put the address in plain text for scrapers
const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;

const items = MEMES.filter((m) => !m.some((s) => EMAIL.test(s))).map((m) => {
  const [id, ...text] = m;
  const name = names.get(id);
  if (!name) throw new Error(`examples.js: no template "${id}" in templates.json`);
  const src = `api/images/${[id, ...text.map(core.encodeText)].join("/")}.${ext(id)}`; // encodeText percent-encodes
  return { id, name, text, src, project: m.project };
});

/* ------------------------------------------------------------ gallery.html */

const docs = fs.readFileSync(path.join(root, 'docs.html'), 'utf8');
const navEnd = docs.indexOf('</nav>') + '</nav>'.length;
const title = 'Meme gallery – Programming jokes and classic meme templates';
const description = `Browse ${items.length} example memes, from Drake to Distracted Boyfriend. Copy an image URL or open the template in the free editor and write your own captions.`;
const cover = items.find((it) => it.id === 'db') || items[0];
const image = `${ORIGIN}/${cover.src}`;

let head = docs.slice(0, navEnd)
  .replace(/<title>[^]*?<meta name="color-scheme"/, `<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="robots" content="max-image-preview:large">
<link rel="canonical" href="${ORIGIN}/gallery">
<link rel="describedby" href="/llms.txt">
<meta property="og:site_name" content="memes by TheFilip">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${ORIGIN}/gallery">
<meta property="og:type" content="website">
<meta property="og:image" content="${esc(image)}">
<meta property="og:image:alt" content="${esc(cover.name)} meme: ${esc(cover.text.map(oneLine).join(' / '))}">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "ImageGallery",
      "url": "${ORIGIN}/gallery",
      "name": "Meme gallery",
      "description": "${description}",
      "image": "${image}",
      "isPartOf": { "@id": "${ORIGIN}/#site" }
    },
    {
      "@type": "BreadcrumbList",
      "itemListElement": [
        { "@type": "ListItem", "position": 1, "name": "memes", "item": "${ORIGIN}/" },
        { "@type": "ListItem", "position": 2, "name": "Meme gallery", "item": "${ORIGIN}/gallery" }
      ]
    }
  ]
}
</script>
<meta name="color-scheme"`)
  .replace(/<link [^>]+href="https:\/\/fonts\.[^>]+>\n/g, '')
  .replace('<a href="/docs" class="on">API</a>', '<a href="/docs">API</a>')
  .replace('</style>\n</head>', `
/* gallery page (built by tools/build_gallery.js) */
main ul.memes { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; margin: 0; padding: 0; list-style: none; }
main ul.memes li { margin: 0; display: flex; flex-direction: column; gap: 8px; padding: 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); }
.memes img { display: block; width: 100%; aspect-ratio: 1; object-fit: contain; background: var(--input); border-radius: 5px; }
.memes .t { margin: 0; font-size: 14px; line-height: 1.45; }
.memes .m { margin: 0; font-size: 12.5px; color: var(--muted); }
@media (max-width: 700px) { main ul.memes { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
</head>`);
if (!head.includes('.memes {')) throw new Error('docs.html: could not find the end of its <style> block');

const cards = items.map((it, i) => {
  const alt = `${it.name} meme: ${it.text.map(oneLine).join(' / ')}`;
  const p = it.project;
  return `    <li>
      <a href="${esc(it.src)}" target="_blank"><img src="${esc(it.src)}" alt="${esc(alt)}"${i < 6 ? '' : ' loading="lazy"'}></a>
      <p class="t">${it.text.filter((s) => s.trim()).map((s) => esc(oneLine(s))).join(' / ')}</p>
      <p class="m">${esc(it.name)} · <a href="/app#${esc(it.id)}">make your own</a>${p ? ` · <a href="${esc(p.url)}" target="_blank">${esc(p.name)}</a>, ${esc(p.what)}` : ''}</p>
    </li>`;
}).join('\n');

const html = `${head}

<main class="wrap wide">
  <section class="hero">
    <h1>Meme gallery</h1>
    <p>Browse ${items.length} memes made with the <a href="/docs">meme API</a>. Click a meme for its image URL, or choose “make your own” to open the same template in the <a href="/app">editor</a> and add your captions.</p>
  </section>

  <ul class="memes">
${cards}
  </ul>

  <footer>
    <div>Like it? <a href="https://github.com/TheFilipcom4607/memes" target="_blank" rel="noopener">Star it on GitHub ⭐</a>, it helps other people find it.</div>
    <a href="./">Home</a> · <a href="/app">Editor</a> · <a href="/docs">API docs</a> · <a href="/thefjpeg">thefjpeg</a> ·
    Templates from <a href="https://github.com/jacebrowning/memegen">memegen</a> and <a href="https://imgflip.com/memetemplates">imgflip</a>.
  </footer>
</main>

</body>
</html>
`;
fs.writeFileSync(path.join(root, 'gallery.html'), html);

/* ------------------------------------------------------------- sitemap.xml */

const xml = (s) => esc(s).replace(/'/g, '&apos;');
const url = (loc, images = []) => `  <url>
    <loc>${xml(ORIGIN + loc)}</loc>
${images.map((src) => `    <image:image><image:loc>${xml(`${ORIGIN}/${src}`)}</image:loc></image:image>\n`).join('')}  </url>`;

fs.writeFileSync(path.join(root, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${[
  url('/', ['assets/editor.jpg', 'assets/example.jpg']),
  url('/app'),
  url('/docs'),
  url('/how-it-works', ['assets/how-it-works.jpg', 'assets/how-it-works.gif']),
  url('/thefjpeg', ['assets/thefjpeg.jpg']),
  url('/gallery', items.map((it) => it.src)),
].join('\n')}
</urlset>
`);

console.log(`gallery.html: ${items.length} memes; sitemap.xml: ${items.length + 5} images`);
