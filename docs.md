# Meme API

Put a template and your text in a URL and get an image back. Use it anywhere an image link works: Discord, Slack, GitHub READMEs, bots, your own site.

- Blazing fast (<10ms for jpeg)
- No API key, no account
- Open CORS
- JPG and GIF
- About 1,430 templates
- Cached at the edge

This is the Markdown version of <https://memes.thefilip.com/docs>, which also has a playground for building links. The editor is at <https://memes.thefilip.com/app>.

## Quick start

This link is the whole API. The first part is the template, each part after it is one text box, and `_` is a space.

```
https://memes.thefilip.com/api/images/drake/writing_tests/shipping_on_friday.jpg
```

Swap the template or the text and you have a new meme. Find templates in the editor or with [`/api/templates`](#templates-and-fonts).

HTML:

```html
<img src="https://memes.thefilip.com/api/images/drake/writing_tests/shipping_on_friday.jpg" alt="meme">
```

Markdown:

```markdown
![meme](https://memes.thefilip.com/api/images/drake/writing_tests/shipping_on_friday.jpg)
```

curl:

```sh
curl -o meme.jpg "https://memes.thefilip.com/api/images/drake/writing_tests/shipping_on_friday.jpg"
```

JavaScript:

```js
const url = 'https://memes.thefilip.com/api/images/drake/writing_tests/shipping_on_friday.jpg';
// the link is the image: put it in an <img>, an embed or a message, or download it
const image = await fetch(url).then((res) => res.blob());
```

Python:

```python
import requests
url = "https://memes.thefilip.com/api/images/drake/writing_tests/shipping_on_friday.jpg"
with open("meme.jpg", "wb") as f:
    f.write(requests.get(url).content)
```

Text from your users can contain characters that need escaping in a URL. [POST](#post) it instead and you get the finished link back.

## Examples

- `drake/writing_tests/shipping_on_friday.jpg`
- `db/a_new_framework/me/the_project_i_started_yesterday.jpg`
- `pigeon/me/a_bug/is_this_a_feature~q.jpg`
- `fine/_/this_is_fine.gif`
- `cmm/the_api_is_fast_now.jpg?color=yellow`
- `gru/make_a_meme_api/write_the_docs/nobody_reads_the_docs/nobody_reads_the_docs.jpg?font=arial&case=none`

Each one goes after `https://memes.thefilip.com/api/images/`.

## Image URLs

```
GET /api/images/{template}/{text 1}/{text 2}/….{ext}
GET /api/images/{template}.{ext}                       blank template
```

Each path segment after the template is one text box, in order. Templates from memegen put the text where it belongs, and so do the popular imgflip ones like `drake`. The rest get a box at the top and one at the bottom, or more boxes evenly spaced if you pass more text. Leave a box empty with `_`.

## Writing text

URLs can't hold every character, so a few get special codes, same as memegen. Everything else, including accents, Cyrillic, Greek and emoji, can be written as-is. Emoji render as monochrome outlines, in the text color.

| Write | To get |
|---|---|
| `_` or `-` | space |
| `__` | `_` |
| `--` | `-` |
| `~n` | new line |
| `''` | `"` |
| `~t` | `~` |
| `~q` | `?` |
| `~a` | `&` |
| `~p` | `%` |
| `~h` | `#` |
| `~s` / `~b` | `/` / `\` |
| `~l` / `~g` | `<` / `>` |

Rather not escape anything yourself? [POST](#post) the text and get the finished URL back.

## Options

Add these as query parameters, e.g. `?font=arial&color=yellow`. All of them are optional.

| Parameter | Default | |
|---|---|---|
| `font` | `impact`, or `arial` on templates with white text panels like `drake` | One of `impact` `anton` `titillium` `oswald` `arial` `roboto` `comic` `kalam` `times` `mono`, or `template` for the font memegen uses for that template. |
| `color` | the template's | Text color, optionally followed by an outline color. CSS names or hex without `#`: `yellow`, `white,red`, `ff0000,000000`. |
| `outline` | `5` | Outline width, 0 to 20. |
| `case` | `upper` | `upper`, `none`, `lower` or `mock` (aLtErNaTiNg). |
| `weight` | the font's | `400`, `700`, `900`… The closest weight the font has is used. |
| `italic` | off | `true` for italic text. |
| `width`, `height` | the template's size | Output size in pixels, 10 to 2000. Give one; the other follows the image's shape. The longer side is at most 2000 (GIFs 800), so bigger templates shrink to fit. |
| `background` | | An image URL to use instead of the template's picture. See [Your own background](#your-own-background). |

## Formats

The file extension picks the format: JPEG or GIF. Each template's blank and example links already use the one that fits it.

- **`.jpg`**: every still template. `.jpeg` works too. Any other extension, like `.png` or `.webp`, redirects to `.jpg` (old `.png` links keep working that way).
- **`.gif`**: animated templates (like `fine`, `oprah`, `bongo`) play with your text on top. Still templates show the text boxes one after another. At most 800 pixels and 200 frames.

## Your own background

Use `custom` as the template and pass an image URL. PNG, JPEG and GIF work, up to 8 MB and 4 megapixels (2000×2000; shrink bigger photos first). An animated GIF plays when you ask for `.gif`.

```
https://memes.thefilip.com/api/images/custom/top_text/bottom_text.jpg?background=https://example.com/cat.jpg
```

If the background URL has its own `?` or `&`, encode it first with `encodeURIComponent()`.

## Templates and fonts

```
GET /api/templates              all templates (about 575 KB of JSON)
GET /api/templates?filter=cat   search by name, keyword or example text
GET /api/templates/drake        one template
GET /api/fonts                  font ids
```

Response for one template:

```json
{
  "id": "drake",
  "name": "Drake Hotline Bling",
  "lines": 2,
  "keywords": ["Drakeposting", "Hotline Bling", "Drake"],
  "blank": "https://memes.thefilip.com/api/images/drake.jpg",
  "example": {
    "text": ["left on unread", "left on read"],
    "url": "https://memes.thefilip.com/api/images/drake/left_on_unread/left_on_read.jpg"
  },
  "source": "imgflip",
  "positioned": true,
  "animated": false
}
```

| Field | Type | |
|---|---|---|
| `lines` | number | How many text boxes the template has. |
| `positioned` | boolean | Whether the boxes have real positions (all memegen templates, plus popular imgflip ones like `drake`). Otherwise the text goes at the top and bottom. |
| `animated` | boolean | The template has an animated version; its links end in `.gif`. |

## POST

```
POST /api/images
```

Send the text as JSON and get the finished URL back, with all the escaping done for you. The response is just the link, so it's instant; the image renders when the link is first opened.

curl:

```sh
curl https://memes.thefilip.com/api/images \
  -H "content-type: application/json" \
  -d '{"template_id": "drake", "text": ["writing tests", "shipping on friday?"]}'
```

JavaScript:

```js
const res = await fetch('https://memes.thefilip.com/api/images', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ template_id: 'drake', text: ['writing tests', 'shipping on friday?'] }),
});
const { url } = await res.json();
```

Python:

```python
import requests
res = requests.post("https://memes.thefilip.com/api/images", json={
    "template_id": "drake",
    "text": ["writing tests", "shipping on friday?"],
})
url = res.json()["url"]
```

Response, `201 Created`:

```json
{ "url": "https://memes.thefilip.com/api/images/drake/writing_tests/shipping_on_friday~q.jpg" }
```

| Field | | |
|---|---|---|
| `template_id` | string, required | A template id, or `custom` with a `background`. |
| `text` | array of strings | One string per text box, written as-is. |
| `extension` | default: what fits the template | `"jpg"` or `"gif"` (`"png"` gives a `.jpg` link). |
| any option | | Like `"font": "arial"`. It's added to the link as a query parameter. |

## Errors

Errors come back as JSON, `{ "error": "…" }`, with one of these statuses:

| Status | |
|---|---|
| 400 | Bad request, e.g. `custom` without a `background` |
| 404 | Unknown template |
| 413 | Background image over 8 MB or 4 megapixels |
| 414 | More than 10 text boxes or 500 characters of text |
| 415 | Background isn't a PNG, JPEG or GIF |
| 422 | Bad option, e.g. an unknown font or color |

Every image is cached at the edge for up to a month (browsers are told to keep it for a day), so after the first request a link loads instantly.

## Calling it from code

There's no key or sign-up, but if you call the API from a bot, script, app or AI agent, please say who you are in the `User-Agent` header: its name, a link or email for whoever runs it, and what it's for. Then if something goes wrong, I can reach you instead of guessing.

```
User-Agent: MemeBot/1.2 (+https://github.com/someone/memebot; Discord bot)
```

curl:

```sh
curl -o meme.jpg -A "MemeBot/1.2 (+https://github.com/someone/memebot; Discord bot)" \
  "https://memes.thefilip.com/api/images/drake/writing_tests/shipping_on_friday.jpg"
```

JavaScript (Node, Deno, Bun, Workers):

```js
const res = await fetch('https://memes.thefilip.com/api/images/drake/writing_tests/shipping_on_friday.jpg', {
  headers: { 'user-agent': 'MemeBot/1.2 (+https://github.com/someone/memebot; Discord bot)' },
});
```

Python:

```python
import requests
res = requests.get("https://memes.thefilip.com/api/images/drake/writing_tests/shipping_on_friday.jpg", headers={
    "User-Agent": "MemeBot/1.2 (+https://github.com/someone/memebot; Discord bot)",
})
```

Put it in the header, not in the URL: extra query parameters make every link unique, so they miss the edge cache, and they stick to every link you share. Browsers don't let pages set `User-Agent`, and that's fine; just embed the image link as usual.
