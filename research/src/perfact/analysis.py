"""Responder una pregunta con citas comprobadas.

El recorrido (inspirado en PaperQA2: buscar → resumir cada fuente frente a la pregunta →
escribir solo con lo resumido), con una diferencia: cada dato lleva su cita literal y el
código comprueba que existe antes de dejarlo pasar.

  1. plan      una llamada corta: pregunta en inglés + consultas
  2. search    OpenAlex + arXiv + Crossref + biblioteca, ordenado con embeddings locales
  3. read      una llamada por paper (en paralelo): hallazgos con cita, postura, tipo de estudio
               → cada cita se busca en el texto; la que no está, se descarta
  4. write     una llamada: la respuesta, frase a frase, cada una atada a sus hallazgos
  5. check     una llamada: ¿las citas sostienen de verdad cada frase?
  6. en código: consenso, calidad de cada estudio y qué textos completos faltan

Re-analizar repite el recorrido con los mismos papers: las llamadas cuya entrada no cambió
salen de la caché, así que solo se paga lo nuevo.

Reunir los papers antes (por defecto en la web): tras 1 y 2 el análisis se para en el estado
`collecting`, sin haber leído nada. El usuario consigue los PDF que pueda, añade o quita papers
y pulsa «Hecho»: entonces `start` sigue desde 3 con la lista y los textos de ese momento. Es un
estado de la base de datos, no una tarea en memoria: sobrevive a cerrar PERFACT.
"""

from __future__ import annotations

import asyncio
import difflib
import json
import logging
import re
from collections import Counter
from typing import Any

from . import papers, pdf, prompts
from .db import DB, dumps, now
from .embed import Embedder, top_chunks
from .llm import Claude, LLMError
from .quotes import MIN_CHARS
from .search import Searcher

log = logging.getLogger(__name__)

PEER_REVIEWED_HINTS = (
    "icra", "iros", "robotics: science and systems", "rss", "conference on robot learning", "corl",
    "transactions on robotics", "robotics and automation letters", "international journal of robotics research",
    "science robotics", "autonomous robots", "humanoids", "neurips", "neural information processing",
    "icml", "iclr", "cvpr", "iccv", "eccv", "aaai", "ijcai", "transactions", "journal", "letters",
    "conference", "proceedings", "symposium", "nature", "science")
PREPRINT_HINTS = ("arxiv", "ssrn", "preprint", "biorxiv", "techrxiv", "openreview", "research square", "zenodo")
STUDY_LABELS = {
    "real_robot_experiment": "Experimento en robot real", "simulation_experiment": "Solo simulación",
    "sim_and_real": "Simulación y robot real", "benchmark_or_dataset": "Benchmark o dataset",
    "survey_or_review": "Revisión", "theory_or_analysis": "Teoría o análisis",
    "system_description": "Descripción de sistema", "other": "Otro",
}


# --- pasajes que ve Claude ---------------------------------------------------------------------


def build_passages(db: DB, embedder: Embedder, paper: dict[str, Any], queries: list[str], k: int = 10) -> list[dict]:
    """[P1] el abstract y, si hay PDF, los fragmentos del texto que mejor responden."""
    passages: list[dict[str, Any]] = []
    if paper["abstract"]:
        passages.append({"kind": "abstract", "text": paper["abstract"], "page": None, "section": None,
                         "chunk_id": None, "w_start": None, "w_end": None})
    if paper["fulltext"]:
        for ch in top_chunks(db, embedder, paper["id"], queries, k):
            passages.append({"kind": "fulltext", "text": ch["text"], "page": ch["page"], "section": ch["section"],
                             "chunk_id": ch["id"], "w_start": ch["w_start"], "w_end": ch["w_end"]})
    for i, p in enumerate(passages, start=1):
        p["id"] = f"P{i}"
    return passages


def format_passages(passages: list[dict]) -> str:
    out = []
    for p in passages:
        where = "abstract" if p["kind"] == "abstract" else f"page {p['page']}" + (f" · {p['section']}" if p["section"] else "")
        out.append(f"[{p['id']}] ({where})\n{p['text']}")
    return "\n\n".join(out)


def check_quote(db: DB, paper: dict[str, Any], passages: list[dict], quote: str, passage_id: str,
                min_chars: int = MIN_CHARS) -> dict[str, Any] | None:
    """Busca la cita en el texto del paper. Devuelve dónde está, o None si no es literal."""
    quote = (quote or "").strip()
    if not quote:
        return None
    passage = next((p for p in passages if p["id"] == (passage_id or "").strip().strip("[]")), None)
    if paper["fulltext"]:
        doc = pdf.document(db, paper["id"])
        if doc is not None:
            in_chunk = passage if passage and passage["kind"] == "fulltext" else None
            match = doc.find(quote, in_chunk["w_start"] if in_chunk else None,
                             in_chunk["w_end"] if in_chunk else None, min_chars=min_chars)
            if match:
                loc = doc.locate(match)
                word = pdf._bisect(doc.offsets, match.start)
                row = db.one("SELECT id, section FROM chunks WHERE paper_id=? AND kind='fulltext' "
                             "AND w_start<=? AND w_end>? LIMIT 1", (paper["id"], word, word))
                return {"source": "fulltext", "page": loc["page"], "section": row["section"] if row else None,
                        "chunk_id": row["id"] if row else None, "locator": loc,
                        "text": doc.text[match.start:match.end]}
    if paper["abstract"]:
        match = pdf.abstract_haystack(paper["abstract"]).find(quote, min_chars=min_chars)
        if match:
            return {"source": "abstract", "page": None, "section": None, "chunk_id": None,
                    "locator": {"spans": [list(s) for s in match.spans]},
                    "text": paper["abstract"][match.start:match.end]}
    return None


