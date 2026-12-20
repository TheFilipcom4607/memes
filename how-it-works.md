# How the API makes a JPEG in about a millisecond

Short version: it never decodes the whole picture. Only the blocks under the text get decoded, drawn on and encoded again. Everything else gets copied as raw bits.

- 1.3 ms to patch a 1200×1200 meme
- 4.9% of the blocks re-encoded
- 0 pixels changed outside those blocks

This is the Markdown version of <https://memes.thefilip.com/how-it-works>. The API docs are at <https://memes.thefilip.com/docs.md>.

![A red line sweeps down a blank Drake template; only the small blocks under the captions light up blue and turn into text](https://memes.thefilip.com/assets/how-it-works.gif)

The red line walks through the file. Blocks it passes are copied as they are; only the blue ones get re-encoded.

## The normal way is mostly wasted work

A meme is a template image plus a bit of text. The obvious way to make one is to decode the template into pixels, draw the text, then encode every pixel back into a JPEG. That's what pretty much every meme generator does, mine included at first.

The problem is that the text covers maybe 5% of the picture. The other 95% gets decoded and encoded for nothing, and it even comes out slightly worse each time, because JPEG is lossy. On a 1200×1200 Drake template, that round trip takes 44 ms in my code, while drawing the text takes under 1 ms.

## A JPEG in thirty seconds

A JPEG cuts the picture into small squares: 8×8 blocks, grouped into MCUs (minimum coded units). With the usual colour subsampling an MCU covers 16×16 pixels. Each block is stored as 64 numbers that describe its frequencies (DCT coefficients), Huffman coded and packed one after another into a single stream of bits.

Two things make it hard to touch just one part of that stream:

- The codes have different lengths and don't line up with bytes, so you can't jump to MCU 2,000 without decoding the 1,999 before it.
- The first number of each block (its average brightness, called DC) is stored as the difference from the previous block. Change one block and the next one is wrong.

## Step 1, once per template: the base

The first time a template is used, the API decodes it, but only as far as the DCT coefficients, never to pixels, so nothing is lost. Then it writes those coefficients back out as one plain scan and keeps two small lists next to it: where each MCU starts in the stream (to the bit), and the DC values it starts from. It also uses Huffman tables that have a code for every possible value, so any new block can be written into the stream later.

That's the "base". For the Drake template it's about 158 KB, and it gets cached in memory and in Cloudflare's cache, so it's rarely rebuilt.

## Step 2, every request: patch it

The text is drawn into a grid of 16×16 cells, and only cells with something in them are kept. Then the API walks through the MCUs in order:

- **No text on it:** copy its bits from the base. Long runs of these are copied in one go.
- **Text on it:** decode just that MCU, turn it into pixels, blend the text in, convert back and quantize with the template's own tables, then write it.
- **Right after a changed MCU:** its pixels are the same, but its DC difference isn't, so it's re-coded with the right difference. Nothing else about it changes.

Then it adds the JPEG header and the byte stuffing JPEG needs (every `FF` byte gets a `00` after it), and that's the file.

![A Drake meme reading 'writing tests' and 'shipping on friday', darkened except for blue 16 by 16 blocks under the letters](https://memes.thefilip.com/assets/how-it-works.jpg)

The only parts of this meme that were decoded and encoded: 278 of 5,625 MCUs (4.9%). Everything dark was copied as bits.

## Numbers

The Drake template (1200×1200, progressive JPEG) with “writing tests / shipping on friday”, measured on my laptop (Apple M4, Node 24), median of many runs:

| Step | How often | Time |
|---|---|---|
| Decode the template to DCT coefficients | once | 5.1 ms |
| Build the base | once | 7.0 ms |
| Draw the text into cells | per meme | 0.5 ms |
| Patch: write 278 MCUs, copy the other 5,347 | per meme | 1.3 ms |
| For comparison: decode every pixel, encode every pixel (same code) | per meme | 44 ms |

On Cloudflare, counting everything else a request does (reading the URL, laying out the text), a new JPEG typically takes 2–10 ms of CPU time. After that, the finished image is served from Cloudflare's cache.

## Side effects

Everything outside the text is **exactly** the original image: those MCUs keep the template's own data, untouched. I decoded both and compared the 1.37 million pixels outside the changed MCUs, and none differ. Making a meme of a meme of a meme doesn't make it any blurrier, because nothing gets re-compressed.

The catch is size. The output is a plain baseline JPEG, and its Huffman tables have a code for every value instead of only the ones the picture needs. For Drake the file goes from 93 KB to 128 KB. For a template that wasn't progressive to begin with (Daily Struggle, 600×896), it stays about the same: 152 KB to 151 KB.

## When it can't do this

PNG and GIF templates, resized output (`?width=`) and JPEGs with unusual colour sampling don't have coefficients it can reuse. Those get decoded and encoded once, at quality 88, to build the base, and from then on they're patched the same way. Animated GIFs use the same idea with their own format: each frame is stored as pre-compressed bands, and only the bands under the text are compressed again.

## Has this been done before?

Partly. [libmodjpeg](https://github.com/ImageProcessing-ElectronicPublications/libmodjpeg) (C) draws overlays onto the DCT coefficients, so only the blocks under the overlay change, and jpegtran can crop and rotate a JPEG losslessly. Both still decode and re-encode the whole Huffman stream every time. What's different here is the base: with a bit offset and DC values saved for every MCU, the untouched parts aren't even decoded. It's also plain JavaScript (about 1,250 lines, no dependencies, no WebAssembly), so it runs on a Cloudflare Worker. I couldn't find anything else that does it this way, but if you know of something, tell me.

## Use it yourself

It's one file, [`thefjpeg.js`](https://github.com/TheFilipcom4607/memes/blob/main/worker/src/thefjpeg.js), MIT licensed, with no dependencies. It's plain JavaScript with no imports, so it should run anywhere; I use it in Node and on Cloudflare Workers. Copy it into your project and:

```js
import { prepare, stamp } from './thefjpeg.js';

// once per image: about 12 ms for 1200×1200
const base = prepare(jpegBytes);

// about 1 ms: JPEG bytes with rgba drawn at x, y
const out = stamp(base, rgba, x, y, w, h);
```

`jpegBytes` is a JPEG file as a `Uint8Array`. `rgba` is a w×h image, 4 bytes per pixel with normal alpha, like what a canvas's `getImageData` gives you. Keep the base and stamp it as often as you like; `serializeBase` and `deserializeBase` turn it into bytes and back if you want to cache it.

It's good for anything where the same picture gets something small drawn on it over and over: watermarks, captions, badges, a "sold out" sticker on a product photo. It's not an npm package, so there are no versions or updates. You get the file as it is when you copy it, and fixes land in [this repo](https://github.com/TheFilipcom4607/memes). The full docs, with examples for Node, the browser and Workers, are at <https://memes.thefilip.com/thefjpeg.md>.
