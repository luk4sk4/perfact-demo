"""Leer un PDF: palabras con su posición, fragmentos, identidad y resaltado de citas.

Se usa PyMuPDF (sin Docker ni GROBID): da cada palabra con su caja y su página en orden
de lectura, también en papers a dos columnas. Con eso:
- el texto se parte en fragmentos que recuerdan qué palabras cubren;
- una cita verificada se convierte en rectángulos sobre la página, para resaltarla.
"""

from __future__ import annotations

import hashlib
import json
import re
import zlib
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

import pymupdf

from .db import DB
from .papers import ARXIV_RE, DOI_RE, clean_arxiv, clean_doi
from .quotes import Haystack, Match

CHUNK_WORDS = 260
CHUNK_MAX = 340

# [página (1..n), x0, y0, x1, y1, texto, bloque, línea]
Word = tuple[int, float, float, float, float, str, int, int]


class PdfError(RuntimeError):
    pass


@dataclass
class Parsed:
    sha: str
    pages: int
    page_sizes: list[tuple[float, float]]
    words: list[Word]
    chunks: list[dict[str, Any]]  # {ord, page, section, w_start, w_end, text}
    title_guess: str | None
    doi: str | None
    arxiv_id: str | None


_HEADING = re.compile(
    r"^(?:(?:\d{1,2}|[IVX]{1,5})\.?(?:\d{1,2}\.?)*\s+)?"
    r"(abstract|introduction|related work|background|preliminaries|problem (?:statement|formulation)|"
    r"method(?:s|ology)?|approach|experiments?|experimental (?:setup|results)|evaluation|results|"
    r"discussion|limitations|conclusions?|future work|appendix|acknowledg(?:e)?ments?|references|bibliography)"
    r"(?:\s+and\s+[a-z ]+)?\s*$", re.I)
_NUMBERED = re.compile(r"^(?:\d{1,2}(?:\.\d{1,2})*\.?|[IVX]{1,5}\.)\s+[A-Z][A-Za-z\- ,:]{2,60}$")
_SECTION_ES = {"references": "Referencias", "bibliography": "Referencias"}


def parse(data: bytes) -> Parsed:
    try:
        doc = pymupdf.open(stream=data, filetype="pdf")
    except Exception as exc:  # PyMuPDF lanza varios tipos según el daño
        raise PdfError("No se puede abrir el PDF (¿está dañado?).") from exc
    if doc.needs_pass:
        raise PdfError("El PDF está protegido con contraseña.")
    words: list[Word] = []
    sizes: list[tuple[float, float]] = []
    for number, page in enumerate(doc, start=1):
        sizes.append((round(page.rect.width, 1), round(page.rect.height, 1)))
        for x0, y0, x1, y1, text, block, line, _ in page.get_text("words", sort=False):
            if text.strip():
                words.append((number, round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1), text, block, line))
    if len(words) < 80:
        raise PdfError("El PDF no tiene texto que se pueda leer (parece escaneado, sin OCR).")
    first_pages = " ".join(w[5] for w in words if w[0] <= 2)
    meta_title = (doc.metadata or {}).get("title") or ""
    parsed = Parsed(
        sha=hashlib.sha256(data).hexdigest(), pages=doc.page_count, page_sizes=sizes, words=words,
        chunks=make_chunks(words), title_guess=_title(doc, meta_title),
        doi=_first_doi(first_pages), arxiv_id=_first_arxiv(first_pages) or _arxiv_stamp(doc))
    doc.close()
    return parsed


def _first_doi(text: str) -> str | None:
    for m in DOI_RE.finditer(text):
        doi = clean_doi(m.group(1))
        if doi and "arxiv" not in doi:
            return doi
    return None


def _first_arxiv(text: str) -> str | None:
    m = ARXIV_RE.search(text)
    return clean_arxiv(m.group(0)) if m else None


def _arxiv_stamp(doc: pymupdf.Document) -> str | None:
    """El sello lateral «arXiv:2303.04137v5 [cs.RO]» de la primera página."""
    m = re.search(r"arXiv:\s*(\d{4}\.\d{4,5})", doc[0].get_text("text")) if doc.page_count else None
    return m.group(1) if m else None


