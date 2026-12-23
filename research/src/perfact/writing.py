"""Apoyo a la escritura: la tesis y las afirmaciones de un texto, con evidencia a favor y en contra.

Lo usa el editor (pestaña Fuentes) con «Buscar fuentes». El recorrido, pensado para gastar poco:

  1. extract  una llamada: la tesis, las afirmaciones que piden fuente (cada una atada a su
              frase del texto) y los temas en que se agrupan, con sus consultas de búsqueda
  2. search   por tema, no por frase: OpenAlex + arXiv + Crossref + biblioteca, ordenado con embeddings;
              de los elegidos se descarga el PDF abierto (arXiv, repositorios) para leerlos enteros
  3. read     una llamada por paper y tema, con todas las afirmaciones del tema a la vez:
              cita literal, postura (apoya / contradice / matiza) → la cita se busca en el texto
              del paper (`check_quote`); la que no está, se descarta
  4. check    una llamada para todo: ¿la cita dice de verdad eso de la afirmación?
  5. data     las afirmaciones con una cifra oficial se contrastan con series de DBnomics
              (Eurostat, INE, OCDE, Banco Mundial…): Claude elige serie y dato, el código lo comprueba
  6. en código: estado de cada afirmación y la cita que se propone (autor-año y referencia)

Caché por afirmación: lo encontrado para una frase se guarda por su texto. Si editas el
texto y vuelves a analizar, solo se buscan y leen las frases nuevas o cambiadas (y la
llamada de extraer, que mira el texto entero).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import unicodedata
from datetime import date
from typing import Any

from . import papers
from .analysis import build_passages, check_quote, format_passages
from .data import DBnomics, format_candidates, period_end, verify
from .db import DB, dumps, now
from .embed import Embedder
from .llm import Claude, LLMError
from .names import initials, surname
from .prompts import _S, _obj, lang_name
from .search import Searcher
from .sources import SourceError

log = logging.getLogger(__name__)

# Sube este número si cambia cómo se busca o se lee: invalida la caché por afirmación.
WRITING_VERSION = 7
MAX_TEXT = 40_000
MAX_GROUPS = 4
MAX_QUOTES = 12  # citas que se enseñan por afirmación
CHECK_BATCH = 20  # citas por llamada de comprobación: todas en una tardaba casi un minuto
STANCES = ("supports", "contradicts", "nuances")

SCHEMA = """
CREATE TABLE IF NOT EXISTS writing_runs (
    id INTEGER PRIMARY KEY,
    text_hash TEXT NOT NULL,
    status TEXT NOT NULL,                        -- running | done | error
    stage TEXT, error TEXT,
    result TEXT, stats TEXT,
    created_at REAL NOT NULL, finished_at REAL
);
CREATE INDEX IF NOT EXISTS writing_runs_hash ON writing_runs(text_hash, id);
-- Lo encontrado para una afirmación, por el texto de su frase: reanalizar no lo vuelve a pagar.
CREATE TABLE IF NOT EXISTS writing_claims (
    key TEXT PRIMARY KEY, data TEXT NOT NULL, created_at REAL NOT NULL
);
"""

# --- prompts -----------------------------------------------------------------------------------

EXTRACT_SYSTEM = """You help a student back up an essay or paper they are writing with scientific literature.
You get the text split into numbered sentences [S1], [S2]... and, optionally, the thesis the
author says the text defends.

Return:
- language: ISO code of the text's main language ("es", "en", ...).
- thesis: the central claim the whole text argues for, in the text's language, one sentence.
  If the author gave one, keep it as written. thesis_sentence: number of the sentence that states
  it, or 0 if it is only implicit. thesis_english: the thesis in precise technical English.
- claims: the sentences that state something a careful reader would ask a source for: empirical
  results, facts, numbers, causal or comparative statements about the world or the literature.
  SKIP opinions, value judgments, rhetorical questions, transitions, definitions, descriptions of
  the text itself and statements about the author's own plans. At most {max_claims}, the ones the
  thesis depends on most first. Each claim has:
  - sentence: the sentence number. One claim per sentence.
  - english: the statement as a self-contained sentence in precise technical English (resolve
    pronouns and abbreviations from context, keep every number and condition, add nothing).
  - group: the id of the topic group it belongs to.
  - specific: the concrete figure, estimate or attributed finding that a source must contain for the
    statement to be backed, copied from the text in its own language ("entre 100.000 y 170.000
    empleos, según el Banco de España"); "" if the statement is only general.
  - about_now: true if it describes the present ("today", "currently", "is still", or a present
    tense about a current state of the world), false if it is about a past period or timeless.
  - data_query: if the claim states a figure that an official statistics office publishes
    (unemployment, GDP, inflation, wages, prices, population, emissions, energy, health or
    education statistics...), 2-5 English keywords naming the indicator for a search over
    Eurostat, OECD, IMF, World Bank and national offices, e.g. "youth unemployment rate".
    Otherwise "".
  - data_place: the country or region the figure is about, as an English name ("Spain",
    "European Union"), or "" if none or if data_query is "".
  - data_datasets: up to 3 DBnomics dataset ids ("provider/dataset", e.g. "Eurostat/une_rt_a",
    "Eurostat/prc_hicp_aind", "WB/WDI", "IMF/WEO:latest", "OECD/...") that most likely hold that
    figure, best first; [] if data_query is "" or you are unsure. For Spanish figures you may also
    give a table of Spain's INE as "INE/<table number>" (e.g. "INE/65334" for EPA unemployment
    rates by age, "INE/50902" for the CPI), only if you know the number.
  - data_rank: "highest" or "lowest" if the claim says the place has the highest or lowest value
    of that figure among EU countries ("the highest youth unemployment in the EU"); otherwise "".
