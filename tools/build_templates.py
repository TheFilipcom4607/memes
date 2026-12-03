#!/usr/bin/env python3
"""Rebuild templates.json.

Sources:
  * memegen   - api.memegen.link template list + each template's config.yml
                from the memegen repo (exact text box positions)
  * imgflip   - the public get_memes API (top 100, with box counts) and the
                popular / all-time template listing pages (names + image ids)

Templates that exist in both are kept once, using the memegen version since
it has real text positions. Output is ordered roughly by popularity.

    pip install pyyaml pillow
    python3 tools/build_templates.py            # default: 30 listing pages per sort
    python3 tools/build_templates.py --pages 5  # fewer imgflip templates
"""

import argparse
import html
import io
import json
import pathlib
import re
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import yaml
from PIL import Image

MEMEGEN_API = "https://api.memegen.link/templates"
MEMEGEN_RAW = "https://raw.githubusercontent.com/jacebrowning/memegen/main/templates/{}/config.yml"
# animated backgrounds; raw GitHub because jsDelivr refuses files from repos this big
MEMEGEN_GIF = "https://raw.githubusercontent.com/jacebrowning/memegen/main/templates/{}/default.gif"
IMGFLIP_API = "https://api.imgflip.com/get_memes"
IMGFLIP_LIST = "https://imgflip.com/memetemplates?page={page}{sort}"
OUT = pathlib.Path(__file__).resolve().parent.parent / "templates.json"
UA = "Mozilla/5.0 (meme-ui template sync)"

# Matching imgflip names to memegen is loose: a keyword phrase inside a longer
# name ("star wars" in "star wars yoda") can pick the wrong meme. Those matches
# only count when both images have about the same shape; otherwise both are kept.
SPLIT_PHRASE = 0.10
# phrase matches that really are the same picture, just cropped differently
SAME_PICTURE = {"types of headaches meme"}
# exact matches where imgflip has the usual layout and memegen a different one
# (more or fewer panels): keep both
LAYOUT_DIFFERS = {
    "inhaling seagull",                         # imgflip: 4 panels
    "hide the pain harold",                     # imgflip: 2 panels
    "mother ignoring kid drowning in a pool",   # imgflip: with the skeleton
    "this is fine",                             # imgflip: the 2-panel comic
    "you guys are getting paid",                # imgflip: single frame
}

# hand-made boxes for popular imgflip templates (keyed by imgflip image code).
# Box: [x, y, w, h, angle, align, color, style, font, {font, max}], relative to the image.
PANEL = {"font": "arial", "max": 0.07}
IMGFLIP_OVERRIDES = {
    # the classic Drake: text in the white panels on the right
    "30b1gx": {
        "id": "drake",
        "kw": ["Drakeposting", "Hotline Bling", "Drake"],
        "ex": ["left on unread", "left on read"],
        "boxes": [
            [0.52, 0.02, 0.46, 0.46, 0, "center", "black", "none", "thin", PANEL],
            [0.52, 0.52, 0.46, 0.46, 0, "center", "black", "none", "thin", PANEL],
        ],
    },
}


def panel(x, y, w, h):
    """black text as typed, for white areas and speech bubbles"""
    return [x, y, w, h, 0, "center", "black", "none", "thin", PANEL]