def _title(doc: pymupdf.Document, meta_title: str) -> str | None:
    """El texto con la letra más grande en la mitad superior de la primera página."""
    best: tuple[float, list[str]] = (0.0, [])
    if doc.page_count:
        page = doc[0]
        for block in page.get_text("dict").get("blocks", []):
            for line in block.get("lines", []):
                for span in line.get("spans", []):
                    text = span.get("text", "").strip()
                    if len(text) < 3 or span["bbox"][1] > page.rect.height * 0.55 or text.lower().startswith("arxiv"):
                        continue
                    size = round(span["size"], 1)
                    if size > best[0] + 0.2:
                        best = (size, [text])
                    elif abs(size - best[0]) <= 0.2:
                        best[1].append(text)
    guess = " ".join(" ".join(best[1]).split())
    if 12 <= len(guess) <= 300:
        return guess
    meta_title = " ".join(meta_title.split())
    return meta_title if 12 <= len(meta_title) <= 300 and not meta_title.lower().endswith((".pdf", ".dvi", ".tex")) else None


def _lines(words: list[Word]) -> list[tuple[int, int]]:
    """Rangos [inicio, fin) de cada línea del PDF dentro de `words`."""
    out: list[tuple[int, int]] = []
    start = 0
    for i in range(1, len(words) + 1):
        if i == len(words) or (words[i][0], words[i][6], words[i][7]) != (words[start][0], words[start][6], words[start][7]):
            out.append((start, i))
            start = i
    return out


def join_words(words: list[Word], start: int, end: int) -> str:
    """Texto de un rango de palabras, cosiendo las palabras partidas con guion a final de línea."""
    parts: list[str] = []
    for i in range(start, end):
        text = words[i][5]
        last_in_line = i + 1 < len(words) and (words[i + 1][0], words[i + 1][6], words[i + 1][7]) != (
            words[i][0], words[i][6], words[i][7])
        if text.endswith("-") and len(text) > 2 and last_in_line and i + 1 < end and words[i + 1][5][:1].islower():
            parts.append(text[:-1])
        else:
            parts.append(text + " ")
    return "".join(parts).strip()


def make_chunks(words: list[Word]) -> list[dict[str, Any]]:
    """Parte el texto en fragmentos de unas 260 palabras, sin cortar bloques cuando se puede.

    Cada fragmento apunta a su rango de palabras, a la página donde empieza y a la sección.
    """
    chunks: list[dict[str, Any]] = []
    section: str | None = None
    start = 0
    count = 0

    def close(end: int) -> None:
        nonlocal start, count
        if end > start:
            chunks.append({"ord": len(chunks), "page": words[start][0], "section": section,
                           "w_start": start, "w_end": end, "text": join_words(words, start, end)})
        start, count = end, 0

    prev_block: tuple[int, int] | None = None
    for a, b in _lines(words):
        line = " ".join(w[5] for w in words[a:b])
        block = (words[a][0], words[a][6])
        heading = None
        if b - a <= 8:
            # Versalitas: PyMuPDF da «I NTRODUCTION» en dos trozos.
            m = _HEADING.match(re.sub(r"\b([A-Z]) ([A-Z]{2,})", r"\1\2", line))
            if m:
                heading = m.group(1).lower()
                heading = _SECTION_ES.get(heading, heading.capitalize())
            # Dentro de la bibliografía, «12. Robotics and Automation Letters» no es un título.
            elif (block != prev_block and section != "Referencias" and _NUMBERED.match(line)
                  and not line.rstrip().endswith((".", ","))):
                heading = re.sub(r"^[\dIVX.]+\s+", "", line).strip().capitalize()
        if heading:
            close(a)
            section = heading
        elif block != prev_block and count >= CHUNK_WORDS:
            close(a)
        elif count + (b - a) > CHUNK_MAX:
            close(a)
        count += b - a
        prev_block = block
    close(len(words))
    return [c for c in chunks if len(c["text"]) > 40]


# --- guardar y resaltar -------------------------------------------------------------------


def pack_words(words: list[Word]) -> bytes:
    return zlib.compress(json.dumps([list(w[:6]) for w in words], ensure_ascii=False,
                                    separators=(",", ":")).encode(), 6)