# --- calidad de un estudio (señales transparentes, no una nota opaca) -------------------------


def quality(paper: dict[str, Any], study: dict[str, Any], source: str) -> dict[str, Any]:
    venue = (paper.get("venue") or "").lower()
    reviewed: bool | None
    if not venue or any(h in venue for h in PREPRINT_HINTS):
        reviewed = False if venue else None
    else:
        reviewed = True if any(h in venue for h in PEER_REVIEWED_HINTS) else None
    year, cites = paper.get("year"), paper.get("citation_count")
    cited = None if cites is None or not year else cites / max(1, 2027 - year) >= 10
    yn = {"yes": True, "no": False}
    kind = study.get("type") or "other"
    real = yn.get(study.get("real_robot"))
    if kind in ("real_robot_experiment", "sim_and_real"):
        real = True
    elif kind == "simulation_experiment" and real is None:
        real = False
    signals = [
        {"key": "real_robot", "label": "Probado en robot real", "value": real},
        {"key": "baselines", "label": "Compara con otros métodos", "value": yn.get(study.get("baselines"))},
        {"key": "trials", "label": "Informa de repeticiones o estadística", "value": yn.get(study.get("trials_reported"))},
        {"key": "peer_reviewed", "label": "Publicado con revisión por pares", "value": reviewed},
        {"key": "code", "label": "Código o datos disponibles", "value": yn.get(study.get("code_available"))},
        {"key": "cited", "label": "Muy citado para su edad", "value": cited},
    ]
    experimental = kind in ("real_robot_experiment", "simulation_experiment", "sim_and_real", "benchmark_or_dataset")
    if not experimental:  # a una revisión o a un trabajo teórico no se le pide robot ni repeticiones
        signals = [s for s in signals if s["key"] in ("peer_reviewed", "cited", "code")]
    return {
        "type": kind, "type_label": STUDY_LABELS.get(kind, "Otro"),
        "score": sum(1 for s in signals if s["value"] is True), "max": len(signals), "signals": signals,
        # Lo que dice el abstract sobre el montaje es poco: se avisa en la interfaz.
        "from": source,
    }


# --- consenso ---------------------------------------------------------------------------------


def consensus(sources: list[dict[str, Any]]) -> dict[str, Any] | None:
    counted = [s for s in sources if s["stance"] in ("yes", "no", "mixed", "unclear") and s["stance_evidence"]]
    if not counted:
        return None
    counts = Counter(s["stance"] for s in counted)
    weights: Counter = Counter()
    for s in counted:  # peso: señales de rigor cumplidas (1 a 1+max)
        weights[s["stance"]] += 1 + s["quality"]["score"]
    decided = counts["yes"] + counts["no"] + counts["mixed"]
    verdict = "insufficient"
    if decided >= 3:
        top, n = max(((k, counts[k]) for k in ("yes", "no", "mixed")), key=lambda kv: kv[1])
        verdict = top if n / decided >= 0.6 else "mixed"
    return {
        "n": len(counted), "counts": {k: counts[k] for k in ("yes", "mixed", "no", "unclear")},
        "weighted": {k: weights[k] for k in ("yes", "mixed", "no", "unclear")},
        "verdict": verdict,
        "fulltext": sum(1 for s in counted if s["source"] == "fulltext"),
    }


def majority(sources: list[dict[str, Any]]) -> str | None:
    counts = Counter(s["stance"] for s in sources if s["stance"] in ("yes", "no") and s["stance_evidence"])
    if not counts:
        return None
    (top, n), *rest = counts.most_common(2)
    return top if not rest or rest[0][1] < n else None


# --- qué textos completos faltan ---------------------------------------------------------------


def gaps(result: dict[str, Any]) -> list[dict[str, Any]]:
    """Papers leídos solo por el abstract, ordenados por cuánto cambiaría la respuesta leerlos enteros."""
    sentences = result["answer"]
    evidence = result["evidence"]
    most = majority(result["sources"])
    out = []
    for s in result["sources"]:
        if s["source"] != "abstract" or s["relevance"] < 3:
            continue
        cited_in = sum(1 for sent in sentences if any(evidence.get(e, {}).get("paper_id") == s["paper_id"]
                                                      for e in sent["evidence"]))
        used = cited_in / len(sentences) if sentences else 0.0
        miss = s["missing"]["importance"] / 3
        pivot = 0.0
        reasons = []
        if cited_in:
            reasons.append(f"Sostiene {cited_in} de las {len(sentences)} frases de la respuesta, y solo he leído su abstract.")
        if s["missing"]["what"] and s["missing"]["importance"] >= 1:
            reasons.append(f"Falta por ver: {s['missing']['what'].rstrip('.')}.")
        if s["stance"] in ("unclear", "mixed"):
            pivot = 1.0
            reasons.append("El abstract no deja clara su postura: el texto completo la decidiría.")
        elif most and s["stance"] in ("yes", "no") and s["stance"] != most:
            pivot = 1.0
            reasons.append("Va contra la mayoría: conviene comprobar en qué condiciones.")
        if not reasons:
            reasons.append(f"Es de los más relevantes ({s['relevance']}/10) y solo he leído su abstract.")
        impact = 100 * (0.35 * s["relevance"] / 10 + 0.25 * miss + 0.25 * min(1.0, used * 2) + 0.15 * pivot)
        out.append({"paper_id": s["paper_id"], "impact": round(impact), "reasons": reasons})
    out.sort(key=lambda g: -g["impact"])
    return out