# popular imgflip templates whose plain top/bottom boxes cover text that is
# part of the picture, or don't fit the panels: [x, y, w, h] is white Impact
IMGFLIP_OVERRIDES.update({code: {"boxes": boxes} for code, boxes in {
    "3oevdk": [[0.05, 0.855, 0.9, 0.12, 0, "center", "white", "none", "thin", {"font": "roboto", "max": 0.055}]],  # Bernie: the rest of the subtitle
    "3lmzyx": [panel(0.15, 0.22, 0.31, 0.25), [0.52, 0.02, 0.46, 0.2]],  # UNO: the card, the player
    "5c7lwq": [[0.02, 0.33, 0.46, 0.16], [0.52, 0.33, 0.46, 0.16], [0.52, 0.83, 0.46, 0.16]],  # Anakin / Padme
    "2odckz": [panel(0.05, 0.53, 0.9, 0.2)],  # Marked safe from ___
    "1c1uej": [[0.02, 0.36, 0.96, 0.13], [0.02, 0.86, 0.46, 0.13], [0.52, 0.86, 0.46, 0.13]],  # Sad Pablo
    "54hjww": [[0.02, 0.24, 0.46, 0.22], [0.52, 0.24, 0.46, 0.22], [0.02, 0.82, 0.96, 0.16]],  # Trade offer
    "345v97": [panel(0.01, 0.0, 0.48, 0.2), panel(0.51, 0.0, 0.48, 0.2)],  # Woman yelling at cat
    "9ehk": [panel(0.02, 0.02, 0.4, 0.2), panel(0.52, 0.02, 0.46, 0.22)],  # Batman slapping Robin
    "145qvv": [[0.02, 0.7, 0.42, 0.28], [0.5, 0.05, 0.45, 0.22]],  # Squidward window
    "72epa9": [panel(0.27, 0.27, 0.68, 0.25)],  # 0 days without ___
    "46hhvr": [[0.6, 0.03, 0.38, 0.12], [0.25, 0.05, 0.33, 0.12], [0.0, 0.45, 0.45, 0.1], [0.25, 0.85, 0.5, 0.13]],  # Mother ignoring kid
    "1b42wl": [[0.05, 0.03, 0.9, 0.1], [0.05, 0.38, 0.9, 0.1], [0.05, 0.7, 0.9, 0.1]],  # Bike fall
    "43a45p": [panel(0.0, 0.0, 0.5, 0.12), panel(0.0, 0.8, 0.5, 0.19), panel(0.55, 0.05, 0.43, 0.22), panel(0.55, 0.8, 0.43, 0.19)],  # Buff Doge vs Cheems
    "4pn1an": [panel(0.3, 0.02, 0.68, 0.2)],  # They don't know
    "8tw3vb": [panel(0.0, 0.38, 0.3, 0.2), panel(0.6, 0.0, 0.4, 0.3), panel(0.72, 0.32, 0.28, 0.18)],  # Bell curve
    "2tzo2k": [[0.0, 0.02, 0.45, 0.18], [0.35, 0.4, 0.35, 0.14], [0.5, 0.55, 0.48, 0.14]],  # Soldier protecting child
    "38el31": [panel(0.02, 0.01 + 0.25 * i, 0.46, 0.23) for i in range(4)],  # Clown applying makeup
    "3eqjd8": [[0.02, 0.45, 0.36, 0.16], [0.4, 0.3, 0.36, 0.14], [0.6, 0.75, 0.38, 0.16]],  # Spider-Man triple
    "2oo7h0": [[0.0, 0.7, 0.32, 0.2], [0.33, 0.82, 0.45, 0.17]],  # Domino effect: big, small
    "m78d": [panel(0.28, 0.01, 0.34, 0.1), panel(0.03, 0.38, 0.22, 0.08), panel(0.3, 0.38, 0.18, 0.07), panel(0.58, 0.39, 0.28, 0.1)],  # Boardroom
    "29v4rt": [[0.0, 0.82, 0.3, 0.17], [0.7, 0.82, 0.3, 0.17]],  # Friendship ended: the names are in the picture
    "2reqtg": [[0.0, 0.03, 0.45, 0.15], [0.5, 0.35, 0.48, 0.14], [0.0, 0.84, 1.0, 0.15]],  # Flex tape
    "1w7ygt": [[0.02, 0.01 + 0.25 * i, 0.96, 0.08] for i in range(4)],  # Inhaling seagull
    "1nck6k": [panel(0.02, 0.02, 0.46, 0.46), panel(0.02, 0.52, 0.46, 0.46)],  # Sleeping Shaq
    "24zoa8": [panel(0.52, 0.04, 0.44, 0.43), panel(0.52, 0.54, 0.44, 0.43)],  # No / yes
    "434i5j": [[0.0, 0.1, 0.32, 0.12], [0.35, 0.02, 0.6, 0.12]],  # Train hitting school bus
    "2eeunw": [[0.0, 0.36, 0.48, 0.12], [0.5, 0.36, 0.48, 0.12], [0.0, 0.86, 0.48, 0.12], [0.5, 0.86, 0.48, 0.12]],  # Scooby-Doo mask reveal
    "3po4m7": [[0.0, 0.02, 0.4, 0.15], [0.35, 0.82, 0.6, 0.16]],  # Anime girl hiding from Terminator
    "1tkjq9": [[0.0, 0.75, 0.48, 0.22], [0.52, 0.75, 0.48, 0.22]],  # Spider-Man pointing
    "3nx72a": [panel(0.05, 0.2, 0.38, 0.25), [0.45, 0.85, 0.55, 0.14]],  # Grant Gustin over grave
    "2kbn1e": [panel(0.02, 0.01 + 0.13 * i, 0.96, 0.12) for i in range(3)],  # Surprised Pikachu
    "1qg8fp": [[0.08, 0.03, 0.4, 0.15], [0.47, 0.03, 0.25, 0.15], [0.74, 0.03, 0.24, 0.15]],  # Grim reaper knocking
    "1yxkcp": [[0.0, 0.55, 0.5, 0.25], [0.5, 0.02, 0.48, 0.25]],  # Blank nut button
    "2cjr7j": [[0.02, 0.6, 0.5, 0.15], [0.6, 0.02, 0.38, 0.2], [0.02, 0.84, 0.96, 0.15]],  # Is this a butterfly
    "1iruch": [panel(0.5, 0.02, 0.48, 0.46), panel(0.5, 0.52, 0.48, 0.46)],  # Drake (blank)
    "21zofh": [panel(0.5, 0.02, 0.48, 0.46), panel(0.5, 0.52, 0.48, 0.46)],  # Drake ("Yelling Beaver")
    "21tqf4": [panel(0.17, 0.56, 0.22, 0.28)],  # Scroll of truth: on the scroll
    "5youx3": [panel(0.03, 0.09, 0.94, 0.16)],  # When I'm in a ___ competition
    "2xytmc": [panel(0.0, 0.8, 0.32, 0.14)],  # Feelings of power: the long bar
    "2equ7w": [[0.02, 0.02, 0.96, 0.15], panel(0.14, 0.61, 0.74, 0.26)],  # Tap the sign: the sign
    "s2zxn": [[0.02, 0.02, 0.96, 0.15], panel(0.3, 0.6, 0.36, 0.3)],  # Wolverine: the photo
    "7wxtd1": [panel(0.58, 0.15, 0.4, 0.17), panel(0.58, 0.82, 0.4, 0.17)],  # Borat chat: next to the bubbles
    "59c1hh": [panel(0.02, 0.02, 0.46, 0.38), panel(0.52, 0.02, 0.46, 0.38)],  # Teacher's copy
    "43iacv": [panel(0.3, 0.4, 0.38, 0.45)],  # Patrick's to-do list
    "38yapg": [[0.02, 0.02, 0.46, 0.2], [0.52, 0.02, 0.46, 0.2]],  # Toy Story: the subtitle is in the picture
    "50x2l1": [[0.0, 0.02, 0.4, 0.3], [0.52, 0.52, 0.46, 0.25]],  # Why can't you just be normal
    "4lts08": [panel(0.05, 0.66, 0.9, 0.3)],  # Never ask a woman her age
    "31n0zu": [panel(0.02, 0.02, 0.5, 0.46), panel(0.02, 0.52, 0.5, 0.46)],  # Oh yeah / oh no
    "4uittl": [[0.12, 0.12, 0.45, 0.2], [0.55, 0.8, 0.43, 0.18]],  # Damn got hands
    "4g4ku3": [panel(0.29, 0.045, 0.24, 0.09), panel(0.29, 0.515, 0.24, 0.09)],  # Hello human resources: the empty bubbles
    "wxica": [[0.02, 0.02, 0.5, 0.22], [0.02, 0.78, 0.96, 0.2]],  # This is fine: not over the bubble
    "grr": [panel(0.56, 0.05, 0.41, 0.15), panel(0.58, 0.38, 0.39, 0.14)],  # The Rock driving: the bubbles
    "1ii4oc": [[0.02, 0.02, 0.96, 0.15], panel(0.68, 0.37, 0.24, 0.28)],  # Trump bill signing: the page
    "23znef": [panel(0.02, y, 0.41, h) for y, h in ((0.01, 0.22), (0.25, 0.24), (0.51, 0.21), (0.74, 0.25))],  # McMahon: white column
    "55ian8": [[0.02, 0.22, 0.46, 0.16], [0.52, 0.22, 0.46, 0.16]],  # Trade offer (TikTok): under i / you receive
    "2bc2vf": [panel(0.09, 0.1, 0.29, 0.31)],  # Spongebob burning paper: the paper
    "7auxhl": [[0.36, 0.47, 0.6, 0.12], [0.25, 0.63, 0.7, 0.14]],  # My body is a machine: the blanks
    "6u6ylb": [[0.04, 0.3, 0.92, 0.6]],  # Live reaction: the screen, not the banner
    "40qhlp": [panel(0.35, 0.07, 0.24, 0.28)],  # If those kids could read: the sign
    "3vxl21": [[0.03, 0.02, 0.94, 0.18]],  # Doof nickel: the subtitle is in the picture
    "7stvln": [[0.3, 0.1, 0.68, 0.12, 0, "left", "black", "none", "thin", PANEL]],  # Really? right in front of my ___
    "8c9dbh": [panel(0.42, 0.11, 0.29, 0.31)],  # Man holding cardboard sign: the sign
    "1ooaki": [panel(0.02, 0.22, 0.46, 0.76), panel(0.54, 0.22, 0.44, 0.76)],  # Who would win
    "4jx0x8": [panel(0.01, 0.57, 0.19, 0.42), panel(0.73, 0.62, 0.26, 0.37)],  # Friendship ended with X: the white patches
    "372syy": [[0.02, 0.02, 0.96, 0.15], panel(0.58, 0.575, 0.35, 0.11)],  # Empty stonks: the white blob
    "3umnr3": [panel(0.02, 0.76, 0.46, 0.22), panel(0.52, 0.76, 0.46, 0.22)],  # Soyboy vs chad
    "34vt4i": [panel(0.14, 0.03, 0.35, 0.14), panel(0.51, 0.02, 0.24, 0.2), panel(0.03, 0.5, 0.46, 0.16)],  # Brain before sleep: bubbles
    "392xtu": [panel(0.02, 0.02, 0.96, 0.21)],  # Ight imma head out: the subtitle is in the picture
    "43plhr": [panel(0.02, 0.02, 0.44, 0.46), panel(0.02, 0.52, 0.44, 0.46)],  # Happy shock: white panels
    "271ps6": [panel(0.03, 0.51, 0.94, 0.13)],  # Hard to swallow pills: not over the label
    "2w7sre": [[0.02, 0.6, 0.46, 0.15], [0.52, 0.6, 0.46, 0.15]],  # Two wolves: one each
    "1yt2dz": [panel(0.02, 0.02, 0.45, 0.5), panel(0.02, 0.56, 0.45, 0.42)],  # I sleep / real shit: white panels
    "54d9lj": [[0.02, 0.02, 0.46, 0.2], [0.52, 0.02, 0.46, 0.2], [0.15, 0.84, 0.7, 0.14]],  # Two paths: castles, the kid
    "2qkodw": [[0.02, 0.02, 0.96, 0.15], [0.15, 0.655, 0.7, 0.1]],  # Millionaire: the question
    "7hyh5e": [[0.09, 0.02, 0.89, 0.27, 0, "left", "black", "none", "thin", PANEL]],  # Cat looks inside: greentext
}.items()})
# example text for popular templates, one entry per text box (imgflip's API has
# none); several reused from the docs page's example memes
EXAMPLES = {
    "3lmzyx": ["buy a custom domain", "ME"],  # UNO draw 25
    "3oevdk": ["for your financial support"],  # the image already says "I am once again asking"
    "3pdf2w": ["i am once again asking", "for your financial support"],
    "5c7lwq": ["we'll rewrite it later", "we'll rewrite it later, right?", "we'll rewrite it later, right?"],
    "2odckz": ["monday mornings"],
    "1c1uej": ["waiting for my d4kc to arrive", "day one", "day nine"],
    "2fm6x": ["me waiting for the build to finish", "still waiting"],
    "54hjww": ["a funny meme", "SHOUT-OUT ON THE HOME PAGE", "email me\nfm@thefilip.com"],
    "345v97": ["your app is slop", "you dont have to use it"],
    "21uy0f": ["y'all got any more of that", "paid time off"],
    "9ehk": ["can we fix the flaky test first?", "*SLAP*"],
    "145qvv": ["PEOPLE IN THE EU", "everyone else when ai"],
    "72epa9": ["me pushing to main on friday"],
    "3gdsh1": ["me, mid-deploy", "'the database is under attack'"],
    "46hhvr": ["a new side project", "me", "my actual deadlines", "all my other side projects"],
    "1b42wl": ["me", "*writes 2,000 lines with no tests*", "why would it have bugs?"],
    "8d317n": ["when the tests pass on the first run", "absolute cinema"],
    "2xscjb": ["i do open source for the experience", "you guys are getting paid?"],
    "43a45p": ["2015: reads the error message", "fixes it in one try", "2026: asks ai", "fixes it in one try"],
    "1wz1x": ["this is where i would put my domain for this project", "if i had one"],
    "wxica": ["this is fine", "prod is down"],
    "64sz4u": ["no bitches??"],
    "gk5el": ["when the demo works", "and nobody knows why"],
    "4pn1an": ["they don't know i wrote this in excel"],
    "19vcz0": ["expert: this legacy code is priceless", "best i can do is a one-line comment"],
    "8tw3vb": ["just deploy it", "deploy with a canary, a runbook and 4 approvals", "just deploy it"],
    "1tl71a": ["i bet he's thinking about other women", "if a fly loses its wings, is it a walk?"],
    "2gnnjh": ["when you roast the code and its author joins the call"],
    "2tzo2k": ["friday change requests", "me", "the release"],
    "38el31": ["she leaves me on read", "i text 'hey' again", "she replies 'k'", "i book us concert tickets"],
    "3eqjd8": ["the frontend", "the backend", "the config file"],
    "3i7p": ["the 5-minute fix in my head", "*imagination*"],
    "2oo7h0": ["one 'quick' config change", "three weeks of incidents"],
    "m78d": ["print", "console.log", "debugger", "deleting the code"],
    "29v4rt": ["javascript", "typescript"],
    "2reqtg": ["me", "the prod outage", "*restarts it*"],
    "1e7ql7": ["me: i'll save this money", "me to me: buy the keyboard"],
    "1w7ygt": ["me: minding my business", "someone: 'we need to talk'", "*inhales*", "AAAAAAA"],
    "1nck6k": ["a 9am meeting", "the 2am deploy"],
    "24zoa8": ["updating the readme", "shipping on a friday"],
    "434i5j": ["my weekend plans", "the production incident"],
    "2eeunw": ["mystery bug", "let's see who you really are", "me, last week", "i knew it"],
    "58eyvu": ["opens a pr at 5pm", "where reviewers?"],
    "3po4m7": ["me", "my unread emails"],
    "4acd7j": ["when someone else's code breaks", "and mine is untouched"],
    "3kwur5": ["all my homies hate", "merge conflicts"],
    "1tkjq9": ["frontend blaming backend", "backend blaming frontend"],
    "3vfrmx": ["me: all tests pass", "the flaky test in ci:"],
    "1op9wy": ["'we're going to rewrite this from scratch'", "*goosebumps*"],
    "3nx72a": ["me, deleting the 200-line 'fix'", "the 2-line fix that worked"],
    "2kbn1e": ["me: skips writing tests", "the bug: shows up in prod", "*surprised*"],
    "1qg8fp": ["adobe flash", "internet explorer", "your favorite framework"],
    "27qxmb": ["after deleting one line of css", "i'm something of a scientist myself"],
    "1bhw": ["grandma finds the internet", "'how do i print my facebook'"],
    "1itoun": ["me explaining the outage timeline", "and how it was definitely dns"],
    "65939r": ["no bitches?"],
    "1yxkcp": ["me at 2am", "'one more episode'"],
    "7b51kw": ["don't look now, but", "a second failing test has just hit"],
    "2cjr7j": ["is this observability?", "a console.log", "junior dev"],
    "1iruch": ["writing tests", "shipping on friday"],
    "5o32tt": ["you test in prod", "i test in prod but call it a canary", "we are not the same"],
    "bwu6w": ["me staring at the flaky test", "c'mon do something"],
    "39t1o": ["found the same bug in a coworker's pr", "that i 'fixed' last month"],
    "54d9lj": ["rewriting it in rust", "shipping the feature", "me after one rust tutorial"],
    "21tqf4": ["the bug was in your code"],
    "hmt3v": ["steals one fry", "look at me, i'm the lunch now"],
    "8k0sa": ["someone: 'can we ship today?'", "ship it, we must not"],
    "44eggm": ["my production incident", "our production incident"],
    "hlmst": ["asks one question in the meeting", "look at me, i'm the tech lead now"],
    "grr": ["we're about to crash!!", "i've never seen star wars"],
    "5youx3": ["overthinking"],  # the baked text says "when I'm in a ___ competition"
}
for code, ex in EXAMPLES.items():
    IMGFLIP_OVERRIDES.setdefault(code, {})["ex"] = ex