@dataclass
class Document:
    """El texto completo de un paper, listo para buscar citas y dar sus rectángulos."""

    words: list[list[Any]]  # [página, x0, y0, x1, y1, texto]
    page_sizes: list[list[float]]
    text: str
    offsets: list[int]  # posición en `text` donde empieza cada palabra
    haystack: Haystack

    def find(self, quote: str, w_start: int | None = None, w_end: int | None = None, *,
             min_chars: int | None = None) -> Match | None:
        kwargs = {"min_chars": min_chars} if min_chars is not None else {}
        if w_start is not None and w_end is not None and w_end > w_start:
            end = self.offsets[w_end] if w_end < len(self.offsets) else len(self.text)
            hit = self.haystack.find(quote, start=self.offsets[w_start], end=end, **kwargs)
            if hit:
                return hit
        return self.haystack.find(quote, **kwargs)

    def locate(self, match: Match) -> dict[str, Any]:
        """Tramo del texto → página y rectángulos (uno por línea) para resaltar."""
        rects: list[dict[str, Any]] = []
        for a, b in match.spans:
            i = max(0, _bisect(self.offsets, a))
            line: list[float] | None = None
            page = None
            while i < len(self.words) and self.offsets[i] < b:
                p, x0, y0, x1, y1, _ = self.words[i]
                same = line is not None and page == p and abs(y0 - line[1]) < 3 and x0 >= line[2] - 2
                if same:
                    line[2], line[3] = max(line[2], x1), max(line[3], y1)
                    line[1] = min(line[1], y0)
                else:
                    if line is not None:
                        rects.append({"page": page, "rect": [round(v, 1) for v in line]})
                    line, page = [x0, y0, x1, y1], p
                i += 1
            if line is not None:
                rects.append({"page": page, "rect": [round(v, 1) for v in line]})
        page = rects[0]["page"] if rects else 1
        return {"page": page, "rects": rects, "page_size": self.page_sizes[page - 1]}

    def page_text(self, page: int) -> str:
        return " ".join(w[5] for w in self.words if w[0] == page)


def _bisect(offsets: list[int], pos: int) -> int:
    """Índice de la palabra que contiene la posición `pos`."""
    lo, hi = 0, len(offsets)
    while lo < hi:
        mid = (lo + hi) // 2
        if offsets[mid] <= pos:
            lo = mid + 1
        else:
            hi = mid
    return lo - 1


def build_document(words: list[list[Any]], page_sizes: list[list[float]]) -> Document:
    parts: list[str] = []
    offsets: list[int] = []
    pos = 0
    for w in words:
        offsets.append(pos)
        parts.append(w[5])
        pos += len(w[5]) + 1
    text = " ".join(parts)
    return Document(words, page_sizes, text, offsets, Haystack(text))


_docs: dict[tuple[str, int], Document] = {}


def document(db: DB, paper_id: int) -> Document | None:
    """El documento de un paper con texto completo (se guarda en memoria entre usos)."""
    row = db.one("SELECT w.words, w.page_sizes, p.pdf_sha FROM paper_words w JOIN papers p ON p.id=w.paper_id "
                 "WHERE w.paper_id=?", (paper_id,))
    if not row:
        return None
    key = (db.path, paper_id)
    cached = _docs.get(key)
    if cached is not None and getattr(cached, "_sha", None) == row["pdf_sha"]:
        return cached
    doc = build_document(json.loads(zlib.decompress(row["words"])), json.loads(row["page_sizes"]))
    doc._sha = row["pdf_sha"]  # type: ignore[attr-defined]
    if len(_docs) > 24:
        _docs.pop(next(iter(_docs)))
    _docs[key] = doc
    return doc


@lru_cache(maxsize=256)
def _abstract_haystack(text: str) -> Haystack:
    return Haystack(text)


def abstract_haystack(text: str) -> Haystack:
    return _abstract_haystack(text)


def crop_png(path: str | Path, page: int, rect: list[float], dpi: int = 170) -> bytes:
    """Recorta una región de una página (coordenadas del PDF) como PNG."""
    with pymupdf.open(path) as doc:
        if not 1 <= page <= doc.page_count:
            raise PdfError("Esa página no existe.")
        pg = doc[page - 1]
        clip = pymupdf.Rect(*rect) & pg.rect
        if clip.is_empty or clip.width < 8 or clip.height < 8:
            raise PdfError("La selección es demasiado pequeña.")
        return pg.get_pixmap(dpi=dpi, clip=clip).tobytes("png")
