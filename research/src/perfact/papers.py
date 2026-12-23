"""Los papers: ficha, identidad (DOI, arXiv, título) y guardado sin duplicar."""

from __future__ import annotations

import hashlib
import ipaddress
import json
import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

from .db import DB, dumps, now
from .names import surname

_ARXIV_NEW = r"\d{4}\.\d{4,5}"
_ARXIV_OLD = r"[a-z\-]+(?:\.[A-Z]{2})?/\d{7}"
ARXIV_RE = re.compile(rf"(?:arxiv\.org/(?:abs|pdf|html)/|arXiv:\s*)({_ARXIV_NEW}|{_ARXIV_OLD})(?:v\d+)?", re.I)
ARXIV_DOI_RE = re.compile(rf"10\.48550/arxiv\.({_ARXIV_NEW}|{_ARXIV_OLD})", re.I)
DOI_RE = re.compile(r"\b(10\.\d{4,9}/[^\s\"<>{}|\\^`]+)", re.I)


def clean_doi(value: str | None) -> str | None:
    if not value:
        return None
    m = DOI_RE.search(value.strip())
    if not m:
        return None
    return m.group(1).rstrip(".,;)]").lower()


def clean_arxiv(value: str | None) -> str | None:
    """Acepta un id suelto, una URL o un DOI de arXiv; devuelve el id sin versión."""
    if not value:
        return None
    value = value.strip()
    for rx in (ARXIV_DOI_RE, ARXIV_RE):
        m = rx.search(value)
        if m:
            return m.group(1).lower() if "/" not in m.group(1) else m.group(1)
    m = re.fullmatch(rf"({_ARXIV_NEW}|{_ARXIV_OLD})(?:v\d+)?", value, re.I)
    return m.group(1) if m else None


def web_url(value: str | None) -> str | None:
    """Solo enlaces http(s) a la red pública: los metadatos vienen de fuera y acaban en un href y en una descarga."""
    try:
        parts = urlsplit((value or "").strip())
        host = parts.hostname or ""
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not host or host == "localhost" or host.endswith((".localhost", ".local")):
        return None
    try:
        if not ipaddress.ip_address(host).is_global:
            return None
    except ValueError:  # un nombre, no una IP
        pass
    return (value or "").strip()


def title_key(title: str) -> str:
    """Título reducido a letras y cifras, para reconocer el mismo paper en dos fuentes."""
    text = unicodedata.normalize("NFKD", title or "")
    return "".join(c for c in text.lower() if c.isalnum())[:200]


@dataclass
class PaperMeta:
    title: str
    doi: str | None = None
    arxiv_id: str | None = None
    s2_id: str | None = None
    openalex_id: str | None = None
    authors: list[str] = field(default_factory=list)
    year: int | None = None
    published: str | None = None  # AAAA-MM-DD
    venue: str | None = None
    abstract: str | None = None
    tldr: str | None = None
    citation_count: int | None = None
    reference_count: int | None = None
    pub_types: list[str] = field(default_factory=list)
    url: str | None = None
    oa_pdf_url: str | None = None

    def __post_init__(self) -> None:
        self.title = " ".join((self.title or "").split())
        self.doi = clean_doi(self.doi)
        self.arxiv_id = clean_arxiv(self.arxiv_id) or clean_arxiv(self.doi) or clean_arxiv(self.url) \
            or clean_arxiv(self.oa_pdf_url)
        self.url, self.oa_pdf_url = web_url(self.url), web_url(self.oa_pdf_url)
        if self.abstract:
            self.abstract = " ".join(self.abstract.split()) or None
        if self.arxiv_id:
            self.oa_pdf_url = self.oa_pdf_url or f"https://arxiv.org/pdf/{self.arxiv_id}"
            self.url = self.url or f"https://arxiv.org/abs/{self.arxiv_id}"
        if not self.url and self.doi:
            self.url = f"https://doi.org/{self.doi}"


def find(db: DB, meta: PaperMeta) -> int | None:
    for column, value in (("doi", meta.doi), ("arxiv_id", meta.arxiv_id),
                          ("openalex_id", meta.openalex_id), ("s2_id", meta.s2_id)):
        if value:
            row = db.one(f"SELECT id FROM papers WHERE {column}=?", (value,))
            if row:
                return row["id"]
    key = title_key(meta.title)
    if len(key) < 12:
        return None
    for row in db.all("SELECT id, year FROM papers WHERE title_key=?", (key,)):
        # El preprint y la versión publicada suelen diferir en un año.
        if meta.year is None or row["year"] is None or abs(row["year"] - meta.year) <= 2:
            return row["id"]
    return None