# memegen's own example texts that plug memegen itself: replace them
MEMEGEN_EXAMPLES = {
    "patrick": ["why don't we take all the bugs", "and push them somewhere else"],
}
# memegen templates that need a new id (handed to an override above) or a name
# that tells them apart from the imgflip version: id -> (new id, new name)
MEMEGEN_RENAME = {
    "drake": ("drake-vertical", "Drakeposting (vertical)"),
    "harold": ("harold", "Hide the Pain Harold (1 panel)"),
    "pool": ("pool", "Mother Ignoring Kid Drowning (1 panel)"),
    "seagull": ("seagull", "Inhaling Seagull (2 panels)"),
    "fine": ("fine", "This is Fine (animated)"),
}


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


def norm(s):
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def slug(s):
    return norm(s).replace(" ", "-")[:60] or "template"


def image_ratio(url):
    """width / height from the first bytes of a JPEG or PNG (no PIL needed)"""
    try:
        b = get(url)
    except Exception as e:  # noqa: BLE001
        print(f"  ! size {url}: {e}", file=sys.stderr)
        return None
    if b[:8] == b"\x89PNG\r\n\x1a\n":
        w, h = int.from_bytes(b[16:20], "big"), int.from_bytes(b[20:24], "big")
        return w / h if h else None
    i = 2
    while i + 9 < len(b):
        if b[i] != 0xFF:
            i += 1
            continue
        m = b[i + 1]
        if 0xC0 <= m <= 0xCF and m not in (0xC4, 0xC8, 0xCC):
            h, w = int.from_bytes(b[i + 5:i + 7], "big"), int.from_bytes(b[i + 7:i + 9], "big")
            return w / h if h else None
        i += 2 + int.from_bytes(b[i + 2:i + 4], "big")
    return None


