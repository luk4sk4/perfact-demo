"""Grafo de papers relacionados y propuestas a partir de las referencias.

Como Connected Papers, el grafo no es un árbol de citas: une papers que se parecen.
El parecido sale de dos medidas clásicas de bibliometría, con datos de OpenAlex:
- acoplamiento bibliográfico: dos papers comparten referencias;
- co-citación: otros papers los citan juntos.
"""

from __future__ import annotations

import asyncio
import math
from typing import Any

import numpy as np

from . import papers
from .db import DB
from .embed import Embedder, ensure_abstracts, from_blob, paper_scores
from .sources import OpenAlex, SourceError, openalex_work

MAX_NODES = 36


def _wid(work: dict[str, Any]) -> str:
    return (work.get("id") or "").rsplit("/", 1)[-1]


def _refs(work: dict[str, Any]) -> set[str]:
    return {r.rsplit("/", 1)[-1] for r in work.get("referenced_works") or []}


def coupling(a: set[str], b: set[str]) -> float:
    """Referencias compartidas, normalizadas (coseno de Salton)."""
    return len(a & b) / math.sqrt(len(a) * len(b)) if a and b else 0.0


class Graphs:
    def __init__(self, db: DB, embedder: Embedder, openalex: OpenAlex):
        self.db, self.embedder, self.openalex = db, embedder, openalex

    async def seed_work(self, paper_id: int) -> dict[str, Any]:
        row = self.db.one("SELECT * FROM papers WHERE id=?", (paper_id,))
        if not row:
            raise KeyError(paper_id)
        work = None
        if row["openalex_id"]:
            found = await self.openalex.by_ids([row["openalex_id"]])
            work = found[0] if found else None
        if work is None:
            work = await self.openalex.lookup(doi=row["doi"], arxiv_id=row["arxiv_id"], title=row["title"])
            if work:
                a, b = papers.title_key(work.get("display_name") or ""), row["title_key"]
                if not (row["doi"] or row["arxiv_id"]) and not (a and b and (a in b or b in a)):
                    work = None
        if work is None:
            raise SourceError("OpenAlex no conoce este paper, así que no puedo sacar sus citas.")
        if not row["openalex_id"] and not self.db.one("SELECT 1 FROM papers WHERE openalex_id=?", (_wid(work),)):
            self.db.run("UPDATE papers SET openalex_id=? WHERE id=?", (_wid(work), paper_id))
        return work

    async def build(self, paper_id: int) -> dict[str, Any]:
        seed = await self.seed_work(paper_id)
        sid, seed_refs = _wid(seed), _refs(seed)
        refs, citing = await asyncio.gather(self.openalex.references(sid), self.openalex.citing(sid))
        works: dict[str, dict[str, Any]] = {}
        relation: dict[str, str] = {}
        for w in refs:
            works[_wid(w)] = w
            relation[_wid(w)] = "reference"
        for w in citing:
            relation[_wid(w)] = "both" if _wid(w) in works else "citing"
            works[_wid(w)] = w
        works.pop(sid, None)
        if not works:
            raise SourceError("OpenAlex no tiene referencias ni citas de este paper todavía.")
        ref_sets = {wid: _refs(w) for wid, w in works.items()}
        citing_sets = [_refs(w) for w in citing]
        # Co-citación con la semilla: cuántos de los que citan a la semilla citan también a este.
        cocited = {wid: sum(1 for s in citing_sets if wid in s) for wid in works}
        top_co = max(cocited.values(), default=0) or 1
        score = {wid: coupling(ref_sets[wid], seed_refs) + cocited[wid] / top_co for wid in works}
        chosen = sorted(works, key=lambda w: -score[w])[:MAX_NODES]

        nodes = []
        ids: dict[str, int] = {sid: paper_id}
        for wid in chosen:
            meta = openalex_work(works[wid])
            if not meta:
                continue
            ids[wid] = papers.upsert(self.db, meta)
        chosen = [w for w in chosen if w in ids and ids[w] != paper_id]
        by_id = {p["id"]: p for p in papers.get_many(self.db, list(ids.values()))}
        nodes.append({**by_id[paper_id], "relation": "seed", "similarity": 1.0})
        top = max((score[w] for w in chosen), default=1.0) or 1.0
        for wid in chosen:
            nodes.append({**by_id[ids[wid]], "relation": relation[wid], "similarity": round(score[wid] / top, 3)})

        # Aristas: semilla con cada nodo, y entre nodos los pares que más referencias comparten.
        edges = [{"source": paper_id, "target": ids[w], "weight": round(max(0.15, score[w] / top), 3)} for w in chosen]
        pair: list[tuple[float, str, str]] = []
        for i, a in enumerate(chosen):
            for b in chosen[i + 1:]:
                w = coupling(ref_sets[a], ref_sets[b]) + (0.3 if a in ref_sets[b] or b in ref_sets[a] else 0.0)
                if w >= 0.12:
                    pair.append((w, a, b))
        pair.sort(reverse=True)
        degree: dict[str, int] = {}
        for w, a, b in pair:
            if degree.get(a, 0) >= 4 or degree.get(b, 0) >= 4:
                continue
            degree[a] = degree.get(a, 0) + 1
            degree[b] = degree.get(b, 0) + 1
            edges.append({"source": ids[a], "target": ids[b], "weight": round(min(1.0, w), 3)})

        def listing(kind: str, key) -> list[int]:
            pool = [w for w in works if relation[w] in (kind, "both") and w in ids]
            return [ids[w] for w in sorted(pool, key=key)[:8]]

        return {
            "seed": paper_id, "nodes": nodes, "edges": edges,
            # Trabajos previos: lo más citado de lo que cita la semilla. Derivados: lo más citado de lo que la cita.
            "prior": listing("reference", lambda w: -(works[w].get("cited_by_count") or 0)),
            "derivative": listing("citing", lambda w: -(works[w].get("cited_by_count") or 0)),
            "counts": {"references": len(refs), "citing": len(citing)},
        }

    async def suggest_from_references(self, paper_id: int, english_question: str, exclude: set[int],
                                      limit: int = 8) -> list[dict[str, Any]]:
        """De las referencias de un paper, las que más tienen que ver con la pregunta y aún no están."""
        seed = await self.seed_work(paper_id)
        refs = await self.openalex.references(_wid(seed))
        ids = []
        for w in refs:
            meta = openalex_work(w)
            if meta and meta.abstract:
                ids.append(papers.upsert(self.db, meta))
        ids = [i for i in dict.fromkeys(ids) if i not in exclude and i != paper_id]
        if not ids:
            return []
        await asyncio.to_thread(ensure_abstracts, self.db, self.embedder, ids)
        qvec = await asyncio.to_thread(self.embedder.query, english_question)
        sims = paper_scores(self.db, qvec, ids)
        # Cuántos papers ya analizados citan también a esta referencia (por parecido con ellos, si hay).
        peers = self._centroid(exclude)
        out = []
        for p in papers.get_many(self.db, ids):
            sim = sims.get(p["id"], 0.0)
            near = float(self._vec(p["id"]) @ peers) if peers is not None and self._vec(p["id"]) is not None else 0.0
            out.append({**p, "similarity": round(sim, 3), "score": round(0.75 * sim + 0.25 * near, 4)})
        out.sort(key=lambda p: -p["score"])
        return [p for p in out if p["similarity"] >= 0.5][:limit]

    def _vec(self, paper_id: int) -> np.ndarray | None:
        row = self.db.one("SELECT embedding FROM chunks WHERE paper_id=? AND kind='abstract'", (paper_id,))
        return from_blob(row["embedding"]) if row else None

    def _centroid(self, ids: set[int]) -> np.ndarray | None:
        vecs = [v for v in (self._vec(i) for i in ids) if v is not None]
        if not vecs:
            return None
        c = np.mean(np.stack(vecs), axis=0)
        return c / max(float(np.linalg.norm(c)), 1e-9)