- groups: 1 to {max_groups} topic groups; claims that a single literature search would cover share
  a group. Each has id (1, 2, ...), english_question (one research question that covers its
  claims) and queries: 2 or 3 short keyword queries in English (3-7 words, no boolean operators,
  no quotes) for a scholarly search engine, different from each other.
- thesis_group: the group whose literature also bears on the thesis (it may be a group with no
  claims, created only for the thesis)."""

EXTRACT_SCHEMA = _obj({
    "language": _S, "thesis": _S, "thesis_sentence": {"type": "integer"}, "thesis_english": _S,
    "claims": {"type": "array", "items": _obj({"sentence": {"type": "integer"}, "english": _S,
                                               "group": {"type": "integer"}, "specific": _S,
                                               "about_now": {"type": "boolean"}, "data_query": _S,
                                               "data_place": _S, "data_datasets": {"type": "array", "items": _S},
                                               "data_rank": {"type": "string", "enum": ["highest", "lowest", ""]}})},
    "groups": {"type": "array", "minItems": 1, "maxItems": MAX_GROUPS, "items": _obj({
        "id": {"type": "integer"}, "english_question": _S,
        "queries": {"type": "array", "items": _S, "minItems": 1, "maxItems": 3}})},
    "thesis_group": {"type": "integer"},
})

READ_SYSTEM = """You check ONE scientific paper against statements a student wrote. You see numbered
passages [P1], [P2]... from the paper (the abstract, or the abstract plus the most relevant
passages of the full text) and numbered statements [C1], [C2]...

For each statement the passages bear on, return items (0 to 2 per statement, at most 6 in total):
- claim: the statement id, e.g. "C2".
- stance: "supports" (the paper reports the same thing), "contradicts" (it reports the opposite or a
  result incompatible with it) or "nuances" (it agrees only under some conditions, or limits,
  qualifies or complicates the statement).
- quote: the sentence(s) that show it, COPIED CHARACTER BY CHARACTER from one passage, in the
  passage's own language: one contiguous stretch of 8 to 60 words. No paraphrase, no fixing
  typos, no merging distant sentences. A program checks the quote against the paper and discards
  the item if it is not literal.
- passage: the id of the passage it was copied from, e.g. "P3".
- note: one short sentence in {lang} saying what the quote shows about the statement.
Use only the passages, never outside knowledge. A paper that merely mentions the topic is not
evidence: return nothing for that statement. Today is {today}: a statement about the present
("today", "currently", "still") cannot be contradicted by figures from years ago; then use
"nuances" and say in the note which year the paper's data is from. relevance: 0-10, how directly
the paper studies what the statements are about."""

READ_SCHEMA = _obj({
    "relevance": {"type": "integer", "minimum": 0, "maximum": 10},
    "items": {"type": "array", "maxItems": 6, "items": _obj({
        "claim": _S, "stance": {"type": "string", "enum": list(STANCES)}, "quote": _S, "passage": _S, "note": _S})},
})

CHECK_SYSTEM = """You are a strict fact-checker. Each numbered item has a STATEMENT a student wrote, a
literal QUOTE from a scientific paper and the STANCE someone proposed (supports, contradicts or
nuances). Judge ONLY from the quote:
- "supports": the quote states what the statement says (direction, and numbers or conditions if
  the statement has them).
- "contradicts": the quote states something incompatible with the statement.
- "nuances": the quote agrees only in part, under narrower conditions, or adds a limitation.
- "unrelated": the quote does not bear on the statement.
Today is {today}. If the statement is about the present and the quote's data is from years
before the YEAR given, it cannot contradict it: "nuances" at most.
Some items also have a SPECIFIC: the figure, estimate or attributed finding the statement hinges on.
Set specific to true only if the quote itself reports that figure or finding (even with another
value); a quote on the same topic that never gives it is false. Without a SPECIFIC, return false.
Return one verdict per item, in order."""

DATA_SYSTEM = """You check statements a student wrote against official statistics. Today is {today}.
You get numbered STATEMENTS and, for each, candidate SERIES from statistics offices: id in
brackets, provider, dataset, series name and its latest observations (period: value).

For each statement, pick at most 2 series that measure exactly what it says (same indicator,
place, unit, age group, frequency). For each pick return:
- claim: the statement id, e.g. "C1".
- series: the series id exactly as written between brackets.
  Prefer the series with the most recent data when several measure the same thing.
- period and value: ONE observation COPIED EXACTLY from that series (the most recent one,
  unless the statement names a period). A program checks it and drops it if it is not there.
