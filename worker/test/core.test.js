// Checks the shared meme logic in core.js (used by the editor and the API):
//   node test/core.test.js
// Plain Node, no network, no fonts: text is measured as 10px per character.

import core from '../../core.js';

let failed = 0;
const check = (name, ok, info = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const is = (name, got, want) => check(name, same(got, want), same(got, want) ? '' : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

/* ---------------------------------------------------------- URL text escaping */

// what a link we hand out decodes back to (the Worker gets the path percent-decoded)
const roundTrip = (s) => core.decodeText(decodeURIComponent(core.encodeText(s)));
for (const s of [
  'top text?', 'a_b-c', '100%', '#1', 'a/b', 'back\\slash', '<html>', '~tilde', 'this & that',
  "it's", 'say "hi"', 'line one\nline two', 'zażółć gęślą jaźń', 'привет мир', 'emoji 🔥 👍🏻', ' leading', 'trailing ',
  '_', '-', '--', '__',
]) is(`round trip ${JSON.stringify(s)}`, roundTrip(s), s);

is('empty text is _', core.encodeText(''), '_');
is('encode spaces and escapes', core.encodeText('top text? 50% & more'), 'top_text~q_50~p_~a_more');
is('apostrophe is %27 (crawlers cut links at a bare \')', core.encodeText("don't"), 'don%27t');
is('decode _ alone is blank', core.decodeText('_'), '');
is('decode - alone is blank', core.decodeText('-'), '');
is('decode dashes as spaces', core.decodeText('one-two'), 'one two');
is("decode memegen's '' as a double quote", core.decodeText("say_''hi''"), 'say "hi"');
is('decode unknown ~ escape as is', core.decodeText('a~zb'), 'a~zb');
is('decode all ~ escapes', core.decodeText('~n~q~a~p~h~s~b~l~g~t'), '\n?&%#/\\<>~');

/* -------------------------------------------------------------------- colors */

is('named color', core.parseColor('red'), '#ff0000');
is('named color, any case and spaces', core.parseColor(' Yellow '), '#ffff00');
is('#rgb', core.parseColor('#F0a'), '#ff00aa');
is('rrggbb without #', core.parseColor('00FF00'), '#00ff00');
is('not a color', core.parseColor('notacolor'), null);
is('5 hex digits', core.parseColor('#12345'), null);
is('empty color', core.parseColor(''), null);
is('toHex falls back to white', core.toHex('nope'), '#ffffff');
check('white is light', core.isLight('#ffffff'));
check('black is not light', !core.isLight('#000000'));
check('yellow is light', core.isLight('#ffff00'));
check('blue is not light', !core.isLight('#0000ff'));

/* -------------------------------------------------------------- text casing */

const tf = (text, transform) => core.transformText({ text, transform });
is('upper', tf('hello', 'upper'), 'HELLO');
is('lower', tf('HeLLo', 'lower'), 'hello');
is('none', tf('HeLLo', 'none'), 'HeLLo');
is('mock skips spaces and punctuation', tf('hello, world', 'mock'), 'hElLo, WoRlD');
is('mock with non-Latin letters', tf('żółw', 'mock'), 'żÓłW');
is('missing text', tf(undefined, 'upper'), '');

/* -------------------------------------------------------------------- layout */

const measure = (s) => [...s].length * 10;

{
  const w = core.wrap('the quick brown fox', 100, measure);
  is('wrap greedily', w.lines, ['the quick', 'brown fox']);
  check('wrap: no word split', !w.broke);
}
is('wrap keeps newlines', core.wrap('a\nb c', 100, measure).lines, ['a', 'b c']);
is('wrap keeps blank lines', core.wrap('a\n\nb', 100, measure).lines, ['a', '', 'b']);
{
  const w = core.wrap('abcdefghijklmno', 50, measure);
  is('wrap splits a word wider than the box', w.lines, ['abcde', 'fghij', 'klmno']);
  check('wrap: reports the split', w.broke);
}

const layer = (o) => ({ ...core.TEXT_DEFAULTS, x: 0, y: 0, w: 300, h: 100, outline: 0, ...o });
const measureAt = (size) => (s) => [...s].length * size * 0.6;

{
  const L = layer({ text: 'one does not simply write a meme api' });
  const r = core.layoutText(L, measureAt);
  const widest = Math.max(...r.lines.map(measureAt(r.size)));
  check('auto size fits the box', r.lines.length * r.size * L.lineH <= L.h && widest <= L.w, `size ${r.size}, ${r.lines.length} lines, widest ${widest.toFixed(1)}`);
  const bigger = core.layoutText(L, measureAt).size + 2;
  const w = core.wrap(core.transformText(L), L.w, measureAt(bigger));
  check('auto size is close to the biggest that fits', w.broke || w.lines.length * bigger * L.lineH > L.h, `size ${r.size}`);
}
{
  const r = core.layoutText(layer({ text: 'hi', maxSize: 30 }), measureAt);
  check('maxSize caps a short word', r.size <= 30, `size ${r.size}`);
}
is('fixed size keeps its size', core.layoutText(layer({ text: 'hello', auto: false, size: 20 }), measureAt).size, 20);
is('blank text has no lines', core.layoutText(layer({ text: '   ' }), measureAt).lines, []);
{
  const cache = new Map();
  const L = layer({ text: 'cached' });
  const a = core.layoutText(L, measureAt, cache);
  check('layout cache returns the same result', core.layoutText(L, measureAt, cache) === a && cache.size === 1);
}

{
  const L = layer({ h: 100, lineH: 1, valign: 'top' });
  const top = core.lineLayout(L, 20, 2);
  check('top: first line starts at the top', Math.abs(top.ys[0] - (-50 + 10 + 0.8)) < 1e-9, `y ${top.ys[0]}`);
  const bottom = core.lineLayout({ ...L, valign: 'bottom' }, 20, 2);
  check('bottom: last line ends at the bottom', Math.abs(bottom.ys[1] - (50 - 10 + 0.8)) < 1e-9, `y ${bottom.ys[1]}`);
  const mid = core.lineLayout({ ...L, valign: 'middle' }, 20, 2);
  check('middle: lines are centred', Math.abs(mid.ys[0] + mid.ys[1] - 2 * 0.8) < 1e-9, `ys ${mid.ys}`);
  is('left align', core.lineLayout({ ...L, align: 'left' }, 20, 1).x, -150);
  is('right align', core.lineLayout({ ...L, align: 'right' }, 20, 1).x, 150);
  is('center align', core.lineLayout({ ...L, align: 'center' }, 20, 1).x, 0);
}

/* ----------------------------------------------------------------- templates */

{
  const ls = core.templateTextLayers({ lines: 2 }, 600, 400);
  is('no box data: two boxes, top and bottom', ls.map((l) => [l.y, l.h]), [[4, 80], [316, 80]]);
  is('no box data: Impact, white, black outline', ls.map((l) => [l.font, l.color, l.stroke]), [['impact', '#ffffff', '#000000'], ['impact', '#ffffff', '#000000']]);
  is('minLines adds boxes', core.templateTextLayers({ lines: 2 }, 600, 400, '', 4).length, 4);
}
{
  const t = { boxes: [[0.1, 0.2, 0.5, 0.25, 10, 'left', 'black', 'none', 'thin', { max: 0.1 }]], ex: ['hint text'] };
  const [l] = core.templateTextLayers(t, 1000, 800);
  is('box position and size', [l.x, l.y, l.w, l.h, l.rot], [100, 160, 500, 200, -10]);
  is('dark text gets a white outline', [l.color, l.stroke], ['#000000', '#ffffff']);
  is('thin font has no outline', l.outline, 0);
  is('box options', [l.align, l.transform, l.maxSize, l.hint], ['left', 'none', 80, 'hint text']);
  is("'template' font uses memegen's", [core.templateTextLayers(t, 1000, 800, 'template')[0].font, core.templateTextLayers(t, 1000, 800, 'template')[0].weight], ['titillium', 600]);
  is('picked font wins', core.templateTextLayers(t, 1000, 800, 'comic')[0].font, 'comic');
  is('unknown font falls back to Impact', core.templateTextLayers(t, 1000, 800, 'papyrus')[0].font, 'impact');
}
is('mock style', core.templateTextLayers({ boxes: [[0, 0, 1, 1, 0, 'center', 'white', 'mock']] }, 10, 10)[0].transform, 'mock');
is('animated template is a GIF', core.defaultExt({ animated: true }), 'gif');
is('still template is a JPG', core.defaultExt({}), 'jpg');

console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
