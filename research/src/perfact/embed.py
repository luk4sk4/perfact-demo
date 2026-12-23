"""Embeddings locales (fastembed, ONNX en CPU) y búsqueda por parecido.

El modelo es inglés (bge-small, 384 dimensiones, 67 MB): los papers están en inglés y
las preguntas en español se traducen antes en el planificador. Los vectores se guardan
normalizados en `chunks.embedding`; con una biblioteca personal (miles de fragmentos)
comparar contra todos con numpy tarda milisegundos y no hace falta un índice.
"""

from __future__ import annotations

import threading
from collections.abc import Sequence

import numpy as np

from .config import EMBED_DIM, EMBED_MODEL, Paths
from .db import DB

QUERY_PREFIX = "Represent this sentence for searching relevant passages: "


class Embedder:
    def __init__(self, paths: Paths):
        self.paths = paths
        self._model = None
        self._lock = threading.Lock()

    def _load(self):
        if self._model is None:
            from fastembed import TextEmbedding  # tarda: se importa solo al usarlo
            self._model = TextEmbedding(EMBED_MODEL, cache_dir=str(self.paths.models))
        return self._model

    def passages(self, texts: Sequence[str]) -> np.ndarray:
        if not texts:
            return np.zeros((0, EMBED_DIM), dtype=np.float32)
        with self._lock:
            vectors = np.array(list(self._load().embed([t[:4000] for t in texts], batch_size=32)), dtype=np.float32)
        return _unit(vectors)

    def query(self, text: str) -> np.ndarray:
        return self.passages([QUERY_PREFIX + text])[0]


def _unit(v: np.ndarray) -> np.ndarray:
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def to_blob(vector: np.ndarray) -> bytes:
    return np.asarray(vector, dtype=np.float32).tobytes()


def from_blob(blob: bytes) -> np.ndarray:
    return np.frombuffer(blob, dtype=np.float32)


def ensure_abstracts(db: DB, embedder: Embedder, paper_ids: Sequence[int]) -> None:
    """Crea (con su vector) el fragmento «título + abstract» de los papers que no lo tengan."""
    if not paper_ids:
        return
    marks = ",".join("?" * len(paper_ids))
    rows = db.all(
        f"SELECT p.id, p.title, p.abstract FROM papers p WHERE p.id IN ({marks}) AND NOT EXISTS "
        "(SELECT 1 FROM chunks c WHERE c.paper_id=p.id AND c.kind='abstract')", paper_ids)
    if not rows:
        return
    texts = [r["abstract"] or r["title"] for r in rows]
    vectors = embedder.passages([f"{r['title']}. {r['abstract'] or ''}" for r in rows])
    with db.tx() as c:
        for row, text, vector in zip(rows, texts, vectors, strict=True):
            c.execute("INSERT INTO chunks(paper_id, kind, ord, text, embedding) VALUES(?, 'abstract', 0, ?, ?)",
                      (row["id"], text, to_blob(vector)))


def paper_scores(db: DB, query_vec: np.ndarray, paper_ids: Sequence[int]) -> dict[int, float]:
    """Parecido de la pregunta con el abstract de cada paper (coseno, -1..1)."""
    if not paper_ids:
        return {}
    marks = ",".join("?" * len(paper_ids))
    rows = db.all(f"SELECT paper_id, embedding FROM chunks WHERE kind='abstract' AND paper_id IN ({marks})",
                  paper_ids)
    if not rows:
        return {}
    matrix = np.stack([from_blob(r["embedding"]) for r in rows])
    scores = matrix @ query_vec
    return {r["paper_id"]: float(s) for r, s in zip(rows, scores, strict=True)}


_STOP = set("the a an of and or for to in on with by is are was be do does can how what which than that this "
            "from as at it its into versus vs using use via not no yes".split())
# Donde un paper da sus cifras: estas secciones tienen cupo propio entre los pasajes.
RESULT_SECTIONS = ("experiment", "evaluation", "result", "discussion", "limitation", "ablation")