- stance: "supports" (the figure matches the statement), "contradicts" (it does not) or
  "nuances" (close, or only part of the figure the statement gives can be checked with it).
  Judge only the figure of this one place: rankings or comparisons with other countries ("the
  highest in the EU") are checked by a program apart, so ignore them here and do not mention them.
- specific: true if this series measures the very figure the statement gives (same indicator and
  place), whether or not the value matches; false if it is only related to it.
- note: one short sentence in {lang} with the figure, its period and what it shows.
If no candidate measures the statement, return nothing for it. Never use outside knowledge."""

DATA_SCHEMA = _obj({
    "items": {"type": "array", "maxItems": 16, "items": _obj({
        "claim": _S, "series": _S, "period": _S, "value": {"type": "number"},
        "stance": {"type": "string", "enum": list(STANCES)}, "specific": {"type": "boolean"}, "note": _S})},
})

CHECK_SCHEMA = _obj({
    "verdicts": {"type": "array", "items": _obj({
        "n": {"type": "integer"},
        "verdict": {"type": "string", "enum": [*STANCES, "unrelated"]}, "specific": {"type": "boolean"}})},
})


# --- frases --------------------------------------------------------------------------------

_ABBR = re.compile(r"(?:\b(?:et al|e\.g|i\.e|cf|vs|fig|figs|eq|eqs|ref|sec|vol|pp|approx|etc|dr|sr|sra|"
                   r"p\. ej|aprox|pág|núm|cap)|\b[A-Z])\.$", re.I)
_END = re.compile(r"[.!?…]+[\"'»”’)\]]*(?=\s+)")


def split_sentences(text: str) -> list[dict[str, Any]]:
    """Frases con su posición [start, end) en el texto (sin espacios a los lados).

    Corta en punto, cierre de interrogación o exclamación seguido de espacio, y en cada salto
    de línea; no en abreviaturas («et al.», «e.g.», «Fig.») ni en decimales.
    """
    out: list[dict[str, Any]] = []
    for para in re.finditer(r"[^\n]+", text):
        base, chunk = para.start(), para.group()
        start = 0
        for m in _END.finditer(chunk):
            end = m.end()
            if _ABBR.search(chunk[start:m.start() + 1]):
                continue
            nxt = chunk[end:].lstrip()
            if nxt and not (nxt[0].isupper() or nxt[0] in "¿¡\"'«“(0123456789"):
                continue
            _push(out, chunk, base, start, end)
            start = end
        _push(out, chunk, base, start, len(chunk))
    return out


def _push(out: list[dict[str, Any]], chunk: str, base: int, start: int, end: int) -> None:
    piece = chunk[start:end]
    lead = len(piece) - len(piece.lstrip())
    piece = piece.strip()
    if len(piece) >= 2:
        out.append({"start": base + start + lead, "end": base + start + lead + len(piece), "text": piece})


def normalize(text: str) -> str:
    return " ".join(text.split()).strip().lower()


# --- citas ---------------------------------------------------------------------------------


def intext_author(authors: list[str], lang: str, title: str = "") -> str:
    """Autor de una cita entre paréntesis (APA 7): «Chi et al.», «Florence y Lynch».

    Sin autores, APA pone el principio del título entre comillas («“Transforming Our World”»), no «Anónimo».
    """
    if not authors:
        words = re.sub(r"[.;,]+$", "", " ".join(title.split(":")[0].split()[:4]))
        return f"“{words}”" if words else ("Anónimo" if lang == "es" else "Anonymous")
    if len(authors) == 1:
        return surname(authors[0])
    if len(authors) == 2:
        return f"{surname(authors[0])} {'y' if lang == 'es' else '&'} {surname(authors[1])}"
    return f"{surname(authors[0])} et al."


def intext(items: list[dict[str, Any]], lang: str) -> str:
    """«(Chi et al., 2023; Florence y Lynch, 2022)»."""
    nodate = "s. f." if lang == "es" else "n.d."
    parts = [f"{intext_author(p.get('authors') or [], lang, p.get('title') or '')}, {p.get('year') or nodate}"
             for p in items]
    return "(" + "; ".join(parts) + ")"


def apa(p: dict[str, Any], lang: str = "es") -> str:
    """Referencia en formato APA 7 (lo que hay en la ficha; sin páginas ni volumen)."""
    names = [f"{surname(a)}, {initials(a)}".rstrip(", ") for a in p.get("authors") or []]
    if len(names) > 20:
        names = names[:19] + ["…", names[-1]]
    if not names:
        who = ""
    elif len(names) == 1:
        who = names[0]
    else:
        who = ", ".join(names[:-1]) + ", & " + names[-1]
    year = p.get("year") or ("s. f." if lang == "es" else "n.d.")
    title = (p.get("title") or "").rstrip(".")
    if title.isupper():  # APA: como una frase. Con el título en mayúsculas no hay nombres propios que perder
        title = title.capitalize()
    out = f"{who} ({year}). {title}." if who else f"{title}. ({year})."
    if p.get("venue"):
        out += f" {p['venue']}."
    if p.get("doi"):
        out += f" https://doi.org/{p['doi']}"
    elif p.get("url"):
        out += f" {p['url']}"
    return out.strip()


# --- el recorrido -----------------------------------------------------------------------------


class Writing:
    def __init__(self, db: DB, embedder: Embedder, claude: Claude, searcher: Searcher,
                 library: Any = None, data: DBnomics | None = None):
        self.db, self.embedder, self.claude, self.searcher = db, embedder, claude, searcher
        self.library, self.data = library, data  # sin ellos (tests): solo abstracts y sin datos oficiales
        self._tasks: set[asyncio.Task] = set()
        # Tablas propias, creadas aquí y no en las migraciones de db.py: este módulo se puede
        # quitar sin tocar el esquema del resto.
        with self.db._write:
            self.db.conn.executescript(SCHEMA)

    # ---- arrancar ----

    def analyze(self, text: str, thesis: str | None = None) -> dict[str, Any]:
        text = text.replace("\r\n", "\n")
        if len(text.strip()) < 40:
            raise ValueError("Escribe al menos un par de frases para buscarles fuentes.")
        if len(text) > MAX_TEXT:
            raise ValueError(f"El texto pasa de {MAX_TEXT:,} caracteres: analiza una parte.".replace(",", "."))
        thesis = " ".join((thesis or "").split()) or None
        key = self._run_key(text, thesis)
        row = self.db.one("SELECT id, status FROM writing_runs WHERE text_hash=? AND status IN ('running','done') "
                          "ORDER BY id DESC LIMIT 1", (key,))
        if row:  # el mismo texto ya está analizado (o en marcha): no se paga otra vez
            return {"run_id": row["id"], "reused": True}
        rid = self.db.run("INSERT INTO writing_runs(text_hash, status, stage, created_at) VALUES(?, 'running', ?, ?)",
                          (key, dumps({"stage": "extract"}), now())).lastrowid
        task = asyncio.get_running_loop().create_task(self._run(rid, text, thesis))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return {"run_id": rid, "reused": False}

    def get(self, run_id: int) -> dict[str, Any]:
        row = self.db.one("SELECT * FROM writing_runs WHERE id=?", (run_id,))
        if not row:
            raise KeyError(run_id)
        result = json.loads(row["result"]) if row["result"] else None
        return {"id": row["id"], "status": row["status"], "stage": json.loads(row["stage"]) if row["stage"] else None,
                "error": row["error"], "result": result,
                "stats": json.loads(row["stats"]) if row["stats"] else None,
                "created_at": row["created_at"], "finished_at": row["finished_at"]}

    def recover(self) -> None:
        self.db.run("UPDATE writing_runs SET status='error', error='Se interrumpió al cerrar PERFACT. Vuelve a lanzarlo.', "
                    "finished_at=? WHERE status='running'", (now(),))

    def _run_key(self, text: str, thesis: str | None) -> str:
        return hashlib.sha256(dumps([WRITING_VERSION, text, thesis, self._limits(), MAX_QUOTES]).encode()).hexdigest()

    def _limits(self) -> list[int]:
        return [int(self.db.setting("writing_max_claims")), int(self.db.setting("writing_papers_per_topic"))]

    def _stage(self, run_id: int, **stage: Any) -> None:
        self.db.run("UPDATE writing_runs SET stage=? WHERE id=?", (dumps(stage), run_id))

    async def _run(self, run_id: int, text: str, thesis: str | None) -> None:
        started = now()
        try:
            result, stats = await self._analyze(run_id, text, thesis)
            stats["seconds"] = round(now() - started, 1)
            self.db.run("UPDATE writing_runs SET status='done', result=?, stats=?, stage=NULL, finished_at=? WHERE id=?",
                        (dumps(result), dumps(stats), now(), run_id))
        except Exception as exc:
            if not isinstance(exc, LLMError):
                log.exception("análisis de texto %s falló", run_id)
            self.db.run("UPDATE writing_runs SET status='error', error=?, stage=NULL, finished_at=? WHERE id=?",
                        (str(exc) or type(exc).__name__, now(), run_id))

    async def _analyze(self, run_id: int, text: str, thesis: str | None) -> tuple[dict[str, Any], dict[str, Any]]:
        stats: dict[str, Any] = {"calls_new": 0, "calls_reused": 0, "claims_reused": 0, "claims_searched": 0,
                                 "papers_read": 0, "quotes_discarded": 0}
        max_claims, per_topic = self._limits()
        sentences = split_sentences(text)
        if not sentences:
            raise ValueError("No encuentro frases en el texto.")

        # 1 · tesis, afirmaciones y temas
        numbered = "\n".join(f"[S{i}] {s['text']}" for i, s in enumerate(sentences, start=1))
        prompt = (f"AUTHOR'S THESIS: {thesis}\n\n" if thesis else "") + f"TEXT:\n{numbered}"
        system = EXTRACT_SYSTEM.replace("{max_claims}", str(max_claims)).replace("{max_groups}", str(MAX_GROUPS))
        reply = await self.claude.call("writing_extract", system, prompt, EXTRACT_SCHEMA, tier="smart", effort="low")
        stats["calls_reused" if reply.cached else "calls_new"] += 1
        data = reply.data
        lang = (data.get("language") or "es")[:2].lower()
        groups = {int(g["id"]): {"english_question": g["english_question"].strip(),
                                 "queries": [q.strip() for q in g.get("queries") or [] if q.strip()][:3]
                                 or [g["english_question"].strip()]}
                  for g in data.get("groups") or [] if (g.get("english_question") or "").strip()}
        if not groups:
            raise LLMError("No he sabido de qué temas buscar fuentes. Vuelve a intentarlo.")
        first_group = next(iter(groups))

        claims: list[dict[str, Any]] = []
        # La frase de la tesis va aparte (con su propia evidencia): no se repite como afirmación.
        tn = int(data.get("thesis_sentence") or 0)
        seen: set[int] = {tn} if not thesis and tn else set()
        for c in data.get("claims") or []:
            n = int(c.get("sentence") or 0)
            if not 1 <= n <= len(sentences) or n in seen or not (c.get("english") or "").strip():
                continue
            seen.add(n)
            s = sentences[n - 1]
            claims.append({"id": f"C{len(claims) + 1}", "kind": "claim", "sentence": n, "start": s["start"],
                           "end": s["end"], "text": s["text"], "english": c["english"].strip(),
                           "group": int(c.get("group") or 0) if int(c.get("group") or 0) in groups else first_group,
                           "specific": (c.get("specific") or "").strip(), "about_now": bool(c.get("about_now")),
                           "data_query": (c.get("data_query") or "").strip(),
                           "data_place": (c.get("data_place") or "").strip() if (c.get("data_query") or "").strip() else "",
                           "data_datasets": [str(d) for d in c.get("data_datasets") or []][:3],
                           "data_rank": c.get("data_rank") if c.get("data_rank") in ("highest", "lowest") else ""})
            if len(claims) >= max_claims:
                break
        thesis_text = thesis or (data.get("thesis") or "").strip()
        anchor = sentences[tn - 1] if not thesis and 1 <= tn <= len(sentences) else None
        if thesis:  # la que escribió el autor: se busca en el texto por si es literal
            at = text.find(thesis)
            anchor = {"start": at, "end": at + len(thesis)} if at >= 0 else None
        tgroup = int(data.get("thesis_group") or 0)
        thesis_claim = {"id": "T", "kind": "thesis", "sentence": tn if anchor and not thesis else 0,
                        "start": anchor["start"] if anchor else None, "end": anchor["end"] if anchor else None,
                        "text": thesis_text, "english": (data.get("thesis_english") or thesis_text).strip(),
                        "group": tgroup if tgroup in groups else first_group,
                        "specific": "", "about_now": False,
                        "data_query": "", "data_place": "", "data_datasets": [], "data_rank": ""} if thesis_text else None
        everything = ([thesis_claim] if thesis_claim else []) + claims

        # 2-3 · buscar y leer, solo lo que no está en caché
        cached: dict[str, dict[str, Any]] = {}  # id → {"papers": [...], "data": [...]}
        for c in everything:
            row = self.db.one("SELECT data FROM writing_claims WHERE key=?", (self._claim_key(c, per_topic),))
            if row:
                cached[c["id"]] = json.loads(row["data"])
        pending = [c for c in everything if c["id"] not in cached]
        stats["claims_reused"] = len(everything) - len(pending)
        stats["claims_searched"] = len(pending)
        found: dict[str, list[dict[str, Any]]] = {c["id"]: [] for c in pending}
        official: dict[str, list[dict[str, Any]]] = {c["id"]: [] for c in pending}
        if pending:
            self._stage(run_id, stage="search", done=0, total=len({c["group"] for c in pending}))
            by_group: dict[int, list[dict[str, Any]]] = {}
            for c in pending:
                by_group.setdefault(c["group"], []).append(c)
            ranked = await asyncio.gather(*(self._papers_for(groups[g], per_topic) for g in by_group))
            ranked = await self._open_fulltexts(run_id, ranked)
            jobs = [(g, p) for g, plist in zip(by_group, ranked, strict=True) for p in plist]
            done = 0
            self._stage(run_id, stage="read", done=0, total=len(jobs))

            async def read(group: int, paper: dict[str, Any]) -> list[dict[str, Any]]:
                nonlocal done
                try:
                    return await self._read(paper, groups[group], by_group[group], lang, stats)
                finally:
                    done += 1
                    self._stage(run_id, stage="read", done=done, total=len(jobs))

            data_job = asyncio.ensure_future(self._official([c for c in pending if c["data_query"]], lang, stats))
            results = await asyncio.gather(*(read(g, p) for g, p in jobs), return_exceptions=True)
            failures = [r for r in results if isinstance(r, BaseException)]
            if jobs and len(failures) == len(jobs):
                raise failures[0]
            stats["read_errors"] = len(failures)
            items = [i for r in results if isinstance(r, list) for i in r]

            # 4 · ¿la cita dice eso?
            self._stage(run_id, stage="check")
            items = await self._check(items, {c["id"]: c for c in pending}, stats)
            for item in items:
                found[item.pop("claim_id")].append(item)
            data_items, data_failed = await data_job
            for item in data_items:
                official[item.pop("claim_id")].append(item)
            for c in pending:
                ev = _best(found[c["id"]])
                found[c["id"]] = ev
                # Si alguna lectura falló, no se guarda: la próxima vez se vuelve a intentar.
                if not failures and not data_failed:
                    self.db.run("INSERT OR REPLACE INTO writing_claims(key, data, created_at) VALUES(?,?,?)",
                                (self._claim_key(c, per_topic), dumps({"papers": ev, "data": official[c["id"]]}),
                                 now()))

        # 5 · estado y cita propuesta
        out_claims = []
        paper_ids: set[int] = set()
        for c in everything:
            hit = cached.get(c["id"])
            evidence = hit["papers"] if hit else found[c["id"]]
            figures = hit["data"] if hit else official[c["id"]]
            paper_ids |= {e["paper_id"] for e in evidence}
            out_claims.append({**{k: v for k, v in c.items() if k not in ("group", "data_query", "data_place", "data_datasets", "data_rank")},
                               "evidence": evidence, "data": figures, "reused": c["id"] in cached})
        pmap = {p["id"]: p for p in papers.get_many(self.db, sorted(paper_ids))}
        for c in out_claims:
            c["evidence"] = [e for e in c["evidence"] if e["paper_id"] in pmap]
            for d in c["data"]:
                d["intext"], d["reference"] = f"({d['provider']}, {d['period'][:4]})", data_reference(d, lang)
                d["bibtex"], d["ieee"] = data_bibtex(d, lang), data_ieee(d, lang)
            if c["about_now"]:
                mark_outdated(c["data"])
            c["status"] = status(c["evidence"], c["data"])
            c["missing"] = missing(c)
            if c["missing"]:  # se apoya el resto de la frase, no la cifra o el hallazgo que da
                c["status"] = {"supported": "nuanced", "nuanced": "none"}.get(c["status"], c["status"])
            c["citation"] = propose(c["evidence"], pmap, lang, c["data"])
        thesis_out = out_claims[0] if thesis_claim else None
        result = {
            "language": lang, "thesis": thesis_out, "claims": sorted(out_claims[1:] if thesis_claim else out_claims, key=lambda c: c["start"]),
            "sentences": len(sentences),
            "papers": {str(pid): paper_card(p, lang) for pid, p in pmap.items()},
        }
        return result, stats

    def _claim_key(self, c: dict[str, Any], per_topic: int) -> str:
        return hashlib.sha256(dumps([WRITING_VERSION, c["kind"], normalize(c["text"]), per_topic, MAX_QUOTES]).encode()).hexdigest()

    async def _papers_for(self, group: dict[str, Any], limit: int) -> list[dict[str, Any]]:
        plan = {"english_question": group["english_question"], "queries": group["queries"]}
        found, _ = await self.searcher.gather(plan, per_source=15)
        ranked = await self.searcher.rank(group["english_question"], found, limit * 2)
        return [p for p in ranked if p["abstract"] or p["fulltext"]][:limit]

    async def _open_fulltexts(self, run_id: int, ranked: list[list[dict[str, Any]]]) -> list[list[dict[str, Any]]]:
        """Descarga el PDF abierto de los papers elegidos que solo tienen abstract, para leerlos enteros.

        Con DOI basta: si no se conoce ningún PDF, `fetch_papers` pregunta por él a otras fuentes en abierto."""
        if self.library is None:
            return ranked
        todo = {p["id"]: p for plist in ranked for p in plist
                if not p["fulltext"] and (p.get("arxiv_id") or p.get("oa_pdf_url") or p.get("doi"))}
        if not todo:
            return ranked
        done = 0
        self._stage(run_id, stage="fulltext", done=0, total=len(todo))

        async def one(pid: int) -> None:
            nonlocal done
            try:
                await asyncio.wait_for(self.library.fetch_open_access(pid), 90)
            except Exception as exc:  # sin PDF se lee el abstract, como antes
                log.info("PDF abierto de %s: %s", pid, exc)
            finally:
                done += 1
                self._stage(run_id, stage="fulltext", done=done, total=len(todo))

        await asyncio.gather(*(one(pid) for pid in todo))
        fresh = {p["id"]: p for p in papers.get_many(self.db, list(todo))}
        return [[fresh.get(p["id"], p) for p in plist] for plist in ranked]

    async def _official(self, claims: list[dict[str, Any]], lang: str,
                        stats: dict[str, Any]) -> tuple[list[dict[str, Any]], bool]:
        """Datos oficiales de las afirmaciones con cifra. Devuelve los datos comprobados y si algo falló."""
        if self.data is None or not claims:
            return [], False
        found = await asyncio.gather(*(self.data.candidates(c["data_query"], c["data_place"], c["data_datasets"]) for c in claims),
                                     return_exceptions=True)
        failed = any(isinstance(f, BaseException) for f in found)
        for f in found:
            if isinstance(f, BaseException) and not isinstance(f, SourceError | json.JSONDecodeError):
                log.warning("datos oficiales: %r", f)
        local = {f"C{i}": (c, f) for i, (c, f) in enumerate(zip(claims, found, strict=True), start=1)
                 if isinstance(f, list) and f}
        if not local:
            return [], failed
        prompt = "\n\n".join(f"[{k}] STATEMENT: {c['english']}\nSERIES:\n{format_candidates(f)}"
                              for k, (c, f) in local.items())
        system = DATA_SYSTEM.replace("{today}", date.today().isoformat()).replace("{lang}", lang_name(lang))
        try:
            reply = await self.claude.call("writing_data", system, prompt, DATA_SCHEMA, tier="smart", effort="low")
        except LLMError as exc:
            log.warning("datos oficiales: %s", exc)
            return [], True
        stats["calls_reused" if reply.cached else "calls_new"] += 1
        out = []
        for item in reply.data.get("items") or []:
            pair = local.get((item.get("claim") or "").strip().strip("[]"))
            if pair is None or item.get("stance") not in STANCES:
                continue
            figure = verify(item, {s["id"]: s for s in pair[1]})
            if figure is None:
                stats["data_discarded"] = stats.get("data_discarded", 0) + 1
                continue
            out.append({"claim_id": pair[0]["id"], **figure, "stance": item["stance"],
                        "specific": item.get("specific"), "note": (item.get("note") or "").strip(), "checked": True})
        # «El más alto de la UE»: el ranking de los 27 con la primera serie de Eurostat comprobada de la frase
        # (no la primera a secas: con el INE delante, en la prueba real, no salía el ranking).
        firsts = {}
        for figure in out:
            if figure["series"].startswith("Eurostat/"):
                firsts.setdefault(figure["claim_id"], figure)
        ranked = [(firsts[c["id"]], c["data_rank"]) for c, _ in local.values() if c["data_rank"] and c["id"] in firsts]
        ranks = await asyncio.gather(*(self.data.eu_rank(f, r, lang) for f, r in ranked), return_exceptions=True)
        for (figure, _), got in zip(ranked, ranks, strict=True):
            if isinstance(got, BaseException):
                log.warning("ranking de la UE: %r", got)
                failed = True
            elif got:
                out.append({"claim_id": figure["claim_id"], **got})
        stats["data_found"] = stats.get("data_found", 0) + len(out)
        return out, failed

    async def _read(self, paper: dict[str, Any], group: dict[str, Any], claims: list[dict[str, Any]], lang: str,
                    stats: dict[str, Any]) -> list[dict[str, Any]]:
        queries = [c["english"] for c in claims][:4] + [group["english_question"]]
        passages = await asyncio.to_thread(build_passages, self.db, self.embedder, paper, queries, 8)
        if not passages:
            return []
        local = {f"C{i}": c for i, c in enumerate(claims, start=1)}
        prompt = ("STATEMENTS:\n" + "\n".join(f"[{k}] {c['english']}" for k, c in local.items()) + "\n\n"
                  f"PAPER: {paper['title']} — {paper['label']}" + (f", {paper['venue']}" if paper["venue"] else "") + "\n"
                  "SOURCE: " + (f"abstract + {len(passages) - 1} passages of the full text" if paper["fulltext"]
                                else "abstract only") + "\n\n"
                  f"PASSAGES:\n{format_passages(passages)}")
        system = READ_SYSTEM.replace("{lang}", lang_name(lang)).replace("{today}", date.today().isoformat())
        reply = await self.claude.call("writing_read", system, prompt, READ_SCHEMA)
        stats["calls_reused" if reply.cached else "calls_new"] += 1
        stats["papers_read"] += 1
        relevance = int(reply.data.get("relevance") or 0)
        out = []
        for item in reply.data.get("items") or []:
            claim = local.get((item.get("claim") or "").strip().strip("[]"))
            if claim is None or item.get("stance") not in STANCES:
                continue
            where = check_quote(self.db, paper, passages, item.get("quote", ""), item.get("passage", ""))
            if where is None:
                stats["quotes_discarded"] += 1
                continue
            out.append({"claim_id": claim["id"], "paper_id": paper["id"], "stance": item["stance"],
                        # NFKC: las ligaduras del PDF («ﬁnd») se enseñan como letras normales.
                        "quote": tidy_quote(where["text"]),
                        "source": where["source"], "page": where["page"],
                        "section": where["section"], "note": (item.get("note") or "").strip(),
                        "relevance": relevance, "checked": False, "year": paper["year"]})
        return out

    async def _check(self, items: list[dict[str, Any]], claims: dict[str, dict[str, Any]],
                     stats: dict[str, Any]) -> list[dict[str, Any]]:
        batches = [items[i:i + CHECK_BATCH] for i in range(0, len(items), CHECK_BATCH)]
        return [i for kept in await asyncio.gather(*(self._check_batch(b, claims, stats) for b in batches)) for i in kept]

    async def _check_batch(self, items: list[dict[str, Any]], claims: dict[str, dict[str, Any]],
                           stats: dict[str, Any]) -> list[dict[str, Any]]:
        blocks = [f"{n}. STATEMENT: {claims[i['claim_id']]['english']}\n   QUOTE: \"{i['quote']}\"\n"
                  + (f"   SPECIFIC: {claims[i['claim_id']]['specific']}\n" if claims[i["claim_id"]].get("specific") else "")
                  + f"   YEAR: {i.get('year') or 'unknown'}\n   STANCE: {i['stance']}" for n, i in enumerate(items, start=1)]
        try:
            reply = await self.claude.call("writing_check", CHECK_SYSTEM.replace("{today}", date.today().isoformat()),
                                           "\n\n".join(blocks), CHECK_SCHEMA, effort="medium")
            stats["calls_reused" if reply.cached else "calls_new"] += 1
            verdicts = {int(v.get("n") or 0): v for v in reply.data.get("verdicts") or []}
        except LLMError as exc:  # sin comprobar se entrega igual, marcado
            log.warning("comprobación de citas del texto falló: %s", exc)
            return items
        kept = []
        for n, item in enumerate(items, start=1):
            verdict = (verdicts.get(n) or {}).get("verdict")
            if verdict == "unrelated":
                continue
            if verdict in STANCES:
                item = {**item, "stance": verdict, "checked": True, "specific": verdicts[n].get("specific")}
            kept.append(item)
        return kept


def _best(evidence: list[dict[str, Any]], per_claim: int = MAX_QUOTES) -> list[dict[str, Any]]:
    """Sin repetir la misma cita; primero lo comprobado, lo del texto completo y lo más relevante."""
    unique: dict[tuple[int, str], dict[str, Any]] = {}
    for e in evidence:
        unique.setdefault((e["paper_id"], normalize(e["quote"])[:120]), e)
    ordered = sorted(unique.values(), key=lambda e: (not e["checked"], e["source"] != "fulltext", -e["relevance"]))
    return ordered[:per_claim]


def tidy_quote(text: str) -> str:
    """La cita tal cual, sin los restos del PDF: ligaduras («ﬁnd»), tildes sueltas («Gorj ´on») y guiones de línea."""
    text = re.sub(r"\s?´\s?([aeiouAEIOU])", lambda m: m[1] + "\u0301", text)  # antes de NFKC, que parte «´»
    text = unicodedata.normalize("NFKC", text)
    # «sig- nificantly» → «significantly»; «short- and long-term» se queda como está.
    return re.sub(r"([a-záéíóúñ]{2,})- (?!(?:and|or|to|y|e|o|u|a)\b)([a-záéíóúñ]{2,})", r"\1\2", text)


def mark_outdated(data: list[dict[str, Any]]) -> None:
    """Una frase sobre hoy no la decide un dato viejo habiendo otro un año más nuevo: el viejo solo matiza.

    El puesto en la UE queda fuera: sale de otra comparación y el dato nuevo no lo sustituye.
    """
    plain = [d for d in data if "rank" not in d]
    newest = max((period_end(d["period"]) for d in plain), default=0.0)
    for d in plain:
        if period_end(d["period"]) <= newest - 1:
            d["outdated"], d["stance"] = True, "nuances"


def missing(claim: dict[str, Any]) -> str:
    """La cifra o el hallazgo concreto de la frase, si ninguna de las fuentes encontradas lo contiene."""
    sources = claim["evidence"] + claim["data"]
    if not claim["specific"] or not sources or any(s.get("specific") is not False for s in sources if "rank" not in s):
        return ""
    return claim["specific"]


def status(evidence: list[dict[str, Any]], data: list[dict[str, Any]] | None = None) -> str:
    """supported | contested | against | nuanced | none.

    Cuenta fuentes (un paper o una serie), no citas. Si un dato oficial toma partido, deciden los
    datos: son la fuente de la cifra; si solo matiza, deciden los papers (pasó con el SMI de 2019:
    el dato matizaba y tapaba dos papers a favor). «En contra» pide que contradigan más de la mitad
    de las fuentes: un solo paper discrepante entre varios que matizan no tumba la frase.
    """
    data = [d for d in data or [] if not d.get("outdated")]  # lo viejo se enseña, pero no vota
    by_source: dict[tuple[str, Any], set[str]] = {}
    if any(d["stance"] != "nuances" for d in data or []):
        for d in data or []:
            by_source.setdefault(("d", d["series"], "rank" in d), set()).add(d["stance"])
    else:
        for e in evidence:
            by_source.setdefault(("p", e["paper_id"]), set()).add(e["stance"])
        if not by_source and data:
            return "nuanced"
    if not by_source:
        return "none"
    sup = sum("supports" in s for s in by_source.values())
    con = sum("contradicts" in s for s in by_source.values())
    if sup and con:
        return "contested"
    if sup:
        return "supported"
    return "against" if con * 2 > len(by_source) else "nuanced"


def propose(evidence: list[dict[str, Any]], pmap: dict[int, dict[str, Any]], lang: str,
            data: list[dict[str, Any]] | None = None) -> dict[str, Any] | None:
    """La cita que se propone: hasta dos papers que apoyan, los de más peso primero; si no hay, el dato oficial."""
    def ids(stance: str) -> set[int]:
        return {e["paper_id"] for e in evidence if e["stance"] == stance}

    two_sided = ids("supports") & ids("contradicts")  # dice las dos cosas: solo si no hay otro

    def best(stance: str) -> list[int]:
        return list(dict.fromkeys(e["paper_id"] for e in sorted(
            (e for e in evidence if e["stance"] == stance),
            key=lambda e: (e["paper_id"] in two_sided, not e["checked"], not pmap[e["paper_id"]].get("authors"),
                           e["source"] != "fulltext", -(pmap[e["paper_id"]].get("citation_count") or 0)))))

    def newest(stance: str) -> dict[str, Any] | None:
        return max((d for d in data or [] if d["stance"] == stance), key=lambda d: period_end(d["period"]), default=None)

    pro = best("supports")[:2]
    con = [i for i in best("contradicts") if i not in pro][:2]  # nadie se contradice a sí mismo en la misma cita
    figure, against = newest("supports"), newest("contradicts")
    if pro:
        out = {"paper_ids": pro, "text": intext([pmap[i] for i in pro], lang)}
    elif figure:
        out = {"paper_ids": [], "series": figure["series"], "text": f"({figure['provider']}, {figure['period'][:4]})",
               "reference": data_reference(figure, lang), "bibtex": data_bibtex(figure, lang)}
    else:
        return None
    # Con fuentes en contra, también se ofrece la cita honesta: «(Chi et al., 2023; pero véase Lee, 2024)».
    other = intext([pmap[i] for i in con], lang)[1:-1] if con else \
        f"{against['provider']}, {against['period'][:4]}" if against else ""
    if other and other != out["text"][1:-1]:
        out["both"] = {"text": f"{out['text'][:-1]}; {'pero véase' if lang == 'es' else 'but see'} {other})",
                       "paper_ids": [*out["paper_ids"], *con],
                       "data": [d["series"] for d in ([figure] if not pro and figure else []) + ([against] if not con and against else [])]}
    return out


def data_reference(d: dict[str, Any], lang: str) -> str:
    """Referencia APA 7 de un conjunto de datos: Organismo. (año). *Nombre* [Conjunto de datos]. URL"""
    kind = "Data set" if lang == "en" else "Conjunto de datos"
    return f"{d['provider']}. ({d['period'][:4]}). {d['dataset']} [{kind}]. {d['url']}"


def ieee(p: dict[str, Any], lang: str = "es") -> str:
    """Referencia en formato IEEE, sin el número: lo pone el orden en que se cita."""
    names = [f"{initials(a)} {surname(a)}".strip() for a in p.get("authors") or []]
    joint = "y" if lang == "es" else "and"
    if len(names) > 6:
        who = f"{names[0]} et al."
    elif len(names) > 2:
        who = ", ".join(names[:-1]) + (f" {joint} " if lang == "es" else f", {joint} ") + names[-1]
    else:
        who = f" {joint} ".join(names)
    parts = [who, f"“{(p.get('title') or '').rstrip('.')},”"]
    out = ", ".join(x for x in parts if x)
    tail = [x for x in (p.get("venue"), str(p.get("year") or ("s. f." if lang == "es" else "n.d.")),
                        f"doi: {p['doi']}" if p.get("doi") else None) if x]
    out += " " + ", ".join(tail) + "."
    if not p.get("doi") and p.get("url"):
        out += f" {'Disponible en' if lang == 'es' else 'Available'}: {p['url']}"
    return out


def data_ieee(d: dict[str, Any], lang: str) -> str:
    return (f"{d['provider']}, “{d['dataset']},” {d['period'][:4]}. "
            f"{'Disponible en' if lang == 'es' else 'Available'}: {d['url']}")


def data_bibtex(d: dict[str, Any], lang: str) -> str:
    """El mismo conjunto de datos como @misc de BibTeX (BibTeX clásico no tiene @dataset)."""
    def clean(v: str) -> str:
        return re.sub(r"[{}\\]", "", v)
    year = d["period"][:4]
    # Dos series del mismo conjunto y año no pueden compartir clave: un trozo del hash de la serie.
    key = re.sub(r"[^a-z0-9]", "", f"{d['provider']}{year}".lower()) + "_" + hashlib.sha1(d["series"].encode()).hexdigest()[:6]
    kind = "Data set" if lang == "en" else "Conjunto de datos"
    return (f"@misc{{{key},\n  author = {{{{{clean(d['provider'])}}}}},\n  title = {{{{{clean(d['dataset'])}}}}},\n"
            f"  year = {{{year}}},\n  howpublished = {{\\url{{{d['url']}}}}},\n"
            f"  note = {{{kind}. {clean(d['name'])}}}\n}}\n")


def paper_card(p: dict[str, Any], lang: str) -> dict[str, Any]:
    return {"id": p["id"], "title": p["title"], "authors": p["authors"], "year": p["year"], "venue": p["venue"],
            "doi": p["doi"], "url": p["url"], "fulltext": p["fulltext"], "citation_count": p["citation_count"],
            "label": p["label"], "intext": intext([p], lang), "reference": apa(p, lang), "ieee": ieee(p, lang)}
