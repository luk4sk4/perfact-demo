"""Hace los dos PDF inventados de la demo y apunta dónde está cada frase que se cita.

    uv run --project research python demo/papers/make.py
"""

import io
import json
import unicodedata
from pathlib import Path

import pymupdf

HERE = Path(__file__).parent
CSS = """
body { font-family: serif; font-size: 10.5pt; line-height: 1.42; color: #1a1c20; }
.top { font-family: sans-serif; font-size: 8pt; color: #1238d6; }
h1 { font-size: 18pt; line-height: 1.2; margin: 12pt 0 6pt; }
h2 { font-size: 12pt; margin: 13pt 0 3pt; }
p { margin: 0 0 7pt; }
.by { font-size: 10pt; color: #454a50; }
td, th { font-size: 9.5pt; padding: 2pt 14pt 2pt 0; text-align: left; }
"""
TOP = '<p class="top">INVENTED PAPER for the PERFACT demo. Nobody ran this experiment and nobody wrote this article.</p>'

PAPERS = {
    1: {
        "file": "basil.pdf",
        "body": """
<h1>Daily speech and basil growth: a randomized greenhouse trial</h1>
<p class="by">I. Vega-Loren, C. Okoye and M. Brandt. Journal of Imaginary Botany 12(3), 2023.</p>
<h2>Abstract</h2>
<p>We read aloud to basil for ten minutes a day during eight weeks. Plants that were read to grew 11% taller than silent controls, a small but consistent difference. Leaf count did not change. We discuss what a gardener can and cannot conclude from this.</p>
<h2>1. Introduction</h2>
<p>People have talked to their plants for as long as they have kept them indoors. The habit is easy to mock and surprisingly hard to test: whoever talks to a plant also looks at it, moves it towards the window and remembers to water it. A fair test has to separate the voice from everything that comes with it.</p>
<p>We asked a narrow question. If light, water and handling are identical, does a daily dose of human speech change how tall basil grows?</p>
<h2>2. Methods</h2>
<p>We assigned 240 basil plants at random to three rooms with identical light and automatic watering. In the first room a recorded voice read a novel for ten minutes every morning. In the second room the same loudspeaker was switched on without sound. The third room had no loudspeaker.</p>
<p>Nobody entered the rooms while the recording was playing. Height was measured every Monday by two people who did not know which room each plant came from. The analysis plan was written before the first seed was sown.</p>
<h2>3. Results</h2>
<p>After eight weeks the plants in the speech room were on average 11% taller than those in the silent rooms (95% interval, 6% to 16%). The two silent rooms did not differ from each other.</p>
<table>
<tr><th>Room</th><th>Plants</th><th>Mean height</th><th>Leaves</th></tr>
<tr><td>Speech</td><td>80</td><td>34.4 cm</td><td>41</td></tr>
<tr><td>Silent loudspeaker</td><td>80</td><td>31.0 cm</td><td>40</td></tr>
<tr><td>No loudspeaker</td><td>80</td><td>30.9 cm</td><td>41</td></tr>
</table>
<p>The number of leaves was the same in the three rooms, so taller plants did not mean a larger harvest. The difference appeared in the third week and stayed roughly constant until the end.</p>
<h2>4. Limitations</h2>
<p>We tested a single variety of basil in one greenhouse. We cannot tell whether the plants responded to speech itself or simply to sound at that volume, because we did not include a room with noise. We also used one voice and one novel, which none of the authors would recommend.</p>
<h2>5. Conclusion</h2>
<p>Ten minutes of speech a day made basil slightly taller and no more productive. It is a pleasant habit with a modest effect. Anyone who wants more leaves should look at the light first.</p>
""",
    },
    2: {
        "file": "noise.pdf",
        "body": """
<h1>Sound without words: white noise matches speech in tomato seedlings</h1>
<p class="by">S. Halvorsen and T. Rey. Annals of Invented Horticulture 7(1), 2021.</p>
<h2>Abstract</h2>
<p>Is there anything special about the human voice? We exposed tomato seedlings to speech, to white noise and to silence. Seedlings exposed to white noise grew as much as those exposed to speech. Sound helped a little; words did not.</p>
<h2>1. Introduction</h2>
<p>Earlier work compared speech with silence and credited the result to the voice. That comparison leaves out the simplest explanation: any sound of similar loudness might do the same. We added the missing group.</p>
<h2>2. Methods</h2>
<p>Three trays of 60 seedlings each received speech, white noise or silence for fifteen minutes a day during five weeks. Speech and noise were matched in loudness at 65 decibels, measured at leaf height. Trays changed places every two days so that no group kept the best spot.</p>
<h2>3. Results</h2>
<p>Seedlings in the noise group gained 9.8 cm and those in the speech group gained 9.6 cm, a difference well within measurement error. Both groups grew more than the silent group, which gained 8.9 cm.</p>
<p>We found no sign that the content of the speech mattered. Compliments and tax regulations produced the same seedlings.</p>
<h2>4. Discussion</h2>
<p>The plants seem to respond to vibration, not to conversation. This does not make talking to them useless, but it does mean that a fan or a radio would probably achieve the same.</p>
<h2>5. Limitations</h2>
<p>Five weeks is a short time, and seedlings are not adult plants. We did not measure fruit, which is what most people want from a tomato.</p>
""",
    },
}