# ------------------------------------------------------------------ memegen

def memegen_config(tid):
    try:
        return yaml.safe_load(get(MEMEGEN_RAW.format(tid))) or {}
    except Exception as e:  # noqa: BLE001
        print(f"  ! memegen {tid}: {e}", file=sys.stderr)
        return {}


def box(t):
    w = float(t.get("scale_x", 1))
    return [
        round(min(float(t.get("anchor_x", 0)), 1 - w), 4),  # some run off the right edge (balloon)
        round(float(t.get("anchor_y", 0)), 4),
        round(float(t.get("scale_x", 1)), 4),
        round(float(t.get("scale_y", 0.2)), 4),
        round(float(t.get("angle", 0)), 2),
        t.get("align", "center"),
        t.get("color", "white"),
        t.get("style", "upper"),
        t.get("font", "thick"),
    ]


def memegen():
    templates = json.loads(get(MEMEGEN_API))
    with ThreadPoolExecutor(16) as pool:
        configs = list(pool.map(memegen_config, [t["id"] for t in templates]))
    out = []
    for t, c in zip(templates, configs):
        out.append({
            "id": t["id"],
            "name": t["name"],
            "kw": [k for k in (t.get("keywords") or []) if k],
            "img": t["blank"],
            "ex": t.get("example", {}).get("text", []),
            "boxes": [box(x) for x in (c.get("text") or [])][: max(t["lines"], 1)],
        })
        if "animated" in (t.get("styles") or []):
            out[-1]["anim"] = MEMEGEN_GIF.format(t["id"])
        if t["id"] in MEMEGEN_RENAME:
            out[-1]["id"], out[-1]["name"] = MEMEGEN_RENAME[t["id"]]
        if out[-1]["id"] in MEMEGEN_EXAMPLES:
            out[-1]["ex"] = MEMEGEN_EXAMPLES[out[-1]["id"]]
    print(f"memegen: {len(out)}")
    return out