# --- qué cambió entre dos análisis ------------------------------------------------------------


def diff_runs(old: dict[str, Any], new: dict[str, Any]) -> dict[str, Any]:
    old_src = {s["paper_id"]: s for s in old["sources"]}
    new_src = {s["paper_id"]: s for s in new["sources"]}
    upgraded = [pid for pid, s in new_src.items()
                if pid in old_src and old_src[pid]["source"] == "abstract" and s["source"] == "fulltext"]
    stance_changes = [{"paper_id": pid, "before": old_src[pid]["stance"], "after": s["stance"]}
                      for pid, s in new_src.items() if pid in old_src and old_src[pid]["stance"] != s["stance"]]

    def finds(result: dict[str, Any], pid: int) -> dict[str, dict]:
        return {re.sub(r"\W+", "", e["quote"].lower())[:120]: e for e in result["evidence"].values()
                if e["paper_id"] == pid}

    added, removed = [], []
    for pid in new_src:
        before, after = (finds(old, pid) if pid in old_src else {}), finds(new, pid)
        added += [{"paper_id": pid, "claim": e["claim"], "quote": e["quote"], "source": e["source"],
                   "evidence_id": e["id"]} for k, e in after.items() if k not in before]
        removed += [{"paper_id": pid, "claim": e["claim"], "quote": e["quote"], "source": e["source"]}
                    for k, e in before.items() if k not in after]
    old_sent = [s["text"] for s in old["answer"]]
    sentences = []
    taken: set[int] = set()
    for i, s in enumerate(new["answer"]):
        best, ratio = None, 0.0
        for j, text in enumerate(old_sent):
            if j in taken:
                continue
            r = difflib.SequenceMatcher(None, text, s["text"]).ratio()
            if r > ratio:
                best, ratio = j, r
        if best is not None and ratio >= 0.55:
            taken.add(best)
            sentences.append({"index": i, "status": "same" if ratio > 0.985 else "changed",
                              **({"before": old_sent[best]} if ratio <= 0.985 else {})})
        else:
            sentences.append({"index": i, "status": "new"})
    dropped = [text for j, text in enumerate(old_sent) if j not in taken]
    changed = bool(upgraded or stance_changes or added or removed or dropped
                   or any(s["status"] != "same" for s in sentences)
                   or set(old_src) != set(new_src))
    return {
        "changed": changed, "upgraded": upgraded, "stance_changes": stance_changes,
        "added_papers": [p for p in new_src if p not in old_src],
        "removed_papers": [p for p in old_src if p not in new_src],
        "findings_added": added, "findings_removed": removed,
        "sentences": sentences, "sentences_removed": dropped,
        "short_before": old.get("short"), "short_after": new.get("short"),
        "consensus_before": old.get("consensus"), "consensus_after": new.get("consensus"),
    }


# --- qué pasó con cada paper tuyo -------------------------------------------------------------


def outcomes(result: dict[str, Any], mine: dict[int, list[str]], unread: list[dict[str, Any]],
             order: list[int]) -> list[dict[str, Any]]:
    """Para cada paper que añadiste o cuyo PDF trajiste: si la respuesta lo cita (y en qué frases),
    si lo leí y dio citas que no entraron, si no decía nada de la pregunta o si no pude leerlo.

    Así un paper tuyo nunca queda «leído y no usado» sin que lo veas."""
    cited: dict[int, list[int]] = {}
    for i, sent in enumerate(result["answer"]):
        for e in sent["evidence"]:
            pid = result["evidence"][e]["paper_id"]
            if i not in cited.setdefault(pid, []):
                cited[pid].append(i)
    in_answer = {e for sent in result["answer"] for e in sent["evidence"]}
    sources = {s["paper_id"]: s for s in result["sources"]}
    failed = {u["paper_id"]: u["reason"] for u in unread}
    out = []
    for pid in sorted(mine, key=lambda p: order.index(p) if p in order else len(order)):
        s = sources.get(pid)
        item: dict[str, Any] = {"paper_id": pid, "why": mine[pid], "sentences": [], "unused": [], "note": ""}
        if s is None:
            item["status"] = "unread"
            item["reason"] = failed.get(pid, "error")
        else:
            item["note"] = s.get("note") or ""
            item["unused"] = [e for e in s["findings"] if e not in in_answer]
            item["sentences"] = cited.get(pid, [])
            item["status"] = "cited" if item["sentences"] else "unused" if s["findings"] else "nothing"
        out.append(item)
    return out


# --- qué evidencia ve el redactor -------------------------------------------------------------

WRITER_MAX = 30  # hallazgos que recibe el redactor como mucho
WRITER_MIN_RELEVANCE = 3
MINE_MAX = 12  # de ellos, reservados para tus papers


