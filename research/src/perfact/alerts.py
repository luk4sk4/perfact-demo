"""Alertas: una pregunta guardada que se vuelve a buscar cada día.

No gasta llamadas a Claude salvo una al crearla (traducir la pregunta, y va a la caché):
los papers nuevos se puntúan con los embeddings locales. Mientras PERFACT está abierto,
un bucle revisa las alertas que llevan más de 20 horas sin mirarse.
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from . import papers
from .db import DB, now
from .embed import Embedder, ensure_abstracts, paper_scores
from .search import Searcher
from .sources import SourceError, openalex_work

log = logging.getLogger(__name__)

MIN_SIMILARITY = 0.62  # por debajo, el paper nuevo no tiene que ver con la pregunta
FIRST_WINDOW_DAYS = 60
EVERY_HOURS = 20


class Alerts:
    def __init__(self, db: DB, embedder: Embedder, searcher: Searcher):
        self.db, self.embedder, self.searcher = db, embedder, searcher
        self._loop_task: asyncio.Task | None = None

    async def create(self, query: str) -> int:
        plan = await self.searcher.plan(query)
        aid = int(self.db.run("INSERT INTO alerts(query, english, created_at) VALUES(?,?,?)",
                              (query.strip(), plan["english_question"] + "\n" + "\n".join(plan["queries"]), now())).lastrowid)
        await self.check(aid)
        return aid

    def list(self) -> list[dict[str, Any]]:
        out = []
        for a in self.db.all("SELECT * FROM alerts ORDER BY id DESC"):
            # Lo no visto primero y, dentro, lo más reciente: una alerta se lee como un boletín de novedades.
            hits = self.db.all("SELECT h.paper_id, h.score, h.first_seen, h.seen FROM alert_hits h "
                               "JOIN papers p ON p.id=h.paper_id WHERE h.alert_id=? "
                               "ORDER BY h.seen, p.published DESC, h.score DESC LIMIT 60", (a["id"],))
            by_id = {p["id"]: p for p in papers.get_many(self.db, [h["paper_id"] for h in hits])}
            out.append({
                "id": a["id"], "query": a["query"], "created_at": a["created_at"],
                "last_checked": a["last_checked"], "last_error": a["last_error"],
                "unseen": sum(1 for h in hits if not h["seen"]),
                "hits": [{**by_id[h["paper_id"]], "score": h["score"], "first_seen": h["first_seen"],
                          "seen": bool(h["seen"])} for h in hits if h["paper_id"] in by_id],
            })
        return out

    def unseen_total(self) -> int:
        return self.db.val("SELECT count(*) FROM alert_hits WHERE seen=0") or 0

    def mark_seen(self, alert_id: int) -> None:
        self.db.run("UPDATE alert_hits SET seen=1 WHERE alert_id=?", (alert_id,))

    def delete(self, alert_id: int) -> None:
        self.db.run("DELETE FROM alerts WHERE id=?", (alert_id,))

    async def check(self, alert_id: int) -> int:
        """Busca papers publicados desde la última revisión. Devuelve cuántos nuevos encontró."""
        a = self.db.one("SELECT * FROM alerts WHERE id=?", (alert_id,))
        if not a:
            raise KeyError(alert_id)
        english, *queries = (a["english"] or a["query"]).split("\n")
        queries = queries or [english]
        since = (a["last_checked"] - 7 * 86400) if a["last_checked"] else now() - FIRST_WINDOW_DAYS * 86400
        from_date = time.strftime("%Y-%m-%d", time.gmtime(since))
        found: list[Any] = []
        errors: list[str] = []
        try:  # consulta fresca: una hora de caché como mucho
            found += [m for m in map(openalex_work, await self.searcher.openalex.search(
                queries[0], 40, from_date=from_date, ttl=3600)) if m]
        except SourceError as exc:
            errors.append(str(exc))
        try:
            recent = await self.searcher.arxiv.search(queries[0], 25, newest=True, ttl=3600)
            found += [m for m in recent if (m.published or "") >= from_date]
        except SourceError as exc:
            errors.append(str(exc))
        ids = list(dict.fromkeys(papers.upsert(self.db, m) for m in found if m.title))
        new = 0
        if ids:
            await asyncio.to_thread(ensure_abstracts, self.db, self.embedder, ids)
            qvec = await asyncio.to_thread(self.embedder.query, english)
            for pid, sim in paper_scores(self.db, qvec, ids).items():
                if sim >= MIN_SIMILARITY:
                    cur = self.db.run("INSERT OR IGNORE INTO alert_hits(alert_id, paper_id, score, first_seen) "
                                      "VALUES(?,?,?,?)", (alert_id, pid, round(sim, 3), now()))
                    new += cur.rowcount
        self.db.run("UPDATE alerts SET last_checked=?, last_error=? WHERE id=?",
                    (now(), " ".join(errors) or None, alert_id))
        return new

    def start(self) -> None:
        if self._loop_task is None:
            self._loop_task = asyncio.get_running_loop().create_task(self._loop())

    async def _loop(self) -> None:
        await asyncio.sleep(20)  # deja arrancar la app
        while True:
            due = self.db.all("SELECT id FROM alerts WHERE last_checked IS NULL OR last_checked<?",
                              (now() - EVERY_HOURS * 3600,))
            for row in due:
                try:
                    await self.check(row["id"])
                except Exception:
                    log.exception("alerta %s falló", row["id"])
            await asyncio.sleep(1800)
