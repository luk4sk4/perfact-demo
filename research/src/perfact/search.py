"""Búsqueda semántica: varias fuentes, sin duplicados, ordenadas por parecido con la pregunta."""

from __future__ import annotations

import asyncio
import logging
import math
from typing import Any

from . import papers, prompts
from .db import DB
from .embed import Embedder, ensure_abstracts, library_search, paper_scores
from .llm import Claude
from .papers import PaperMeta
from .sources import Arxiv, Crossref, OpenAlex, SemanticScholar, SourceError, openalex_work

log = logging.getLogger(__name__)


class Searcher:
    def __init__(self, db: DB, embedder: Embedder, claude: Claude, openalex: OpenAlex, arxiv: Arxiv,
                 s2: SemanticScholar, crossref: Crossref | None = None):
        self.db, self.embedder, self.claude = db, embedder, claude
        self.openalex, self.arxiv, self.s2, self.crossref = openalex, arxiv, s2, crossref

    async def plan(self, question: str) -> dict[str, Any]:
        """Traduce la pregunta al inglés y propone las consultas (una llamada corta, en caché)."""
        reply = await self.claude.call("plan", prompts.PLAN_SYSTEM, question.strip(), prompts.PLAN_SCHEMA)
        plan = reply.data
        plan["queries"] = [q.strip() for q in plan.get("queries", []) if q.strip()][:3] or [plan["english_question"]]
        plan["language"] = (plan.get("language") or "es")[:2].lower()
        return plan

    async def gather(self, plan: dict[str, Any], *, per_source: int = 20) -> tuple[list[int], dict[str, Any]]:
        """Lanza las consultas en todas las fuentes y guarda lo encontrado. Devuelve ids y un resumen."""
        english = plan["english_question"]
        queries = plan["queries"]
        report: dict[str, Any] = {"openalex": 0, "arxiv": 0, "crossref": 0, "semantic_scholar": 0, "library": 0,
                                  "notes": []}

        async def from_openalex() -> list[PaperMeta]:
            jobs = [self.openalex.semantic(english, 25)] + [self.openalex.search(q, per_source) for q in queries[:2]]
            out: list[PaperMeta] = []
            for result in await asyncio.gather(*jobs, return_exceptions=True):
                if isinstance(result, BaseException):
                    _note(report, "OpenAlex", result)
                    continue
                out += [m for m in map(openalex_work, result) if m]
            report["openalex"] = len(out)
            return out

        async def from_arxiv() -> list[PaperMeta]:
            out: list[PaperMeta] = []
            for q in queries[:1]:  # arXiv pide 3 s entre peticiones: una basta (OpenAlex también indexa arXiv)
                try:
                    out += await self.arxiv.search(q, 12)
                except SourceError as exc:
                    _note(report, "arXiv", exc)
                    break
            report["arxiv"] = len(out)
            return out

        async def from_s2() -> list[PaperMeta]:
            try:
                out = await self.s2.search(queries[0], per_source)
            except SourceError as exc:
                _note(report, "Semantic Scholar", exc)
                return []
            report["semantic_scholar"] = len(out)
            return out

        async def from_crossref() -> list[PaperMeta]:
            if self.crossref is None:
                return []
            try:
                out = await self.crossref.search(queries[0], per_source)
            except SourceError as exc:
                _note(report, "Crossref", exc)
                return []
            report["crossref"] = len(out)
            return out

        found = await asyncio.gather(from_openalex(), from_arxiv(), from_crossref(), from_s2())
        ids: list[int] = []
        seen: set[int] = set()
        for meta in (m for group in found for m in group):
            try:
                pid = papers.upsert(self.db, meta)
            except ValueError:
                continue
            if pid not in seen:
                seen.add(pid)
                ids.append(pid)
        # Lo que ya está en la biblioteca también cuenta, aunque las fuentes no lo devuelvan hoy.
        for pid, score in await asyncio.to_thread(library_search, self.db, self.embedder, english, 12):
            if score >= 0.55 and pid not in seen:
                seen.add(pid)
                ids.append(pid)
                report["library"] += 1
        return ids, report

    async def rank(self, english: str, ids: list[int], limit: int) -> list[dict[str, Any]]:
        """Ordena por parecido de la pregunta con título y abstract, con un empujón pequeño a lo citado."""
        if not ids:
            return []
        await asyncio.to_thread(ensure_abstracts, self.db, self.embedder, ids)
        qvec = await asyncio.to_thread(self.embedder.query, english)
        sims = paper_scores(self.db, qvec, ids)
        rows = {p["id"]: p for p in papers.get_many(self.db, ids)}
        scored = []
        for pid in ids:
            p = rows.get(pid)
            if not p:
                continue
            sim = sims.get(pid, 0.0)
            cites = p["citation_count"] or 0
            score = sim + 0.02 * min(math.log10(1 + cites), 4)
            if not p["abstract"] and not p["fulltext"]:
                score -= 0.25  # sin abstract no hay nada que leer
            if p["fulltext"]:
                score += 0.03  # a igualdad, mejor el que se puede leer entero
            scored.append({**p, "score": round(score, 4), "similarity": round(sim, 4)})
        scored.sort(key=lambda p: -p["score"])
        return scored[:limit]

    async def search(self, text: str, limit: int = 30) -> dict[str, Any]:
        plan = await self.plan(text)
        ids, report = await self.gather(plan)
        return {"plan": plan, "report": report, "results": await self.rank(plan["english_question"], ids, limit)}


def _note(report: dict[str, Any], source: str, exc: BaseException) -> None:
    message = str(exc) if isinstance(exc, SourceError) else f"{source}: {type(exc).__name__}"
    log.warning("búsqueda en %s falló: %s", source, exc)
    if message not in report["notes"]:
        report["notes"].append(message)
