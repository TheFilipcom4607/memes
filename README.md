# memes

A fast meme API and a no-bullshit generator. One URL gives you a JPG or GIF you can use in a bot, a README, a chat or your own app. No API key, no account, no watermark.

**[API docs](https://memes.thefilip.com/docs)** · **[Open the editor](https://memes.thefilip.com/app)** · **[Self-host](#the-editor-and-the-api)**

One Cloudflare Worker serves the API, editor and docs. No database or separate image server.

If it's useful to you, a ⭐ on this repo helps other people find it.

## The API

Once a template is ready, a new JPEG typically takes 2–10 ms of CPU time, because only the blocks under the text get re-encoded ([how it works](https://memes.thefilip.com/how-it-works)). Cloudflare caches the result at the edge for up to 30 days. CORS is open. It's a spiritual successor to [memegen](https://github.com/jacebrowning/memegen): the same memes-from-a-URL idea, grown into a full editor with animated GIFs and your own background images.

```
https://memes.thefilip.com/api/images/drake/writing_docs/reading_the_readme.jpg
```

![Drake meme: writing docs / reading the readme](https://memes.thefilip.com/api/images/drake/writing_docs/reading_the_readme.jpg)

Each part after the template is one text box, and `_` is a space. Options go in the query string (`?font=arial&color=yellow`), the extension picks JPG or GIF (`.png` links redirect to `.jpg`), and `POST /api/images` returns a finished link if you'd rather not escape text yourself.

The **[API docs](https://memes.thefilip.com/docs)** have everything else: all the options, text escapes, your own background images, the template list, and a playground to build links in.

## The editor

![The editor with a Drake meme open](assets/editor.jpg)

Pick one of ~1,430 templates (or your own image), type your text, and copy the result straight into Discord, Slack or wherever. Everything happens in your browser and nothing gets uploaded.

The templates are clean blanks from [memegen](https://github.com/jacebrowning/memegen) and [imgflip](https://imgflip.com/memetemplates), and the text is drawn on a canvas. It's plain HTML, CSS and JS, with no build step and no dependencies (even the GIF decoder and encoder in `gif.js` are written from scratch).

- **~1,430 templates**, searchable by name, keyword or example text. Popular ones open with their text boxes already in place; the rest start with a top and a bottom box you can move. Recently used templates come first, and `#drake` in the URL opens that template.
- **Your own images**: open a file, paste with Ctrl+V, drag and drop, or paste an image URL.
- **GIFs**: animated templates and your own GIFs play in the editor and download as animated GIFs.
- **Text boxes**: as many as you like. Drag, resize and rotate them; text fits its box automatically. Each box has its own font, weight, case (UPPER / as typed / lower / mOcKiNg), colors, outline, alignment and an optional background.
- **Images on top** (stickers, faces): move, resize, rotate, flip, change opacity.
- **Layouts**: a white caption bar, a border, or another image stacked below or beside for multi-panel memes.
- **Layers**: reorder, hide, lock and delete. **Undo / redo** for everything.
- **Output**: copy as PNG (ready to paste) or download as PNG, JPG, WebP or GIF at 0.5×, 1× or 2×.
- **Phones**: the image takes most of the screen, panels open from a tab bar at the bottom, and pinch resizes and rotates. Where supported, **Share** sends the image straight to another app.

### Shortcuts

| Key | Action |
|---|---|
| Ctrl+Enter | copy image (works while typing) |
| Ctrl+C | copy image (when not in a text field) |
| Ctrl+S | download |
| Ctrl+V | paste image |
| Ctrl+Z / Ctrl+Shift+Z | undo / redo |
| Ctrl+D | duplicate layer |
| Del | delete layer |
| Arrows | nudge 1px (Shift = 10px) |
| T | add text |
| / | search templates |
| Double-click | edit a text box, or add one where you clicked |
| Shift while dragging | keep aspect ratio (text) / free resize (images) / 15° rotation steps |
| Alt while dragging | no snapping |

## Run it yourself

### Just the editor

The editor is static files, so any web server works:

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

GitHub Pages, Netlify, Vercel and the like work too. Opening `app.html` straight from disk (`file://`) mostly works, but templates load without their text positions and copying to the clipboard is blocked (browsers only allow it over https or localhost).

### The editor and the API

`worker/` is a [Cloudflare Worker](https://developers.cloudflare.com/workers/) that serves the whole site plus the API from one domain:

```sh
cd worker
npm install
npx wrangler dev         # run it locally
npx wrangler login
npx wrangler deploy
```

Before you deploy, change `wrangler.toml`: it serves the Worker only on `memes.thefilip.com`. Put your own domain in `routes` (its zone has to be on Cloudflare), or remove the `routes`, `workers_dev` and `preview_urls` lines to get a `memes.<your-subdomain>.workers.dev` address instead.

```toml
routes = [{ pattern = "memes.example.com", custom_domain = true }]
workers_dev = false      # no *.workers.dev address
preview_urls = false     # no preview URL for each version
```

To deploy on every push, connect your fork to the Worker under *Workers & Pages → your Worker → Settings → Builds → Connect*, with root directory `worker`, build command `npm ci` and the default deploy command. The Worker's name has to match `name` in `wrangler.toml`.

**Use the Workers Paid plan ($5/month) if you want the API to work reliably.** A new JPEG takes about 2–10 ms of CPU and a GIF 2–40 ms, but the first request for a template in a data center also prepares the template (tens of milliseconds, up to a second for big animated GIFs). The free plan allows 10 ms per request, so those requests can fail there with error 1102. The editor itself costs no CPU, because static files are served without running the Worker.

## How it works

The editor, the docs' playground and the API all use the same layout code (`core.js`), so a URL renders the same meme the editor would.

The API never decodes or encodes a whole image per request. Each template is prepared once per output size and kept in memory (and in Cloudflare's cache, so other isolates in the data center skip that step):

- **JPEG** (`worker/src/thefjpeg.js`): the template's own DCT coefficients, re-encoded once as one baseline scan with a bit offset for every 16×16 block. A request re-encodes only the blocks under its text and copies every other block's bits as they are, so the picture loses no quality and the work depends on the size of the text, not the image. PNG and GIF backgrounds, and resized ones, are turned into a JPEG first. The file works on its own too, as **[thefjpeg](https://memes.thefilip.com/thefjpeg)**: a one-file JavaScript library for watermarks, captions and badges on JPEGs without re-encoding them.
- **GIF** (`worker/src/gifout.js`): one palette for all frames and every frame pre-encoded as LZW in 16-row bands, each band a self-contained piece. A request re-encodes only the bands its text covers. Frames after the first only store what changed, so text that stays put costs little. Still templates get the text boxes as small extra frames on top of the picture.

Text is drawn straight from glyph outlines ([opentype.js](https://github.com/opentypejs/opentype.js) parses the fonts) into those blocks (`worker/src/text.js`): an exact-area fill, and the outline as the shape grown by half its width, measured per pixel. Anton (for Impact) and Arimo (for Arial) ship with the Worker; other fonts load from Fontsource, and characters a font doesn't have, like Cyrillic or Greek, fall back to Noto Sans, emoji to monochrome Noto Emoji. There is no WebAssembly and nothing else to install.

`npm test` in `worker/` checks the shared meme logic (`core.js`), the Worker's routing and edge cache, and runs the API in Node without a server, writing sample images to `test-out/`. It needs the network, since template images load live.

### Updating the templates

`templates.json` is generated by `tools/build_templates.py` from memegen's API and template configs (for text positions) and imgflip's API and listing pages. Duplicates are merged, and memegen's version wins because it has real box positions. `IMGFLIP_OVERRIDES` in the script gives popular imgflip templates hand-placed text boxes.

```sh
pip install pyyaml
python3 tools/build_templates.py            # 30 listing pages per sort, ~1,430 templates
python3 tools/build_templates.py --pages 60 # more of the long tail
python3 tools/build_templates.py --pages 0  # memegen + imgflip top 100 only
```

The template images load live from `api.memegen.link` and `i.imgflip.com`.

Rendered images stay in Cloudflare's cache for up to 30 days. If a change alters how existing links look (new box positions, a different template image, layout or font changes), bump `RENDER_VERSION` in `worker/src/index.js` so the edge cache starts fresh.

### Updating the example memes

The docs' random quick start memes and the gallery page (`/gallery`) both come from `examples.js`. After changing it, rebuild `gallery.html` and `sitemap.xml`, which lists every gallery image for search engines:

```sh
node tools/build_gallery.js
```

## License

The code is [MIT](LICENSE). The template images belong to their owners and come from memegen and imgflip, and the fonts keep their own licenses.
