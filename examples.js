/*
 * Example memes: the docs' quick start and playground pick from these at
 * random, and tools/build_gallery.js turns them into gallery.html (plus the
 * image entries in sitemap.xml) so search engines can see all of them.
 * After changing this list, run: node tools/build_gallery.js
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MemeExamples = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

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

  // one flat list; project memes carry their project
  const ALL = MEMES.map((m) => Object.assign([...m], { project: null }));
  for (const p of PROJECTS) for (const m of p.memes) ALL.push(Object.assign([...m], { project: p }));

  // the docs' image path for an example: fine plays as a GIF, the rest are JPEGs
  const ext = (id) => (id === 'fine' ? 'gif' : 'jpg');

  return { MEMES: ALL, PROJECTS, ext };
});