# ------------------------------------------------------------------ imgflip

def imgflip_api():
    data = json.loads(get(IMGFLIP_API))["data"]["memes"]
    out = []
    for m in data:
        code, ext = m["url"].rsplit("/", 1)[1].rsplit(".", 1)
        if ext == "gif":
            continue
        out.append({"code": code, "name": m["name"], "img": m["url"], "lines": m["box_count"]})
    print(f"imgflip api: {len(out)}")
    return out


def top_band_boxes(code, lines):
    """Boxes for a template with a blank white strip above the picture
    ("my aunts wedding", Jarvis): black text in the strip, side by side when
    the picture below is two photos and there are two lines. Else None."""
    try:
        im = Image.open(io.BytesIO(get(f"https://i.imgflip.com/4/{code}.jpg"))).convert("L")
    except Exception as e:  # noqa: BLE001
        print(f"  ! band {code}: {e}", file=sys.stderr)
        return None
    im = im.resize((100, max(1, round(100 * im.height / im.width))))
    w, h = im.size
    px = im.load()
    rows = 0
    while rows < h and sum(px[x, rows] > 225 for x in range(w)) >= 0.97 * w:
        rows += 1
    band = round(rows / h, 3)
    if not 0.1 <= band <= 0.5:
        return None
    # the picture must start right under the strip, edge to edge (not a drawing on white)
    if sum(px[x, y] > 225 for y in range(rows + 1, min(h, rows + 4)) for x in range(w)) > 0.3 * 3 * w:
        return None
    if lines >= 2:
        # two photos side by side: a sharp vertical seam near the middle, top to bottom
        seam = max(sum(abs(px[x, y] - px[x + 1, y]) > 25 for y in range(rows, h)) / (h - rows) for x in range(40, 60))
        if seam > 0.6:
            return [panel(0.01, 0.01, 0.48, round(band - 0.02, 3)), panel(0.51, 0.01, 0.48, round(band - 0.02, 3))]
    return [panel(0.02, 0.01, 0.96, round(band - 0.02, 3))]


