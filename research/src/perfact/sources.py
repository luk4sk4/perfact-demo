"""De dónde salen los papers: OpenAlex, arXiv, Crossref y (con clave) Semantic Scholar.

Estado a 2026-12 (comprobado contra la documentación oficial):
- OpenAlex sin clave da 0,10 $ al día por IP: unas 100 búsquedas. Con clave gratuita, 1 $.
  Tiene búsqueda semántica (`search.semantic`) y el grafo de citas (`cites:`, `cited_by:`).
- arXiv es gratis, con una petición cada 3 segundos como mucho.
- Crossref es gratis y sin clave. Trae lo que OpenAlex a veces no puntúa arriba: working papers
  (SSRN, bancos centrales, repositorios) con DOI. Solo se le piden los que tienen abstract.
- Semantic Scholar sin clave devuelve 429 casi siempre: solo se usa si hay clave en Ajustes.

Todas las respuestas se guardan en `http_cache`: repetir una búsqueda no gasta cuota.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import unicodedata
import xml.etree.ElementTree as ET
from typing import Any

import httpx

from .db import DB, now
from .papers import PaperMeta

log = logging.getLogger(__name__)

USER_AGENT = "perfact/0.1 (asistente de investigacion local)"
OPENALEX = "https://api.openalex.org"
ARXIV = "https://export.arxiv.org/api/query"
S2 = "https://api.semanticscholar.org/graph/v1"
CROSSREF = "https://api.crossref.org/works"
CR_SELECT = "DOI,title,author,issued,container-title,abstract,is-referenced-by-count,type,URL"
OA_SELECT = ("id,doi,display_name,publication_year,publication_date,authorships,primary_location,best_oa_location,"
             "open_access,cited_by_count,referenced_works_count,abstract_inverted_index,type,locations")
DAY = 86400.0


class SourceError(RuntimeError):
    pass


class Fetcher:
    """GET con caché en disco, reintentos y un ritmo máximo por servidor."""

    def __init__(self, db: DB, client: httpx.AsyncClient | None = None):
        self.db = db
        self.client = client or httpx.AsyncClient(
            timeout=httpx.Timeout(25.0, connect=10.0), follow_redirects=True,
            headers={"User-Agent": USER_AGENT})
        self._locks: dict[str, asyncio.Lock] = {}
        self._last: dict[str, float] = {}
        self.openalex_budget: dict[str, Any] = {}

    async def get(self, url: str, params: dict[str, Any] | None = None, *, ttl: float = DAY,
                  min_interval: float = 0.0, headers: dict[str, str] | None = None,
                  cache_params: dict[str, Any] | None = None) -> str:
        """`cache_params`: los parámetros que identifican la respuesta (sin claves secretas)."""
        ident = json.dumps([url, cache_params if cache_params is not None else params], sort_keys=True)
        key = hashlib.sha256(ident.encode()).hexdigest()
        row = self.db.one("SELECT body, fetched_at FROM http_cache WHERE key=?", (key,))
        if row and now() - row["fetched_at"] < ttl:
            return row["body"]
        host = httpx.URL(url).host
        lock = self._locks.setdefault(host, asyncio.Lock())
        async with lock if min_interval else _NoLock():
            wait = self._last.get(host, 0) + min_interval - now()
            if wait > 0:
                await asyncio.sleep(wait)
            body = await self._fetch(url, params, headers)
            self._last[host] = now()
        self.db.run("INSERT OR REPLACE INTO http_cache(key, body, fetched_at) VALUES(?,?,?)",
                    (key, body, now()))
        return body

    async def _fetch(self, url: str, params: dict[str, Any] | None, headers: dict[str, str] | None) -> str:
        last = ""
        for attempt in range(3):
            try:
                r = await self.client.get(url, params=params, headers=headers)
            except httpx.HTTPError as exc:
                last = f"{type(exc).__name__}: {exc}"
                await asyncio.sleep(1.5 * (attempt + 1))
                continue
            if "X-RateLimit-Remaining-USD" in r.headers:
                self.openalex_budget = {"remaining_usd": _float(r.headers.get("X-RateLimit-Remaining-USD")),
                                        "limit_usd": _float(r.headers.get("X-RateLimit-Limit-USD")),
                                        "at": now()}
            if r.status_code == 200:
                return r.text
            last = f"HTTP {r.status_code}: {r.text[:200]}"
            if r.status_code == 429:
                reason = ""
                try:
                    reason = str(r.json().get("reason") or "")
                except ValueError:
                    pass
                if reason == "daily_budget":
                    raise SourceError("OpenAlex: cuota diaria agotada (se renueva a medianoche UTC). "
                                      "Con una clave gratuita en Ajustes la cuota es diez veces mayor.")
                retry = min(_float(r.headers.get("Retry-After")) or 2.0 * (attempt + 1), 8.0)
                await asyncio.sleep(retry)
                continue
            if r.status_code >= 500:
                await asyncio.sleep(1.5 * (attempt + 1))
                continue
            break
        raise SourceError(f"{httpx.URL(url).host}: {last}")

    async def download(self, url: str, max_bytes: int = 60 * 1024 * 1024) -> bytes:
        async with self.client.stream("GET", url, headers={"Accept": "application/pdf"}) as r:
            if r.status_code != 200:
                raise SourceError(f"{httpx.URL(url).host}: HTTP {r.status_code} al descargar el PDF")
            data = bytearray()
            async for part in r.aiter_bytes():
                data += part
                if len(data) > max_bytes:
                    raise SourceError("El PDF pasa de 60 MB.")
        if not bytes(data[:1024]).lstrip().startswith(b"%PDF"):
            raise SourceError("El enlace no devuelve un PDF (puede pedir identificarse).")
        return bytes(data)


class _NoLock:
    async def __aenter__(self) -> None:
        return None

    async def __aexit__(self, *exc: object) -> None:
        return None


def _float(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


# --- OpenAlex ------------------------------------------------------------------------------


def abstract_from_index(index: dict[str, list[int]] | None) -> str | None:
    """OpenAlex da el abstract como {palabra: [posiciones]}; aquí se recompone."""
    if not index:
        return None
    words: list[tuple[int, str]] = [(p, w) for w, ps in index.items() for p in ps]
    return " ".join(w for _, w in sorted(words)) or None


def openalex_work(work: dict[str, Any]) -> PaperMeta | None:
    title = work.get("display_name") or work.get("title")
    if not title:
        return None
    primary = work.get("primary_location") or {}
    best = work.get("best_oa_location") or {}
    locations = [primary, best, *(work.get("locations") or [])]
    arxiv = next((u for loc in locations for u in (loc.get("landing_page_url"), loc.get("pdf_url"))
                  if u and "arxiv.org" in u), None)
    # La revista o el congreso, si lo hay, antes que el repositorio.
    venue = next((((loc.get("source") or {}).get("display_name")) for loc in locations
                  if (loc.get("source") or {}).get("type") in ("journal", "conference")), None) \
        or (primary.get("source") or {}).get("display_name")
    return PaperMeta(
        title=re.sub(r"<[^>]+>", "", title),
        doi=work.get("doi"), arxiv_id=arxiv,
        openalex_id=(work.get("id") or "").rsplit("/", 1)[-1] or None,
        authors=[a["author"]["display_name"] for a in work.get("authorships") or []
                 if (a.get("author") or {}).get("display_name")][:30],
        year=work.get("publication_year"), published=work.get("publication_date"), venue=venue,
        abstract=abstract_from_index(work.get("abstract_inverted_index")),
        citation_count=work.get("cited_by_count"), reference_count=work.get("referenced_works_count"),
        pub_types=[work["type"]] if work.get("type") else [],
        url=primary.get("landing_page_url") or work.get("doi"),
        oa_pdf_url=best.get("pdf_url") or (work.get("open_access") or {}).get("oa_url")
        if (work.get("open_access") or {}).get("is_oa") else None,
    )


class OpenAlex:
    def __init__(self, fetcher: Fetcher, db: DB):
        self.f = fetcher
        self.db = db

    async def _works(self, params: dict[str, Any], ttl: float = DAY, min_interval: float = 0.12) -> list[dict]:
        key = str(self.db.setting("openalex_api_key") or "")
        body = await self.f.get(f"{OPENALEX}/works", {**params, **({"api_key": key} if key else {})},
                                ttl=ttl, min_interval=min_interval, cache_params=params)
        return json.loads(body).get("results") or []

    async def search(self, query: str, limit: int = 20, *, from_date: str | None = None,
                     ttl: float = DAY) -> list[dict]:
        params: dict[str, Any] = {"search": query[:1400], "per_page": limit, "select": OA_SELECT}
        if from_date:
            params["filter"] = f"from_publication_date:{from_date}"
            params["sort"] = "publication_date:desc"
        return await self._works(params, ttl)

    async def semantic(self, text: str, limit: int = 25) -> list[dict]:
        return await self._works({"search.semantic": text[:1400], "per_page": min(limit, 50),
                                  "select": OA_SELECT}, min_interval=1.05)

    async def by_ids(self, ids: list[str]) -> list[dict]:
        out: list[dict] = []
        for i in range(0, len(ids), 50):
            out += await self._works({"filter": "openalex:" + "|".join(ids[i:i + 50]), "per_page": 50,
                                      "select": OA_SELECT + ",referenced_works"}, ttl=7 * DAY)
        return out

    async def lookup(self, *, doi: str | None = None, arxiv_id: str | None = None,
                     title: str | None = None) -> dict | None:
        """Una ficha por DOI, por id de arXiv o, si no hay otra cosa, por título."""
        filters = []
        if doi:
            filters.append(f"doi:{doi}")
        if arxiv_id:
            filters.append(f"doi:10.48550/arxiv.{arxiv_id}")
        for flt in filters:
            found = await self._works({"filter": flt, "per_page": 1,
                                       "select": OA_SELECT + ",referenced_works"}, ttl=7 * DAY)
            if found:
                return found[0]
        if title:
            clean = re.sub(r"[^\w\s]", " ", title)[:300]
            found = await self._works({"filter": f"title.search:{clean}", "per_page": 3,
                                       "select": OA_SELECT + ",referenced_works"}, ttl=7 * DAY)
            return found[0] if found else None
        return None

    async def citing(self, openalex_id: str, limit: int = 100) -> list[dict]:
        return await self._works({"filter": f"cites:{openalex_id}", "per_page": min(limit, 100),
                                  "sort": "cited_by_count:desc",
                                  "select": OA_SELECT + ",referenced_works"}, ttl=3 * DAY)

    async def references(self, openalex_id: str, limit: int = 100) -> list[dict]:
        return await self._works({"filter": f"cited_by:{openalex_id}", "per_page": min(limit, 100),
                                  "sort": "cited_by_count:desc",
                                  "select": OA_SELECT + ",referenced_works"}, ttl=7 * DAY)


# --- arXiv ------------------------------------------------------------------------------------

_ATOM = {"a": "http://www.w3.org/2005/Atom", "x": "http://arxiv.org/schemas/atom"}


def arxiv_feed(xml: str) -> list[PaperMeta]:
    out: list[PaperMeta] = []
    try:
        root = ET.fromstring(xml)
    except ET.ParseError:
        return out
    for entry in root.findall("a:entry", _ATOM):
        ident = (entry.findtext("a:id", "", _ATOM) or "").strip()
        title = entry.findtext("a:title", "", _ATOM)
        if not ident or not title or "arxiv.org/abs/" not in ident:
            continue
        published = entry.findtext("a:published", "", _ATOM) or ""
        journal = entry.findtext("x:journal_ref", None, _ATOM)
        out.append(PaperMeta(
            title=title, arxiv_id=ident, doi=entry.findtext("x:doi", None, _ATOM),
            authors=[a.findtext("a:name", "", _ATOM).strip() for a in entry.findall("a:author", _ATOM)][:30],
            year=int(published[:4]) if published[:4].isdigit() else None, published=published[:10] or None,
            venue=journal or "arXiv", abstract=entry.findtext("a:summary", None, _ATOM),
            pub_types=["preprint"]))
    return out


_STOP = set("a an and are as at be by can do does for from how in is it of on or than that the to what "
            "when which with vs versus using use based".split())


def arxiv_query(text: str) -> str:
    """Palabras clave → consulta de arXiv (todas tienen que estar en el título o el abstract)."""
    words = [w for w in re.findall(r"[A-Za-z0-9\-]{2,}", text) if w.lower() not in _STOP][:7]
    return " AND ".join(f"all:{w}" for w in words)


class Arxiv:
    def __init__(self, fetcher: Fetcher):
        self.f = fetcher

    async def search(self, query: str, limit: int = 15, *, newest: bool = False, ttl: float = DAY) -> list[PaperMeta]:
        q = arxiv_query(query)
        if not q:
            return []
        params = {"search_query": q, "start": 0, "max_results": limit,
                  "sortBy": "submittedDate" if newest else "relevance", "sortOrder": "descending"}
        return arxiv_feed(await self.f.get(ARXIV, params, ttl=ttl, min_interval=3.1))

    async def by_id(self, arxiv_id: str) -> PaperMeta | None:
        found = arxiv_feed(await self.f.get(ARXIV, {"id_list": arxiv_id}, ttl=30 * DAY, min_interval=3.1))
        return found[0] if found else None


# --- Semantic Scholar (solo con clave) --------------------------------------------------------

S2_FIELDS = "title,abstract,tldr,year,venue,authors,externalIds,citationCount,referenceCount,openAccessPdf,publicationTypes"


def s2_paper(p: dict[str, Any]) -> PaperMeta | None:
    if not p or not p.get("title"):
        return None
    ext = p.get("externalIds") or {}
    return PaperMeta(
        title=p["title"], doi=ext.get("DOI"), arxiv_id=ext.get("ArXiv"), s2_id=p.get("paperId"),
        authors=[a["name"] for a in p.get("authors") or [] if a.get("name")][:30],
        year=p.get("year"), venue=p.get("venue") or None, abstract=p.get("abstract"),
        tldr=(p.get("tldr") or {}).get("text"), citation_count=p.get("citationCount"),
        reference_count=p.get("referenceCount"), pub_types=p.get("publicationTypes") or [],
        oa_pdf_url=(p.get("openAccessPdf") or {}).get("url") or None)


class SemanticScholar:
    def __init__(self, fetcher: Fetcher, db: DB):
        self.f = fetcher
        self.db = db

    @property
    def enabled(self) -> bool:
        return bool(self.db.setting("s2_api_key"))

    async def search(self, query: str, limit: int = 20) -> list[PaperMeta]:
        if not self.enabled:
            return []
        params = {"query": query.replace("-", " "), "limit": limit, "fields": S2_FIELDS}
        body = await self.f.get(f"{S2}/paper/search", params, min_interval=1.05,
                                headers={"x-api-key": str(self.db.setting("s2_api_key"))})
        return [m for m in map(s2_paper, json.loads(body).get("data") or []) if m]


# --- Crossref ---------------------------------------------------------------------------------


def crossref_work(item: dict[str, Any]) -> PaperMeta | None:
    title = " ".join(item.get("title") or [])
    if not title:
        return None
    parts = ((item.get("issued") or {}).get("date-parts") or [[None]])[0]
    year = parts[0] if parts and isinstance(parts[0], int) else None
    published = "-".join(f"{n:02d}" if i else str(n) for i, n in enumerate(parts)) if len(parts) == 3 and year else None
    # El abstract viene en JATS («<jats:p>…</jats:p>»), a veces con «Abstract» delante.
    abstract = unicodedata.normalize("NFKC", re.sub(r"<[^>]+>", " ", item.get("abstract") or ""))  # «eﬀects» → «effects»
    abstract = re.sub(r"^\s*(abstract|resumen|summary)\b[:.]?", "", abstract, flags=re.I).strip() or None
    return PaperMeta(
        title=re.sub(r"<[^>]+>", "", title), doi=item.get("DOI"),
        authors=[" ".join(filter(None, (a.get("given"), a.get("family")))) or a.get("name", "")
                 for a in item.get("author") or [] if a.get("family") or a.get("name")][:30],
        year=year, published=published, venue=(item.get("container-title") or [None])[0] or None,
        abstract=abstract, citation_count=item.get("is-referenced-by-count"),
        pub_types=[item["type"]] if item.get("type") else [], url=item.get("URL"))


class Crossref:
    def __init__(self, fetcher: Fetcher):
        self.f = fetcher

    async def search(self, query: str, limit: int = 15) -> list[PaperMeta]:
        params = {"query.bibliographic": query[:300], "rows": limit, "filter": "has-abstract:true", "select": CR_SELECT}
        items = (json.loads(await self.f.get(CROSSREF, params, min_interval=0.2)).get("message") or {}).get("items") or []
        return [m for m in map(crossref_work, items) if m]
