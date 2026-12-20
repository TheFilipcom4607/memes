# Watermark a JPEG in JavaScript with thefjpeg

Prepare a photo once, then add a different logo, caption or badge to each copy without re-encoding the whole JPEG. thefjpeg is one JavaScript file with no dependencies. It runs in Node.js, browsers and Cloudflare Workers.

- 1 ms per stamp on a 1280×1280 photo
- 2.3% of blocks touched
- 0 dependencies

This is the Markdown version of <https://memes.thefilip.com/thefjpeg>. Download: <https://raw.githubusercontent.com/TheFilipcom4607/memes/main/worker/src/thefjpeg.js>. Source: <https://github.com/TheFilipcom4607/memes/blob/main/worker/src/thefjpeg.js>.

![Earthrise with '© 2026 yourphotos.com' in the corner, and next to it the same photo darkened except for the blocks under the watermark](https://memes.thefilip.com/assets/thefjpeg.jpg)

Left: a watermark stamped on [Earthrise](https://commons.wikimedia.org/wiki/File:NASA-Apollo8-Dec24-Earthrise.jpg) (NASA, public domain). On the right, the watermark covers just 149 of 6,400 blocks. The rest of the photo keeps its original quality.

## What it's for

Anything where the same picture gets something small drawn on it, over and over or for each person:

- **Watermarks:** put your name or a "preview" mark on photos as they're served, including a different one per customer.
- **Personalised images:** a name on a ticket, certificate or social card, from one template photo.
- **Product photos:** prices, "sale" and "sold out" badges, without saving a copy of every combination.
- **Labels on screenshots and maps:** dates, captions, pins or numbers on images you already have.
- **Edge and serverless image APIs:** no native code or WebAssembly, so it runs where libvips and sharp can't, like Cloudflare Workers.
- **Memes:** it started as the engine of this site's [meme API](https://memes.thefilip.com/docs), which makes every JPEG with it.

## How does thefjpeg preserve JPEG quality?

For most JPEGs, `prepare()` stores the original JPEG coefficients in a reusable base. Each call to `stamp()` blends pixels only in the blocks under the watermark. The rest of the photo keeps its original quality. CMYK files and JPEGs with unusual colour sampling need one full conversion up front.

Preparing a 1280×1280 photo takes about 10 ms. On the photo above, each watermark then takes about 1 ms, compared with 40 ms to decode and re-encode the whole photo in the same code. See [how JPEG patching works](https://memes.thefilip.com/how-it-works) for diagrams and benchmarks.

## Download thefjpeg

It's not on npm: it's one file you copy into your project.

```sh
curl -O https://raw.githubusercontent.com/TheFilipcom4607/memes/main/worker/src/thefjpeg.js
```

It's an ES module with no imports. I've tested it in Node 24, on Cloudflare Workers and in Chrome. There are no versions: you get the file as it is when you copy it, and fixes land in [the repo](https://github.com/TheFilipcom4607/memes).

## JavaScript examples

### Overlay a translucent bar on a JPEG in Node.js

```js
import { readFileSync, writeFileSync } from 'node:fs';
import { prepare, stamp } from './thefjpeg.js';

const base = prepare(readFileSync('photo.jpg'));

// a 300×60 half-transparent black bar
const w = 300, h = 60, bar = new Uint8Array(w * h * 4);
for (let i = 0; i < w * h; i++) bar.set([0, 0, 0, 128], i * 4);

writeFileSync('out.jpg', stamp(base, bar, 20, 20, w, h));
```

### Add a text watermark in the browser with Canvas

```js
import { prepare, stamp } from './thefjpeg.js';

const bytes = new Uint8Array(await (await fetch('photo.jpg')).arrayBuffer());
const base = prepare(bytes);

const w = 360, h = 70;
const g = new OffscreenCanvas(w, h).getContext('2d');
g.font = 'bold 52px sans-serif';
g.fillStyle = 'rgba(255, 255, 255, 0.85)';
g.fillText('© Your Studio', 8, 56, w - 16);
const { data } = g.getImageData(0, 0, w, h);

const jpeg = stamp(base, data, base.width - w - 16, base.height - h - 16, w, h);
const img = new Image();
img.src = URL.createObjectURL(new Blob([jpeg], { type: 'image/jpeg' }));
document.body.append(img);
```

### Stamp a badge on each photo in a Cloudflare Worker

```js
import { prepare, stamp } from './thefjpeg.js';

// your badge as raw RGBA bytes (4 per pixel)
const BADGE_W = 160, BADGE_H = 48;
const BADGE = new Uint8Array(BADGE_W * BADGE_H * 4).fill(255);

const bases = new Map(); // photo URL -> base, kept while the isolate lives

export default {
  async fetch(request) {
    const photo = 'https://images.example.com' + new URL(request.url).pathname;
    let base = bases.get(photo);
    if (!base) {
      const res = await fetch(photo);
      base = prepare(new Uint8Array(await res.arrayBuffer()));
      bases.set(photo, base);
    }
    const jpeg = stamp(base, BADGE, base.width - BADGE_W - 16, 16, BADGE_W, BADGE_H);
    return new Response(jpeg, { headers: { 'content-type': 'image/jpeg' } });
  },
};
```

In real code, put a size limit on that map, or keep bases in a cache with `serializeBase`.

## thefjpeg API

### `prepare(jpegBytes) → base`

Reads a JPEG (a `Uint8Array` or Node `Buffer`) into a base. Do this once per image and keep the base: it's the slow part, about 10 ms for a 1280×1280 photo. Most JPEGs keep their original data. CMYK files and unusual colour sampling get re-encoded once, at quality 88.

### `stamp(base, rgba, x, y, w, h) → Uint8Array`

Draws a w×h RGBA image (4 bytes per pixel, normal straight alpha, like a canvas's `getImageData`) with its top-left corner at x, y, and returns the finished JPEG file. Transparent pixels are skipped, and anything past the edge of the photo is cut off. The base isn't changed, so you can stamp it again with something else. `stamp(base, null)` returns the photo with nothing drawn.

### `serializeBase(base) → Uint8Array` and `deserializeBase(bytes) → base`

Turn a base into bytes and back, to keep it in a cache, KV store or file. A base is a bit bigger than the JPEG it came from (173 KB for a 107 KB photo).

### `makeBase(fromPixels(rgba, width, height, quality = 88)) → base`

A base from raw pixels instead of a JPEG, for PNGs, canvases or anything you've decoded yourself. This is a normal encode, so it costs quality once; stamps on it don't.

### `decodeRGB(base, x, y, w, h) → Uint8Array`

Decodes just that rectangle of a base to RGB (3 bytes per pixel), for example to pick a text colour that stands out from what's under it.

### `isJpeg(bytes) → boolean`

Whether the bytes start like a JPEG file.

## JPEG formats and limitations

- **Metadata isn't kept.** The output has no EXIF, ICC profile or orientation tag. Photos straight from a phone may show up rotated; turn them upright before `prepare`.
- **The file can grow.** The output is a baseline JPEG with Huffman tables that can code anything. A progressive photo can come out noticeably bigger (one went from 93 KB to 128 KB); baseline ones stay about the same.
- **Input:** baseline and progressive JPEGs, greyscale, colour and CMYK. Arithmetic-coded, 12-bit, lossless and hierarchical JPEGs throw an error (they're very rare).
- **One rectangle per stamp.** To draw in two corners, either stamp an RGBA as big as the area covering both, or `prepare` the first result again (which costs one more `prepare`, but no quality).
- **Colour detail is usually at half resolution,** like in most JPEGs, so very thin coloured lines come out a bit soft. White, black and grey text is sharp.
- **It doesn't draw text for you.** Give it pixels: from a canvas in the browser, from your image library's raw RGBA output in Node, or pre-made bytes on a Worker. The meme API draws its text with [opentype.js](https://github.com/opentypejs/opentype.js).

## Why not sharp or libvips?

For one image, now and then, they're great, and probably what you already use. thefjpeg is for the other case: the same photo stamped again and again, where a full decode and encode every time is wasted work and slowly eats quality. It also runs where native libraries can't, like Cloudflare Workers, and it's small enough to read in an evening.

## License

MIT. Written by [TheFilip](https://thefilip.com) for [this meme site](https://memes.thefilip.com/).