BOX_RE = re.compile(
    r'<h3 class="mt-title">\s*<a [^>]*>([^<]+)</a>.*?src="//i\.imgflip\.com/4/(\w+)\.(jpg|png|gif)"',
    re.S,
)


def imgflip_pages(pages):
    out = []
    for sort in ("", "&sort=top-all-time"):
        for page in range(1, pages + 1):
            try:
                body = get(IMGFLIP_LIST.format(page=page, sort=sort)).decode("utf-8", "replace")
            except Exception as e:  # noqa: BLE001
                print(f"  ! imgflip page {page}{sort}: {e}", file=sys.stderr)
                break
            found = BOX_RE.findall(body)
            if not found:
                break
            for name, code, ext in found:
                if ext == "gif":  # animated, skip
                    continue
                # full-size image is usually .jpg; the app falls back to .png
                out.append({"code": code, "name": html.unescape(name).strip(), "img": f"https://i.imgflip.com/{code}.jpg", "lines": 2})
            time.sleep(0.4)  # be polite
    print(f"imgflip listing: {len(out)} (before dedupe)")
    return out


# ------------------------------------------------------------------ merge

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pages", type=int, default=30, help="imgflip listing pages per sort order (40 templates each)")
    args = ap.parse_args()

    mg = memegen()
    top = imgflip_api()
    extra = imgflip_pages(args.pages) if args.pages > 0 else []

    # names / keywords that identify each memegen template
    exact = {}
    phrases = []
    for t in mg:
        for s in [t["name"], *t["kw"]]:
            n = norm(s)
            if n:
                exact.setdefault(n, t)
                if " " in n:  # multi-word keywords can match inside longer names
                    phrases.append((n, t))

    def memegen_match(name):
        """(memegen template, how) or (None, None)"""
        n = norm(name)
        if n in exact:
            return exact[n], "exact"
        for p, t in phrases:
            if f" {p} " in f" {n} ":
                return t, "phrase"
        # shorter imgflip name inside a longer memegen name ("ancient aliens" / "ancient aliens guy")
        if " " in n and len(n) >= 10:
            for t in mg:
                if f" {n} " in f" {norm(t['name'])} ":
                    return t, "contained"
        return None, None

    # compare image shapes of every matched pair (thumbnails are enough)
    pairs = {}
    for m in top + extra:
        t, how = memegen_match(m["name"])
        if t and m["code"] not in pairs:
            pairs[m["code"]] = (m, t, how)
    urls = {u for m, t, _ in pairs.values() for u in (f"https://i.imgflip.com/4/{m['code']}.jpg", t["img"] + "?width=200")}
    with ThreadPoolExecutor(16) as pool:
        ratios = dict(zip(urls, pool.map(image_ratio, urls)))
    split = set()
    for code, (m, t, how) in pairs.items():
        a, b = ratios[f"https://i.imgflip.com/4/{code}.jpg"], ratios[t["img"] + "?width=200"]
        n = norm(m["name"])
        if code in IMGFLIP_OVERRIDES or n in LAYOUT_DIFFERS:
            why = "listed"
        elif how != "exact" and a and b and abs(a - b) / a > SPLIT_PHRASE and n not in SAME_PICTURE:
            why = f"{how} match, shapes {a:.2f} vs {b:.2f}"
        else:
            continue
        split.add(code)
        print(f"  kept apart: imgflip {m['name']!r} / memegen {t['id']} ({why})")

    # imgflip templates without hand-made boxes: look for a white strip on top
    todo = list({m["code"]: m for m in top + extra if "boxes" not in IMGFLIP_OVERRIDES.get(m["code"], {})}.values())
    with ThreadPoolExecutor(16) as pool:
        bands = dict(zip([m["code"] for m in todo], pool.map(lambda m: top_band_boxes(m["code"], m["lines"]), todo)))
    print(f"white strip on top: {sum(1 for b in bands.values() if b)} of {len(todo)}")

    out, seen_codes, seen_names, used_mg = [], set(), set(), set()
    imgflip_names = set()
    used_ids = {t["id"] for t in mg}  # imgflip slugs must not collide with memegen ids

    def add(t):
        out.append(t)
        used_ids.add(t["id"])
        seen_names.add(norm(t["name"]))

    def add_imgflip(m):
        if m["code"] in seen_codes:
            return
        seen_codes.add(m["code"])
        apart = m["code"] in split
        t, _ = memegen_match(m["name"])
        if t and not apart:
            if t["id"] not in used_mg:
                used_mg.add(t["id"])
                add(t)
            return
        if norm(m["name"]) in imgflip_names or (norm(m["name"]) in seen_names and not apart):
            return
        imgflip_names.add(norm(m["name"]))
        o = IMGFLIP_OVERRIDES.get(m["code"], {})
        tid = o.get("id") or slug(m["name"])
        if tid in used_ids:
            tid = f"{tid}-{m['code']}"
        t = {
            "id": tid,
            "name": m["name"],
            "img": m["img"],
            "th": f"https://i.imgflip.com/4/{m['code']}.jpg",
            "lines": m["lines"],
            "src": "imgflip",
        }
        for k in ("kw", "ex", "boxes"):
            if k in o:
                t[k] = o[k]
        if "boxes" not in t and bands.get(m["code"]):
            t["boxes"] = bands[m["code"]]
        add(t)

    for m in top:            # most popular first
        add_imgflip(m)
    for t in mg:             # then the rest of memegen (they have positioned boxes)
        if t["id"] not in used_mg:
            used_mg.add(t["id"])
            add(t)
    for m in extra:          # then the long tail
        add_imgflip(m)

    OUT.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False))
    print(f"wrote {len(out)} templates to {OUT}")


if __name__ == "__main__":
    main()