def writer_evidence(sources: list[dict[str, Any]], evidence: dict[str, dict], mine: set[int]) -> list[dict]:
    """Los hallazgos que recibe el redactor, en orden de relevancia de su paper.

    De los demás papers, solo los de relevancia 3 o más y hasta llenar el cupo. Los de tus papers
    entran siempre (hasta MINE_MAX): tienen su cita comprobada y el lector los juzgó pertinentes
    para la pregunta, así que una relevancia baja o veinte hallazgos de otros no los dejan fuera
    sin que lo veas. Entrar no obliga a citarlos: el redactor y la comprobación siguen igual."""
    theirs = [evidence[i] for s in sources if s["paper_id"] in mine for i in s["findings"]][:MINE_MAX]
    others = [evidence[i] for s in sources if s["paper_id"] not in mine and s["relevance"] >= WRITER_MIN_RELEVANCE
              for i in s["findings"]][:WRITER_MAX - len(theirs)]
    chosen = {e["id"] for e in theirs + others}
    return [evidence[i] for s in sources for i in s["findings"] if i in chosen]


# --- el recorrido completo --------------------------------------------------------------------


class NoText(LLMError):
    """El paper no tiene ni abstract ni texto completo: no hay nada que leer."""


class Analyzer:
    def __init__(self, db: DB, embedder: Embedder, claude: Claude, searcher: Searcher):
        self.db, self.embedder, self.claude, self.searcher = db, embedder, claude, searcher
        self._tasks: set[asyncio.Task] = set()
        # Preguntas a las que les llegó un texto completo mientras ya se analizaban (ver `refresh`).
        self._again: set[int] = set()

    # ---- arrancar ----

    def ask(self, text: str, mode: str = "auto", *, collect: bool = False) -> dict[str, int]:
        """`collect`: planear y buscar, y esperar a que el usuario reúna los papers (ver `start`)."""
        with self.db.tx() as c:
            qid = c.execute("INSERT INTO questions(text, mode, collect, created_at) VALUES(?,?,?,?)",
                            (text.strip(), mode, 1 if collect else 0, now())).lastrowid
            rid = c.execute("INSERT INTO runs(question_id, status, stage, created_at) VALUES(?, 'running', ?, ?)",
                            (qid, dumps({"stage": "plan"}), now())).lastrowid
        self._spawn(self._collect(qid, rid) if collect else self._run(qid, rid, None))
        return {"question_id": qid, "run_id": rid}

    def start(self, question_id: int) -> dict[str, int]:
        """«Hecho»: el análisis que esperaba los papers sigue con la lista y los textos de ahora.

        Reutiliza el plan y la búsqueda guardados: no repite esas llamadas."""
        q = self.db.one("SELECT paper_ids FROM questions WHERE id=?", (question_id,))
        if not q:
            raise KeyError(question_id)
        waiting = self._waiting(question_id)
        if waiting is None:
            running = self.db.val("SELECT id FROM runs WHERE question_id=? AND status='running'", (question_id,))
            if running:  # doble clic en «Hecho»: el análisis ya está en marcha
                return {"question_id": question_id, "run_id": running}
            raise ValueError("Esta pregunta no está esperando papers.")
        ids = json.loads(q["paper_ids"])
        if not ids:
            raise ValueError("No queda ningún paper en la lista: añade alguno antes de analizar.")
        with self.db.tx() as c:
            c.execute("UPDATE runs SET status='running', stage=?, created_at=? WHERE id=?",
                      (dumps({"stage": "read", "done": 0, "total": len(ids)}), now(), waiting))
            c.execute("UPDATE questions SET collect=2 WHERE id=?", (question_id,))
        self._spawn(self._run(question_id, waiting, None))
        return {"question_id": question_id, "run_id": waiting}

    def add_papers(self, question_id: int, paper_ids: list[int]) -> list[int]:
        """Mientras se reúnen los papers: añade estos a la lista (al final). Devuelve los que eran nuevos.

        Los nuevos quedan apuntados como tuyos («added»)."""
        ids = self._collecting_ids(question_id)
        new = [p for p in dict.fromkeys(paper_ids) if p not in ids]
        if new:
            self.db.run("UPDATE questions SET paper_ids=? WHERE id=?", (dumps(ids + new), question_id))
            self.mark_mine(question_id, new, "added")
        return new

    def remove_paper(self, question_id: int, paper_id: int) -> None:
        ids = self._collecting_ids(question_id)
        with self.db.tx() as c:
            mine = json.loads(c.execute("SELECT mine FROM questions WHERE id=?", (question_id,)).fetchone()["mine"])
            mine.pop(str(paper_id), None)
            c.execute("UPDATE questions SET paper_ids=?, mine=? WHERE id=?",
                      (dumps([p for p in ids if p != paper_id]), dumps(mine), question_id))

    def mark_mine(self, question_id: int, paper_ids: list[int], why: str) -> None:
        """Apunta estos papers como tuyos en la pregunta: `added` (lo añadiste) o `fulltext` (trajiste su PDF)."""
        with self.db.tx() as c:
            row = c.execute("SELECT mine FROM questions WHERE id=?", (question_id,)).fetchone()
            if not row:
                return
            mine = json.loads(row["mine"] or "{}")
            for pid in paper_ids:
                tags = mine.setdefault(str(pid), [])
                if why not in tags:
                    tags.append(why)
            c.execute("UPDATE questions SET mine=? WHERE id=?", (dumps(mine), question_id))

    def mine(self, question_id: int) -> dict[int, list[str]]:
        raw = self.db.val("SELECT mine FROM questions WHERE id=?", (question_id,))
        return {int(k): v for k, v in json.loads(raw or "{}").items()}

    def note_fulltext(self, paper_ids: list[int]) -> None:
        """Llegó el texto completo de estos papers porque lo trajiste (PDF, «Traer», Zotero): en cada
        pregunta que los tiene en su lista pasan a ser tuyos, y su análisis dirá qué aportaron."""
        wanted = set(paper_ids)
        if not wanted:
            return
        for q in self.db.all("SELECT id, paper_ids FROM questions"):
            hits = [p for p in json.loads(q["paper_ids"]) if p in wanted]
            if hits:
                self.mark_mine(q["id"], hits, "fulltext")

    def _waiting(self, question_id: int) -> int | None:
        return self.db.val("SELECT id FROM runs WHERE question_id=? AND status='collecting' ORDER BY id DESC LIMIT 1",
                           (question_id,))

    def _collecting_ids(self, question_id: int) -> list[int]:
        q = self.db.one("SELECT paper_ids FROM questions WHERE id=?", (question_id,))
        if not q:
            raise KeyError(question_id)
        if self._waiting(question_id) is None:
            raise ValueError("La lista solo se cambia mientras reúnes los papers. Para añadir uno a una "
                             "respuesta ya hecha, usa «Más papers desde las referencias».")
        return json.loads(q["paper_ids"])

    def reanalyze(self, question_id: int, add_paper_ids: list[int] | None = None, *,
                  parent_id: int | None = None) -> dict[str, int]:
        """`parent_id`: con qué análisis comparar («Qué ha cambiado»); por defecto, el último terminado."""
        q = self.db.one("SELECT * FROM questions WHERE id=?", (question_id,))
        if not q:
            raise KeyError(question_id)
        running = self.db.one("SELECT id FROM runs WHERE question_id=? AND status='running'", (question_id,))
        if running:
            return {"question_id": question_id, "run_id": running["id"]}
        if self._waiting(question_id) is not None:  # esperaba los papers: analizar es pulsar «Hecho»
            return self.start(question_id)
        if q["collect"] == 1:  # falló al planear o buscar: se reintenta y se vuelve a esperar los papers
            rid = self.db.run("INSERT INTO runs(question_id, status, stage, created_at) VALUES(?, 'running', ?, ?)",
                              (question_id, dumps({"stage": "plan"}), now())).lastrowid
            self._spawn(self._collect(question_id, rid))
            return {"question_id": question_id, "run_id": rid}
        parent = parent_id or self.db.val(
            "SELECT id FROM runs WHERE question_id=? AND status='done' ORDER BY id DESC LIMIT 1", (question_id,))
        with self.db.tx() as c:
            if add_paper_ids:
                ids = json.loads(q["paper_ids"])
                new = [p for p in add_paper_ids if p not in ids]
                c.execute("UPDATE questions SET paper_ids=? WHERE id=?", (dumps(ids + new), question_id))
                self.mark_mine(question_id, new, "added")  # misma transacción (tx es reentrante)
            rid = c.execute("INSERT INTO runs(question_id, parent_id, status, stage, created_at) "
                            "VALUES(?, ?, 'running', ?, ?)",
                            (question_id, parent, dumps({"stage": "read"}), now())).lastrowid
        self._spawn(self._run(question_id, rid, parent))
        return {"question_id": question_id, "run_id": rid}

    def refresh(self, question_ids: list[int]) -> list[dict[str, int]]:
        """Vuelve a analizar estas preguntas porque llegó el texto completo de alguno de sus papers.

        Cómo se agrupan los textos que llegan seguidos (varios PDF, «Traer los abiertos», Zotero):
        - Si la pregunta no se está analizando, arranca ya un re-análisis.
        - Si ya hay uno en marcha, puede que haya leído los papers antes de que llegara este texto
          (lee todos al principio de la etapa «read»). No se lanza otro en paralelo: se apunta la
          pregunta en `_again` y, cuando el actual termina bien, se lanza uno más. Da igual cuántos
          textos lleguen mientras tanto: es un conjunto, así que queda como mucho uno pendiente por
          pregunta, y ese leerá todos los que hayan llegado. La caché de Claude hace que solo se
          paguen los papers cuyo texto cambió.
        - Si el análisis en marcha falla, no se repite (seguramente fallaría igual, p. ej. por el
          límite de uso): la pregunta queda marcada como desactualizada y la web ofrece reanalizar.
        Un lote que llega en una sola petición (subir varios PDF, sincronizar Zotero) llama aquí una
        vez al final, con todas sus preguntas, y así arranca un único análisis por pregunta.
        """
        out = []
        for qid in dict.fromkeys(question_ids):
            if self._waiting(qid) is not None or self.db.val("SELECT collect FROM questions WHERE id=?", (qid,)) == 1:
                continue  # aún reúne los papers: no hay nada que re-analizar, se lee todo al pulsar «Hecho»
            running = self.db.val("SELECT id FROM runs WHERE question_id=? AND status='running'", (qid,))
            if running:
                self._again.add(qid)
                out.append({"question_id": qid, "run_id": running, "queued": True})
            elif self.db.val("SELECT 1 FROM questions WHERE id=?", (qid,)):
                out.append({**self.reanalyze(qid), "queued": False})
        return out

    def _spawn(self, coro) -> None:
        task = asyncio.get_running_loop().create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def recover(self) -> None:
        """Al arrancar: los análisis que quedaron a medias (se cerró la app) se marcan como interrumpidos.

        Los que esperan los papers (`collecting`) no estaban corriendo: siguen esperando."""
        self.db.run("UPDATE runs SET status='error', error='Se interrumpió al cerrar PERFACT. Vuelve a lanzarlo.', "
                    "finished_at=? WHERE status='running'", (now(),))

    def _stage(self, run_id: int, **stage: Any) -> None:
        self.db.run("UPDATE runs SET stage=? WHERE id=?", (dumps(stage), run_id))

    async def _run(self, question_id: int, run_id: int, parent_id: int | None) -> None:
        try:
            result, stats = await self._analyze(question_id, run_id)
            diff = None
            if parent_id:
                parent = self.db.one("SELECT result FROM runs WHERE id=?", (parent_id,))
                if parent and parent["result"]:
                    diff = diff_runs(json.loads(parent["result"]), result)
            with self.db.tx() as c:
                c.execute("UPDATE runs SET status='done', result=?, diff=?, stats=?, stage=NULL, finished_at=? WHERE id=?",
                          (dumps(result), dumps(diff) if diff else None, dumps(stats), now(), run_id))
                # Los papers que la respuesta cita entran en la biblioteca: son los que querrás
                # volver a abrir, comparar en una tabla o usar de partida en el grafo.
                for src in result["sources"]:
                    if src["findings"]:
                        c.execute("UPDATE papers SET in_library=1 WHERE id=?", (src["paper_id"],))
                c.execute("DELETE FROM wanted WHERE question_id=?", (question_id,))
                for gap in result["gaps"]:
                    c.execute("INSERT OR REPLACE INTO wanted(question_id, paper_id, impact, reason) VALUES(?,?,?,?)",
                              (question_id, gap["paper_id"], gap["impact"], gap["reasons"][0]))
        except Exception as exc:
            self._fail(question_id, run_id, exc)
            return
        if question_id in self._again:  # llegaron textos mientras corría: otra pasada con todos
            self._again.discard(question_id)
            # Se compara con el mismo punto de partida que este: «Qué ha cambiado» enseña todo
            # lo que aportaron los textos nuevos, no solo los que llegaron al final.
            self.reanalyze(question_id, parent_id=parent_id or run_id)

    def _fail(self, question_id: int, run_id: int, exc: Exception) -> None:
        self._again.discard(question_id)
        if not isinstance(exc, LLMError):
            log.exception("análisis %s falló", run_id)
        self.db.run("UPDATE runs SET status='error', error=?, finished_at=? WHERE id=?",
                    (str(exc) or type(exc).__name__, now(), run_id))

    async def _collect(self, question_id: int, run_id: int) -> None:
        """Planear y buscar, y parar a esperar los papers del usuario. Ninguna llamada por paper."""
        try:
            await self._find(question_id, run_id)
            self.db.run("UPDATE runs SET status='collecting', stage=? WHERE id=?",
                        (dumps({"stage": "collect"}), run_id))
        except Exception as exc:
            self._fail(question_id, run_id, exc)

    # ---- pasos ----

    async def _find(self, question_id: int, run_id: int) -> tuple[dict[str, Any], list[int]]:
        """1 y 2: el plan y los papers. Lo ya hecho (guardado en la pregunta) no se repite."""
        q = self.db.one("SELECT * FROM questions WHERE id=?", (question_id,))
        plan = json.loads(q["plan"]) if q["plan"] else None
        paper_ids: list[int] = json.loads(q["paper_ids"])
        if plan is None:
            plan = await self.searcher.plan(q["text"])
            self.db.run("UPDATE questions SET plan=? WHERE id=?", (dumps(plan), question_id))
        if not paper_ids:
            self._stage(run_id, stage="search")
            found, report = await self.searcher.gather(plan)
            limit = int(self.db.setting("papers_per_question"))
            ranked = [p for p in await self.searcher.rank(plan["english_question"], found, limit)
                      if p["abstract"] or p["fulltext"]]
            paper_ids = [p["id"] for p in ranked]
            self.db.run("UPDATE questions SET paper_ids=?, found=? WHERE id=?",
                        (dumps(paper_ids), dumps({"report": report, "scores": {str(p["id"]): p["score"] for p in ranked}}),
                         question_id))
            if not paper_ids:
                notes = " ".join(report["notes"])
                raise LLMError("No he encontrado papers para esta pregunta. " + notes if notes else
                               "No he encontrado papers para esta pregunta. Prueba a formularla con otros términos.")
        return plan, paper_ids

    async def _analyze(self, question_id: int, run_id: int) -> tuple[dict[str, Any], dict[str, int]]:
        stats = {"calls_new": 0, "calls_reused": 0}
        plan, paper_ids = await self._find(question_id, run_id)
        q = self.db.one("SELECT * FROM questions WHERE id=?", (question_id,))
        report = (json.loads(q["found"]) if q["found"] else {}).get("report")
        yes_no = q["mode"] == "consensus" or (q["mode"] == "auto" and bool(plan.get("yes_no")))
        lang = plan.get("language") or "es"

        # 3 · leer cada paper
        rows = papers.get_many(self.db, paper_ids)
        done = 0
        self._stage(run_id, stage="read", done=0, total=len(rows))

        async def read(paper: dict[str, Any]) -> dict[str, Any] | None:
            nonlocal done
            try:
                return await self._read_paper(paper, q["text"], plan, yes_no, lang, stats)
            finally:
                done += 1
                self._stage(run_id, stage="read", done=done, total=len(rows))

        read_results = await asyncio.gather(*(read(p) for p in rows), return_exceptions=True)
        failures = [r for r in read_results if isinstance(r, BaseException)]
        if failures and len(failures) == len(read_results):
            raise failures[0]
        # Qué papers no se pudieron leer y por qué: si alguno es tuyo, la web lo dice.
        unread = [{"paper_id": p["id"], "reason": "no_text" if isinstance(r, NoText) else "error"}
                  for p, r in zip(rows, read_results, strict=True) if isinstance(r, BaseException)]
        mine = {pid: why for pid, why in self.mine(question_id).items() if pid in paper_ids}
        sources = [r for r in read_results if isinstance(r, dict)]
        sources.sort(key=lambda s: (-s["relevance"], s["paper_id"]))
        evidence: dict[str, dict[str, Any]] = {}
        for s in sources:
            ids = []
            for item in s.pop("_findings"):
                eid = f"E{len(evidence) + 1}"
                evidence[eid] = {"id": eid, "paper_id": s["paper_id"], **item}
                ids.append(eid)
            s["findings"] = ids

        # 4 · escribir
        self._stage(run_id, stage="write")
        labels = {p["id"]: p["label"] for p in rows}
        answer, short, dropped = await self._write(q["text"], plan, lang, sources, evidence, labels, stats, set(mine))

        def assemble(sentences: list[dict[str, Any]], dropped_now: int) -> dict[str, Any]:
            result: dict[str, Any] = {
                "question": q["text"], "yes_no": yes_no, "language": lang, "plan": plan,
                "short": short, "answer": sentences, "evidence": evidence, "sources": sources,
                "consensus": consensus(sources) if yes_no else None,
                "discarded_quotes": sum(s["discarded"] for s in sources),
                "dropped_sentences": dropped_now,
                "read_errors": len(failures), "unread": unread,
                "searched": report,
            }
            result["gaps"] = gaps(result)
            result["mine"] = outcomes(result, mine, unread, paper_ids)
            return result

        # La respuesta ya se puede leer mientras se comprueba (la web la marca como «comprobando»).
        self.db.run("UPDATE runs SET result=?, stage=? WHERE id=?",
                    (dumps(assemble(answer, dropped)), dumps({"stage": "check"}), run_id))
        # 5 · comprobar que las citas sostienen cada frase
        answer, dropped = await self._check(lang, answer, evidence, labels, stats, dropped)
        return assemble(answer, dropped), stats

    async def _read_paper(self, paper: dict[str, Any], question: str, plan: dict[str, Any], yes_no: bool,
                          lang: str, stats: dict[str, int]) -> dict[str, Any]:
        # La pregunta, una consulta de palabras clave y una que tira de las tablas de resultados.
        queries = [plan["english_question"], plan["queries"][-1] if len(plan["queries"]) > 1 else plan["queries"][0],
                   plan["english_question"] + " results comparison baselines success rate"]
        passages = await asyncio.to_thread(build_passages, self.db, self.embedder, paper, queries)
        if not passages:
            raise NoText("sin texto")
        full = paper["fulltext"]
        prompt = (
            f"QUESTION: {plan['english_question']}\n"
            f"(Original wording: {question})\n"
            f"QUESTION TYPE: {'yes/no' if yes_no else 'open'}\n\n"
            f"PAPER: {paper['title']} — {paper['label']}" + (f", {paper['venue']}" if paper["venue"] else "") + "\n"
            "SOURCE: " + (f"abstract + {len(passages) - 1} passages of the full text ({paper['pdf_pages']} pages)"
                           if full else "abstract only") + "\n\n"
            f"PASSAGES:\n{format_passages(passages)}")
        system = prompts.EVIDENCE_SYSTEM.replace("{lang}", prompts.lang_name(lang))
        reply = await self.claude.call("read", system, prompt, prompts.EVIDENCE_SCHEMA)
        stats["calls_reused" if reply.cached else "calls_new"] += 1
        data = reply.data
        findings, discarded = [], 0
        for f in data.get("findings") or []:
            where = check_quote(self.db, paper, passages, f.get("quote", ""), f.get("passage", ""))
            if where is None or not (f.get("claim") or "").strip():
                discarded += 1
                continue
            findings.append({"claim": f["claim"].strip(), "quote": where.pop("text"), **where})
        stance = data.get("stance") or "not_addressed"
        if not yes_no:
            stance = "not_addressed"
        stance_evidence = None
        if stance != "not_addressed":
            where = check_quote(self.db, paper, passages, data.get("stance_quote", ""), data.get("stance_passage", ""))
            if where:
                stance_evidence = {"quote": where.pop("text"), **where}
            else:
                discarded += 1
        study = data.get("study") or {}
        setup = check_quote(self.db, paper, passages, study.get("setup_quote", ""), "") if study.get("setup_quote") else None
        source = "fulltext" if full else "abstract"
        missing = data.get("missing") or {}
        return {
            "paper_id": paper["id"], "relevance": int(data.get("relevance") or 0), "source": source,
            "text_hash": self.db.val("SELECT text_hash FROM papers WHERE id=?", (paper["id"],)),
            "stance": stance, "stance_evidence": stance_evidence,
            "quality": quality(paper, study, source),
            "setup": {"quote": setup.pop("text"), **setup} if setup else None,
            "missing": {"importance": 0 if full else int(missing.get("importance") or 0),
                        "what": "" if full else (missing.get("what") or "").strip()},
            "discarded": discarded, "reused": reply.cached, "_findings": findings,
            # En una línea, de qué trata frente a la pregunta: explica un paper que no aporta nada.
            "note": (data.get("note") or "").strip(),
        }

    async def _write(self, question: str, plan: dict[str, Any], lang: str, sources: list[dict[str, Any]],
                     evidence: dict[str, dict], labels: dict[int, str],
                     stats: dict[str, int], mine: set[int] | None = None) -> tuple[list[dict[str, Any]], str, int]:
        mine = mine or set()
        usable = writer_evidence(sources, evidence, mine)
        if not usable:
            text = ("No he encontrado en estos papers ninguna frase literal que responda a la pregunta."
                    if lang == "es" else "None of these papers contains a literal statement that answers the question.")
            return [{"text": text, "evidence": [], "support": "none"}], "Sin evidencia" if lang == "es" else "No evidence", 0
        by_paper = {s["paper_id"]: s for s in sources}
        lines = []
        for e in usable:
            s = by_paper[e["paper_id"]]
            kind = "full text" if e["source"] == "fulltext" else "abstract only"
            theirs = " · student's paper" if e["paper_id"] in mine else ""
            lines.append(f"[{e['id']}] ({labels.get(e['paper_id'], '?')} · {kind} · "
                         f"{s['quality']['type'].replace('_', ' ')}{theirs})\n  claim: {e['claim']}\n  quote: \"{e['quote']}\"")
        prompt = (f"QUESTION: {question}\n(In English: {plan['english_question']})\n\n"
                  f"EVIDENCE:\n" + "\n".join(lines))
        system = prompts.ANSWER_SYSTEM.replace("{lang}", prompts.lang_name(lang))
        reply = await self.claude.call("write", system, prompt, prompts.ANSWER_SCHEMA, tier="smart")
        stats["calls_reused" if reply.cached else "calls_new"] += 1
        valid = {e["id"] for e in usable}
        sentences = []
        for s in reply.data.get("sentences") or []:
            ids = [i.strip().strip("[]") for i in s.get("evidence") or []]
            ids = list(dict.fromkeys(i for i in ids if i in valid))
            if ids and (s.get("text") or "").strip():
                sentences.append({"text": s["text"].strip(), "evidence": ids})
        dropped = len(reply.data.get("sentences") or []) - len(sentences)
        if not sentences:
            raise LLMError("La respuesta no traía ninguna frase con evidencia. Vuelve a intentarlo.")
        for s in sentences:
            s["support"] = "checking"
        return sentences, (reply.data.get("short") or "").strip(), dropped

    async def _check(self, lang: str, sentences: list[dict[str, Any]], evidence: dict[str, dict],
                     labels: dict[int, str], stats: dict[str, int], dropped: int) -> tuple[list[dict[str, Any]], int]:
        """¿Las citas dicen de verdad lo que dice cada frase? Lo que no, fuera."""
        if not any(s["evidence"] for s in sentences):
            return sentences, dropped
        blocks = []
        for n, s in enumerate(sentences, start=1):
            quotes = "\n".join(
                f'   - ({labels.get(evidence[i]["paper_id"], "?")} · '
                f'{"full text" if evidence[i]["source"] == "fulltext" else "abstract only"}) "{evidence[i]["quote"]}"'
                for i in s["evidence"])
            blocks.append(f"{n}. SENTENCE: {s['text']}\n   QUOTES:\n{quotes}")
        system = prompts.SUPPORT_SYSTEM.replace("{lang}", prompts.lang_name(lang))
        try:
            check = await self.claude.call("check", system, "\n\n".join(blocks), prompts.SUPPORT_SCHEMA, effort="medium")
            stats["calls_reused" if check.cached else "calls_new"] += 1
            verdicts = {int(v.get("n", 0)): v for v in check.data.get("verdicts") or []}
        except LLMError as exc:  # sin comprobación la respuesta se entrega, marcada como no comprobada
            log.warning("comprobación de apoyo falló: %s", exc)
            verdicts = {}
        kept = []
        for n, s in enumerate(sentences, start=1):
            v = verdicts.get(n)
            if v and v.get("verdict") == "unsupported":
                dropped += 1
                continue
            s = {**s, "support": v["verdict"] if v else "unchecked"}
            if v and v.get("verdict") == "partial" and v.get("reason"):
                s["support_note"] = v["reason"]
            kept.append(s)
        if not kept:
            raise LLMError("Ninguna frase de la respuesta quedaba sostenida por sus citas. Vuelve a intentarlo "
                           "o añade textos completos.")
        return kept, dropped
