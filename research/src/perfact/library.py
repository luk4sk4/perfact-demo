"""La biblioteca: meter un PDF, emparejarlo con su paper y dejarlo listo para analizar."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Callable
from typing import Any

import httpx

from . import fetch_papers, papers, pdf
from .db import DB, dumps, now
from .embed import Embedder, ensure_abstracts, to_blob
from .papers import PaperMeta, title_key
from .quotes import squash
from .sources import Arxiv, Fetcher, OpenAlex, SourceError, openalex_work

log = logging.getLogger(__name__)


class Library:
    def __init__(self, db: DB, paths, embedder: Embedder, fetcher: Fetcher, openalex: OpenAlex, arxiv: Arxiv):
        # Dónde más buscar un PDF abierto por DOI: (doi, email) → (título, [urls]). None: en ningún sitio.
        self.find_pdfs: Callable[[str, str | None], tuple[str | None, list[str]]] | None = fetch_papers.candidates_for_doi
        self._finding = asyncio.Semaphore(4)  # más a la vez y OpenAlex y Semantic Scholar empiezan a rechazarlas
        self.db, self.paths, self.embedder = db, paths, embedder
        self.fetcher, self.openalex, self.arxiv = fetcher, openalex, arxiv

    # --- emparejar ----------------------------------------------------------------------

    def match_local(self, parsed: pdf.Parsed) -> tuple[int, str] | None:
        """¿Es el PDF de un paper que ya conocemos? Devuelve (id, cómo se reconoció)."""
        for column, value, how in (("arxiv_id", parsed.arxiv_id, "arxiv"), ("doi", parsed.doi, "doi")):
            if value:
                row = self.db.one(f"SELECT id FROM papers WHERE {column}=?", (value,))
                if row:
                    return row["id"], how
        if parsed.title_guess:
            row = self.db.one("SELECT id FROM papers WHERE title_key=?", (title_key(parsed.title_guess),))
            if row:
                return row["id"], "title"
        # El título de un paper conocido aparece literal en la primera página.
        first = squash(" ".join(w[5] for w in parsed.words if w[0] == 1)[:6000])[0]
        best: tuple[int, int] | None = None
        for row in self.db.all("SELECT id, title_key FROM papers WHERE length(title_key) >= 24"):
            at = first.find(row["title_key"])
            if 0 <= at < 1500 and (best is None or len(row["title_key"]) > best[1]):
                best = (row["id"], len(row["title_key"]))
        return (best[0], "title") if best else None

    async def identify_online(self, parsed: pdf.Parsed) -> PaperMeta | None:
        try:
            work = await self.openalex.lookup(doi=parsed.doi, arxiv_id=parsed.arxiv_id, title=parsed.title_guess)
            meta = openalex_work(work) if work else None
            if meta and parsed.title_guess and not (parsed.doi or parsed.arxiv_id):
                # Por título solo se acepta si de verdad es el mismo.
                a, b = title_key(meta.title), title_key(parsed.title_guess)
                if not (a and b and (a in b or b in a)):
                    meta = None
            if meta is None and parsed.arxiv_id:
                meta = await self.arxiv.by_id(parsed.arxiv_id)
            return meta
        except SourceError as exc:
            log.warning("no se pudo identificar el PDF en línea: %s", exc)
            return None

    # --- guardar --------------------------------------------------------------------------

    async def ingest(self, data: bytes, *, origin: str, filename: str = "", paper_id: int | None = None,
                     zotero_key: str | None = None) -> dict[str, Any]:
        """Analiza un PDF y lo une a su paper. `paper_id`: el usuario ya dijo de cuál es."""
        parsed = pdf.parse(data)
        existing = self.db.one("SELECT id FROM papers WHERE pdf_sha=?", (parsed.sha,))
        if existing:
            return {"paper_id": existing["id"], "matched": "duplicate", "new_fulltext": False,
                    "paper": papers.get(self.db, existing["id"])}
        how = "given"
        if paper_id is None:
            local = self.match_local(parsed)
            if local:
                paper_id, how = local
            else:
                meta = await self.identify_online(parsed)
                if meta:
                    paper_id, how = papers.upsert(self.db, meta), "online"
                else:
                    name = filename.rsplit(".", 1)[0].replace("_", " ").strip()
                    paper_id = papers.upsert(self.db, PaperMeta(
                        title=parsed.title_guess or name or "PDF sin título",
                        doi=parsed.doi, arxiv_id=parsed.arxiv_id))
                    how = "unidentified"
        self.store(paper_id, data, parsed, origin, zotero_key)
        return {"paper_id": paper_id, "matched": how, "new_fulltext": True,
                "paper": papers.get(self.db, paper_id), "affected": self.affected_questions(paper_id)}

    def store(self, paper_id: int, data: bytes, parsed: pdf.Parsed, origin: str, zotero_key: str | None = None) -> None:
        path = self.paths.pdf(parsed.sha)
        path.write_bytes(data)
        vectors = self.embedder.passages([c["text"] for c in parsed.chunks])
        with self.db.tx() as c:
            c.execute("DELETE FROM chunks WHERE paper_id=? AND kind='fulltext'", (paper_id,))
            c.execute("INSERT OR REPLACE INTO paper_words(paper_id, words, page_sizes) VALUES(?,?,?)",
                      (paper_id, pdf.pack_words(parsed.words), dumps(parsed.page_sizes)))
            for chunk, vector in zip(parsed.chunks, vectors, strict=True):
                c.execute("INSERT INTO chunks(paper_id, kind, ord, page, section, w_start, w_end, text, embedding) "
                          "VALUES(?, 'fulltext', ?,?,?,?,?,?,?)",
                          (paper_id, chunk["ord"], chunk["page"], chunk["section"], chunk["w_start"],
                           chunk["w_end"], chunk["text"], to_blob(vector)))
            c.execute("UPDATE papers SET fulltext=1, in_library=1, pdf_path=?, pdf_sha=?, pdf_pages=?, "
                      "pdf_origin=?, text_hash=?, fulltext_at=?, zotero_key=coalesce(?, zotero_key) WHERE id=?",
                      (str(path), parsed.sha, parsed.pages, origin, parsed.sha[:16], now(), zotero_key, paper_id))
            # Sin abstract de ninguna fuente, vale el principio del propio PDF.
            row = c.execute("SELECT abstract FROM papers WHERE id=?", (paper_id,)).fetchone()
            if not row["abstract"] and parsed.chunks:
                first = next((ch for ch in parsed.chunks if (ch["section"] or "") == "Abstract"), parsed.chunks[0])
                c.execute("UPDATE papers SET abstract=? WHERE id=?", (first["text"][:1800], paper_id))
            c.execute("DELETE FROM wanted WHERE paper_id=?", (paper_id,))
        ensure_abstracts(self.db, self.embedder, [paper_id])

    def affected_questions(self, paper_id: int) -> list[dict[str, Any]]:
        """Preguntas cuya última respuesta usó este paper solo por su abstract."""
        out = []
        for q in self.db.all("SELECT id, text, paper_ids FROM questions ORDER BY id DESC"):
            if paper_id not in json.loads(q["paper_ids"]):
                continue
            run = self.db.one("SELECT id, result FROM runs WHERE question_id=? AND status='done' "
                              "ORDER BY id DESC LIMIT 1", (q["id"],))
            if not run:
                continue
            source = next((s for s in json.loads(run["result"]).get("sources", []) if s["paper_id"] == paper_id), None)
            if source and source.get("source") != "fulltext":
                out.append({"question_id": q["id"], "text": q["text"]})
        return out

    async def fetch_open_access(self, paper_id: int) -> dict[str, Any]:
        """Descarga el PDF abierto de un paper (arXiv u otro repositorio) y lo analiza."""
        row = self.db.one("SELECT oa_pdf_url, arxiv_id, doi FROM papers WHERE id=?", (paper_id,))
        if not row:
            raise SourceError("Ese paper no existe.")
        urls = [u for u in (f"https://arxiv.org/pdf/{row['arxiv_id']}" if row["arxiv_id"] else None,
                            row["oa_pdf_url"]) if u]
        email = str(self.db.setting("contact_email") or "").strip() or None
        last: Exception | None = None
        for known in (True, False):
            if not known:
                # Lo que OpenAlex ya nos dio no sirve o no existe: se pregunta también a Unpaywall
                # y Semantic Scholar (`fetch_papers`), que a menudo saben de una copia en abierto.
                if not (row["doi"] and self.find_pdfs):
                    break
                async with self._finding:
                    found = (await asyncio.to_thread(self.find_pdfs, row["doi"], email))[1]
                urls = [u for u in found if u not in urls]
            for url in urls:
                try:
                    data = await self.fetcher.download(url)
                    return await self.ingest(data, origin="open-access", paper_id=paper_id)
                except (SourceError, pdf.PdfError, httpx.HTTPError) as e:
                    last = e
        if last and not row["doi"]:
            raise last
        raise SourceError("No he encontrado un PDF en abierto de este paper: hay que subirlo.")

    def remove_fulltext(self, paper_id: int) -> None:
        with self.db.tx() as c:
            row = c.execute("SELECT abstract FROM papers WHERE id=?", (paper_id,)).fetchone()
            c.execute("DELETE FROM chunks WHERE paper_id=? AND kind='fulltext'", (paper_id,))
            c.execute("DELETE FROM paper_words WHERE paper_id=?", (paper_id,))
            c.execute("UPDATE papers SET fulltext=0, pdf_path=NULL, pdf_sha=NULL, pdf_pages=NULL, pdf_origin=NULL, "
                      "fulltext_at=NULL, text_hash=? WHERE id=?",
                      (papers.text_hash(row["abstract"] if row else None), paper_id))