QUOTES = {
    1: {
        "Plants that were read to grew 11% taller than silent controls, a small but consistent difference.": "Abstract",
        "After eight weeks the plants in the speech room were on average 11% taller than those in the silent rooms": "3. Results",
        "We assigned 240 basil plants at random to three rooms with identical light and automatic watering.": "2. Methods",
        "We cannot tell whether the plants responded to speech itself or simply to sound at that volume, because we did not include a room with noise.": "4. Limitations",
        "The number of leaves was the same in the three rooms, so taller plants did not mean a larger harvest.": "3. Results",
        "We tested a single variety of basil in one greenhouse.": "4. Limitations",
        "Height was measured every Monday by two people who did not know which room each plant came from.": "2. Methods",
        "Ten minutes of speech a day made basil slightly taller and no more productive.": "5. Conclusion",
    },
    2: {
        "Seedlings in the noise group gained 9.8 cm and those in the speech group gained 9.6 cm, a difference well within measurement error.": "3. Results",
        "Three trays of 60 seedlings each received speech, white noise or silence for fifteen minutes a day during five weeks.": "2. Methods",
        "The plants seem to respond to vibration, not to conversation.": "4. Discussion",
        "We found no sign that the content of the speech mattered.": "3. Results",
        "Five weeks is a short time, and seedlings are not adult plants.": "5. Limitations",
    },
}


def build(body: str) -> bytes:
    out = io.BytesIO()
    writer = pymupdf.DocumentWriter(out)
    story = pymupdf.Story(TOP + body, user_css=CSS)
    page, more = pymupdf.paper_rect("a4"), True
    while more:
        device = writer.begin_page(page)
        more, _ = story.place(page + (72, 56, -72, -64))
        story.draw(device)
        writer.end_page()
    writer.close()
    return out.getvalue()


def find(doc: pymupdf.Document, quote: str) -> list[dict]:
    """Un rectángulo por línea, comparando palabra a palabra (la frase puede cambiar de línea o de página)."""
    words = [(p.number + 1, w) for p in doc for w in p.get_text("words")]
    want = quote.split()
    for i in range(len(words) - len(want) + 1):
        hit = words[i:i + len(want)]
        got = [unicodedata.normalize("NFKC", w[4]) for _, w in hit]  # el PDF junta «ff» en una sola letra
        if got[:-1] == want[:-1] and got[-1].rstrip(".") == want[-1].rstrip("."):
            lines: dict[tuple, pymupdf.Rect] = {}
            for page, w in hit:
                key = (page, *w[5:7])
                lines[key] = lines.get(key, pymupdf.Rect(w[:4])) | pymupdf.Rect(w[:4])
            return [{"page": key[0], "rect": [round(v, 1) for v in r]} for key, r in lines.items()]
    raise SystemExit(f"No está en el PDF: {quote}")


places = {}
for pid, paper in PAPERS.items():
    doc = pymupdf.open(stream=build(paper["body"]), filetype="pdf")
    doc.set_metadata({"title": "Invented paper for the PERFACT demo"})
    doc.save(HERE / paper["file"], garbage=4, deflate=True, clean=True)
    places[pid] = {"sizes": [[round(p.rect.width), round(p.rect.height)] for p in doc], "quotes": {}}
    for quote, section in QUOTES[pid].items():
        rects = find(doc, quote)
        places[pid]["quotes"][quote] = {"page": rects[0]["page"], "section": section, "rects": rects}
(HERE / "places.json").write_text(json.dumps(places, indent=1, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
print({pid: len(p["sizes"]) for pid, p in places.items()}, "páginas")