def _fts_query(text: str) -> str:
    words = []
    for w in "".join(c if c.isalnum() else " " for c in text).split():
        # Las siglas de dos letras (BC, RL) cuentan; las palabras vacías, no.
        if w.lower() in _STOP or len(w) < 2 or (len(w) == 2 and not w.isupper()):
            continue
        if w not in words:
            words.append(w)
    return " OR ".join(f'"{w}"' for w in words[:20])


def top_chunks(db: DB, embedder: Embedder, paper_id: int, queries: Sequence[str], k: int = 10) -> list[dict]:
    """Los fragmentos del texto completo de un paper que mejor responden a las consultas.

    Mezcla dos órdenes (parecido semántico y coincidencia de palabras, BM25) con
    «reciprocal rank fusion»: un fragmento sube si cualquiera de los dos lo pone arriba.
    La introducción y las conclusiones se parecen mucho a cualquier pregunta, pero las
    cifras están en los experimentos: casi la mitad de los huecos se reserva para esas
    secciones. El abstract (ya va aparte) y la bibliografía no cuentan.
    """
    rows = db.all("SELECT id, ord, page, section, text, embedding, w_start, w_end FROM chunks "
                  "WHERE paper_id=? AND kind='fulltext' AND coalesce(section,'') NOT IN ('Referencias', 'Abstract') "
                  "ORDER BY ord", (paper_id,))
    if not rows:
        return []
    matrix = np.stack([from_blob(r["embedding"]) for r in rows])
    fused: dict[int, float] = {}
    for q in queries:
        sims = matrix @ embedder.query(q)
        for rank, idx in enumerate(np.argsort(-sims)[: k * 3]):
            fused[rows[idx]["id"]] = fused.get(rows[idx]["id"], 0.0) + 1.0 / (60 + rank)
        fts = _fts_query(q)
        if fts:
            hits = db.all("SELECT c.id FROM chunks_fts f JOIN chunks c ON c.id=f.rowid "
                          "WHERE chunks_fts MATCH ? AND c.paper_id=? AND c.kind='fulltext' "
                          "AND coalesce(c.section,'') NOT IN ('Referencias', 'Abstract') "
                          "ORDER BY bm25(chunks_fts) LIMIT ?", (fts, paper_id, k * 3))
            for rank, hit in enumerate(hits):
                fused[hit["id"]] = fused.get(hit["id"], 0.0) + 1.0 / (60 + rank)
    by_id = {r["id"]: r for r in rows}
    ranked = sorted(fused, key=lambda i: -fused[i])
    results = [i for i in ranked if any(h in (by_id[i]["section"] or "").lower() for h in RESULT_SECTIONS)]
    reserved = results[: (k * 2) // 5]
    best = reserved + [i for i in ranked if i not in reserved][: k - len(reserved)]
    return [dict(by_id[i]) | {"embedding": None} for i in sorted(best, key=lambda i: by_id[i]["ord"])]


def library_search(db: DB, embedder: Embedder, query: str, limit: int = 20) -> list[tuple[int, float]]:
    """Papers ya guardados (con abstract o texto completo) más parecidos a la consulta."""
    rows = db.all("SELECT c.paper_id, c.embedding FROM chunks c JOIN papers p ON p.id=c.paper_id "
                  "WHERE c.embedding IS NOT NULL AND (p.in_library=1 OR p.fulltext=1) "
                  "AND coalesce(c.section,'')<>'Referencias'")
    if not rows:
        return []
    sims = np.stack([from_blob(r["embedding"]) for r in rows]) @ embedder.query(query)
    best: dict[int, float] = {}
    for row, s in zip(rows, sims, strict=True):
        if s > best.get(row["paper_id"], -1.0):
            best[row["paper_id"]] = float(s)
    return sorted(best.items(), key=lambda kv: -kv[1])[:limit]