def upsert(db: DB, meta: PaperMeta) -> int:
    """Guarda la ficha o completa la que ya había. Devuelve el id del paper."""
    if not meta.title:
        raise ValueError("un paper necesita título")
    with db.tx() as c:
        pid = find(db, meta)
        if pid is None:
            cur = c.execute(
                "INSERT INTO papers(doi, arxiv_id, s2_id, openalex_id, title, title_key, authors, year, venue,"
                " abstract, tldr, citation_count, reference_count, pub_types, url, oa_pdf_url, text_hash, added_at,"
                " published) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (meta.doi, meta.arxiv_id, meta.s2_id, meta.openalex_id, meta.title, title_key(meta.title),
                 dumps(meta.authors), meta.year, meta.venue, meta.abstract, meta.tldr, meta.citation_count,
                 meta.reference_count, dumps(meta.pub_types), meta.url, meta.oa_pdf_url,
                 text_hash(meta.abstract), now(), meta.published))
            return int(cur.lastrowid)
        old = c.execute("SELECT * FROM papers WHERE id=?", (pid,)).fetchone()
        new: dict[str, Any] = {}
        for column in ("doi", "arxiv_id", "s2_id", "openalex_id"):
            value = getattr(meta, column)
            # Un identificador que ya tiene otro paper no se pisa (chocaría con el índice único).
            if value and not old[column] and not c.execute(
                    f"SELECT 1 FROM papers WHERE {column}=? AND id<>?", (value, pid)).fetchone():
                new[column] = value
        for column in ("venue", "tldr", "url", "oa_pdf_url", "year", "published"):
            value = getattr(meta, column)
            if value and not old[column]:
                new[column] = value
        # Una revista o un congreso informan más que "arXiv".
        if meta.venue and old["venue"] and "arxiv" in old["venue"].lower() and "arxiv" not in meta.venue.lower():
            new["venue"] = meta.venue
            if meta.year:
                new["year"] = meta.year
        if meta.abstract and len(meta.abstract) > len(old["abstract"] or "") + 20:
            new["abstract"] = meta.abstract
            if not old["fulltext"]:
                new["text_hash"] = text_hash(meta.abstract)
        if meta.authors and len(meta.authors) > len(json.loads(old["authors"])):
            new["authors"] = dumps(meta.authors)
        if meta.pub_types and old["pub_types"] == "[]":
            new["pub_types"] = dumps(meta.pub_types)
        for column in ("citation_count", "reference_count"):
            value = getattr(meta, column)
            if value is not None and value > (old[column] or -1):
                new[column] = value
        if new:
            sets = ", ".join(f"{k}=?" for k in new)
            c.execute(f"UPDATE papers SET {sets} WHERE id=?", (*new.values(), pid))
            if "abstract" in new:  # el fragmento del abstract se rehace con el texto nuevo
                c.execute("DELETE FROM chunks WHERE paper_id=? AND kind='abstract'", (pid,))
        return pid


def text_hash(text: str | None) -> str | None:
    return hashlib.sha256(text.encode()).hexdigest()[:16] if text else None


def public(row: Any) -> dict[str, Any]:
    """Ficha tal como la recibe la web."""
    authors = json.loads(row["authors"])
    return {
        "id": row["id"], "title": row["title"], "authors": authors, "year": row["year"],
        "published": row["published"], "venue": row["venue"], "abstract": row["abstract"], "tldr": row["tldr"],
        "citation_count": row["citation_count"], "doi": row["doi"], "arxiv_id": row["arxiv_id"],
        "url": row["url"], "oa_pdf_url": row["oa_pdf_url"], "pub_types": json.loads(row["pub_types"]),
        "in_library": bool(row["in_library"]), "fulltext": bool(row["fulltext"]),
        "pdf_pages": row["pdf_pages"], "pdf_origin": row["pdf_origin"],
        "label": label(authors, row["year"]),
    }


def label(authors: list[str], year: int | None) -> str:
    """«Chi et al. 2023»: cómo se nombra un paper dentro de una respuesta."""
    if not authors:
        who = "Anónimo"
    else:
        last = surname(authors[0])
        who = last if len(authors) == 1 else f"{last} y {surname(authors[1])}" if len(authors) == 2 \
            else f"{last} et al."
    return f"{who} {year}" if year else who


def get(db: DB, paper_id: int) -> dict[str, Any] | None:
    row = db.one("SELECT * FROM papers WHERE id=?", (paper_id,))
    return public(row) if row else None


def get_many(db: DB, ids: list[int]) -> list[dict[str, Any]]:
    if not ids:
        return []
    marks = ",".join("?" * len(ids))
    rows = {r["id"]: r for r in db.all(f"SELECT * FROM papers WHERE id IN ({marks})", ids)}
    return [public(rows[i]) for i in ids if i in rows]
