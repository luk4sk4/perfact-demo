"""La API de investigación de PERFACT (FastAPI): papers, preguntas, fuentes para un texto.

No la abre el navegador directamente: el servidor de Node (server/) sirve la web y le pasa
todo /api que no es de escritura. Solo escucha en 127.0.0.1. Como cualquier página abierta en el navegador puede intentar
llamar a un servidor local, se rechazan las peticiones que vengan de otro origen.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Body, FastAPI, File, Form, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response

from . import papers, texts, writing, zotero
from .config import DEFAULTS, HOST, PORT
from .core import Perfact, build
from .llm import LLMError, UsageLimit
from .papers import PaperMeta, clean_arxiv, clean_doi
from .pdf import PdfError
from .sources import SourceError, openalex_work
from .tables import PRESETS
from .zotero import ZoteroError

log = logging.getLogger(__name__)
SECRET_SETTINGS = ("s2_api_key", "openalex_api_key", "zotero_api_key")


def create_app(perfact: Perfact | None = None) -> FastAPI:
    a = perfact or build()

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        a.analyzer.recover()
        a.writing.recover()
        a.alerts.start()
        # El modelo de embeddings tarda unos segundos en cargar: mejor ahora que en la primera pregunta.
        warm = asyncio.get_running_loop().run_in_executor(None, lambda: a.embedder.query("warm up"))
        yield
        warm.cancel()

    app = FastAPI(title="PERFACT", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.perfact = a

    allowed_hosts = re.compile(r"^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$")

    @app.middleware("http")
    async def local_only(request: Request, call_next):
        host = request.headers.get("host", "")
        origin = request.headers.get("origin")
        if not allowed_hosts.match(host) and host != "testserver":
            return JSONResponse({"detail": "PERFACT solo atiende en este ordenador."}, status_code=403)
        if origin and not allowed_hosts.match(re.sub(r"^https?://", "", origin)):
            return JSONResponse({"detail": "Petición desde otro sitio web: rechazada."}, status_code=403)
        return await call_next(request)

    def fail(status: int, message: str, **extra: Any) -> JSONResponse:
        return JSONResponse({"detail": message, **extra}, status_code=status)

    @app.exception_handler(UsageLimit)
    async def _limit(_: Request, exc: UsageLimit):
        return fail(429, f"Límite de uso de Claude alcanzado. {exc}", retry_at=exc.retry_at)

    @app.exception_handler(LLMError)
    async def _llm(_: Request, exc: LLMError):
        return fail(503, str(exc))

    @app.exception_handler(SourceError)
    async def _source(_: Request, exc: SourceError):
        return fail(502, str(exc))

    @app.exception_handler(ZoteroError)
    async def _zotero(_: Request, exc: ZoteroError):
        return fail(502, str(exc))

    @app.exception_handler(PdfError)
    async def _pdf(_: Request, exc: PdfError):
        return fail(422, str(exc))

    @app.exception_handler(KeyError)
    async def _missing(_: Request, exc: KeyError):
        return fail(404, "No existe.")

    @app.exception_handler(ValueError)
    async def _value(_: Request, exc: ValueError):
        return fail(422, str(exc))

    # --- utilidades ------------------------------------------------------------------------

    def with_links(p: dict[str, Any]) -> dict[str, Any]:
        return {**p, "links": zotero.access_links(p, str(a.db.setting("proxy_template")))}

    def paper_map(ids: list[int] | set[int]) -> dict[str, Any]:
        return {str(p["id"]): with_links(p) for p in papers.get_many(a.db, list(dict.fromkeys(ids)))}

    def run_payload(row: Any) -> dict[str, Any]:
        result = json.loads(row["result"]) if row["result"] else None
        diff = json.loads(row["diff"]) if row["diff"] else None
        ids: set[int] = set()
        if result:
            ids |= {s["paper_id"] for s in result["sources"]}
        if diff:
            ids |= set(diff["removed_papers"])
        collect = None
        if row["status"] == "collecting":  # la lista que se está reuniendo, con su parecido con la pregunta
            q = a.db.one("SELECT paper_ids, found FROM questions WHERE id=?", (row["question_id"],))
            listed = json.loads(q["paper_ids"])
            ids |= set(listed)
            collect = {"paper_ids": listed, "scores": (json.loads(q["found"]) if q["found"] else {}).get("scores", {}),
                       "mine": {str(k): v for k, v in a.analyzer.mine(row["question_id"]).items()}}
        return {
            "id": row["id"], "question_id": row["question_id"], "parent_id": row["parent_id"],
            "status": row["status"], "stage": json.loads(row["stage"]) if row["stage"] else None,
            "error": row["error"], "result": result, "diff": diff,
            "stats": json.loads(row["stats"]) if row["stats"] else None,
            "created_at": row["created_at"], "finished_at": row["finished_at"],
            "papers": paper_map(ids), "collect": collect,
        }

    def table_out(rid: int) -> dict[str, Any] | None:
        t = a.tables.get(rid)
        if t:
            for row in t["rows"]:
                row["paper"] = with_links(row["paper"])
        return t

    def alerts_out() -> list[dict[str, Any]]:
        out = a.alerts.list()
        for alert in out:
            alert["hits"] = [with_links(h) for h in alert["hits"]]
        return out

    def stale_papers(question_id: int, result: dict[str, Any] | None) -> list[int]:
        """Papers cuyo texto cambió desde este análisis (llegó su PDF): toca re-analizar."""
        if not result:
            return []
        ids = [int(s["paper_id"]) for s in result["sources"]]
        marks = ",".join("?" * len(ids)) or "NULL"
        hashes = {r["id"]: r["text_hash"] for r in a.db.all(
            f"SELECT id, text_hash FROM papers WHERE id IN ({marks})", ids)}
        changed = [s["paper_id"] for s in result["sources"] if hashes.get(s["paper_id"]) != s.get("text_hash")]
        row = a.db.one("SELECT paper_ids FROM questions WHERE id=?", (question_id,))
        known = {s["paper_id"] for s in result["sources"]}
        added = [p for p in json.loads(row["paper_ids"]) if p not in known] if row else []
        return changed + added

    def reanalyze_affected(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Llegó texto completo: las preguntas que leyeron esos papers solo por el abstract se
        re-analizan solas. Se llama una vez por petición, con todo el lote (ver `Analyzer.refresh`).

        Antes, esos papers quedan apuntados como tuyos en las preguntas que los tienen: el análisis
        dirá qué aportó cada texto que trajiste."""
        a.analyzer.note_fulltext([r["paper_id"] for r in results if r.get("new_fulltext") and r.get("paper_id")])
        qids = [q["question_id"] for r in results if r.get("new_fulltext") for q in r.get("affected") or []]
        started = {s["question_id"]: s for s in a.analyzer.refresh(qids)}
        for r in results:
            r["reanalysis"] = [started[q["question_id"]] for q in r.get("affected") or []
                               if r.get("new_fulltext") and q["question_id"] in started]
        return list(started.values())

    # --- estado y ajustes --------------------------------------------------------------------

    @app.get("/api/status")
    async def status():
        return {
            "claude": a.claude.status(),
            "openalex": a.fetcher.openalex_budget,
            "wanted": a.db.val("SELECT count(DISTINCT paper_id) FROM wanted") or 0,
            "alerts_unseen": a.alerts.unseen_total(),
            "library": a.db.val("SELECT count(*) FROM papers WHERE in_library=1") or 0,
            "fulltexts": a.db.val("SELECT count(*) FROM papers WHERE fulltext=1") or 0,
        }

    @app.get("/api/settings")
    async def get_settings():
        s = a.db.settings()
        return {**{k: v for k, v in s.items() if k not in SECRET_SETTINGS},
                **{k: bool(s[k]) for k in SECRET_SETTINGS}}  # las claves no se devuelven, solo si están puestas

    @app.put("/api/settings")
    async def put_settings(values: dict[str, Any] = Body(...)):
        clean: dict[str, Any] = {}
        for key, value in values.items():
            if key not in DEFAULTS:
                continue
            if key in SECRET_SETTINGS and isinstance(value, bool):
                continue  # el formulario devuelve true/false si no se tocó
            limits = {"concurrency": (1, 16), "max_calls_per_hour": (10, 5000), "papers_per_question": (4, 30),
                      "writing_max_claims": (1, 20), "writing_papers_per_topic": (2, 25)}
            if key in limits:
                lo, hi = limits[key]
                value = max(lo, min(hi, int(value)))
            if key in ("model_fast", "model_smart") and not re.fullmatch(r"[A-Za-z0-9.\-\[\]]{2,60}", str(value)):
                raise ValueError("Nombre de modelo no válido.")
            if key == "proxy_template" and value and not re.match(r"^https?://", str(value)):
                raise ValueError("El proxy tiene que ser una URL que empiece por http:// o https://.")
            clean[key] = value
        a.db.set_settings(clean)
        return await get_settings()

    # --- textos del editor ------------------------------------------------------------------

    @app.get("/api/texts")
    async def get_texts(since: int = 0):
        return texts.changes(a.db, since)

    @app.put("/api/texts")
    async def put_text(body: dict[str, Any] = Body(...)):
        value = body.get("value")
        rev = texts.put(a.db, str(body.get("key")), None if value is None else str(value), int(body.get("base") or 0))
        return {"rev": rev} if rev else fail(409, "Este texto ha cambiado en otro sitio.")

    # --- búsqueda --------------------------------------------------------------------------

    @app.post("/api/search")
    async def search(body: dict[str, Any] = Body(...)):
        text = str(body.get("q") or "").strip()
        if len(text) < 3:
            raise ValueError("Escribe qué quieres buscar.")
        out = await a.searcher.search(text, int(body.get("limit") or 30))
        out["results"] = [with_links(p) for p in out["results"]]
        return out

    # --- preguntas -------------------------------------------------------------------------

    @app.get("/api/questions")
    async def questions():
        out = []
        for q in a.db.all("SELECT * FROM questions ORDER BY id DESC LIMIT 200"):
            run = a.db.one("SELECT id, status, result, created_at FROM runs WHERE question_id=? ORDER BY id DESC LIMIT 1",
                           (q["id"],))
            result = json.loads(run["result"]) if run and run["result"] else None
            status = run["status"] if run else "error"
            out.append({"id": q["id"], "text": q["text"], "created_at": q["created_at"],
                        "status": status, "short": result["short"] if result else None,
                        "yes_no": result["yes_no"] if result else None,
                        "papers": len(result["sources"]) if result else
                        len(json.loads(q["paper_ids"])) if status == "collecting" else 0,
                        "runs": a.db.val("SELECT count(*) FROM runs WHERE question_id=?", (q["id"],))})
        return out

    @app.post("/api/questions")
    async def ask(body: dict[str, Any] = Body(...)):
        text = str(body.get("text") or "").strip()
        if len(text) < 8:
            raise ValueError("Escribe la pregunta completa.")
        mode = body.get("mode") if body.get("mode") in ("auto", "answer", "consensus") else "auto"
        # Por defecto, reunir los papers antes de leerlos; `collect: false` analiza del tirón.
        return a.analyzer.ask(text, mode, collect=body.get("collect", True) is not False)

    @app.get("/api/questions/{qid}")
    async def question(qid: int, run: int | None = None):
        q = a.db.one("SELECT * FROM questions WHERE id=?", (qid,))
        if not q:
            raise KeyError(qid)
        runs = a.db.all("SELECT id, parent_id, status, created_at, finished_at, stats FROM runs WHERE question_id=? "
                        "ORDER BY id", (qid,))
        row = a.db.one("SELECT * FROM runs WHERE question_id=? AND id=?", (qid, run)) if run else \
            a.db.one("SELECT * FROM runs WHERE question_id=? ORDER BY id DESC LIMIT 1", (qid,))
        payload = run_payload(row) if row else None
        return {
            "id": q["id"], "text": q["text"], "mode": q["mode"], "created_at": q["created_at"],
            # Si la pregunta pasó (o está) por reunir los papers: la web enseña ese paso en el progreso.
            "collect": {0: None, 1: "waiting", 2: "done"}.get(q["collect"]),
            "run": payload,
            "runs": [{"id": r["id"], "status": r["status"], "created_at": r["created_at"],
                      "stats": json.loads(r["stats"]) if r["stats"] else None} for r in runs],
            "stale": stale_papers(qid, payload["result"]) if payload and payload["status"] == "done" else [],
        }

    @app.get("/api/runs/{rid}")
    async def run(rid: int):
        row = a.db.one("SELECT * FROM runs WHERE id=?", (rid,))
        if not row:
            raise KeyError(rid)
        return run_payload(row)

    @app.post("/api/questions/{qid}/reanalyze")
    async def reanalyze(qid: int, body: dict[str, Any] = Body(default={})):
        return a.analyzer.reanalyze(qid, [int(i) for i in body.get("add_paper_ids") or []])

    @app.post("/api/questions/{qid}/start")
    async def start(qid: int):
        """«Hecho, analizar»: lee los papers reunidos, con el texto que tengan ahora."""
        return a.analyzer.start(qid)

    @app.post("/api/questions/{qid}/papers")
    async def question_add_paper(qid: int, body: dict[str, Any] = Body(...)):
        """Añade un paper a la lista que se está reuniendo: por `paper_id` o por DOI, arXiv o URL."""
        pid = int(body["paper_id"]) if body.get("paper_id") else await find_paper(str(body.get("identifier") or ""))
        added = bool(a.analyzer.add_papers(qid, [pid]))
        return {**with_links(papers.get(a.db, pid)), "added_to_question": added}

    @app.delete("/api/questions/{qid}/papers/{pid}")
    async def question_remove_paper(qid: int, pid: int):
        a.analyzer.remove_paper(qid, pid)
        return {"ok": True}

    @app.delete("/api/questions/{qid}")
    async def delete_question(qid: int):
        a.db.run("DELETE FROM questions WHERE id=?", (qid,))
        return {"ok": True}

    @app.get("/api/questions/{qid}/suggestions")
    async def suggestions(qid: int, paper_id: int):
        q = a.db.one("SELECT plan, paper_ids FROM questions WHERE id=?", (qid,))
        if not q or not q["plan"]:
            raise KeyError(qid)
        found = await a.graphs.suggest_from_references(
            paper_id, json.loads(q["plan"])["english_question"], set(json.loads(q["paper_ids"])))
        return [with_links(p) for p in found]

    # --- papers y biblioteca -----------------------------------------------------------------

    @app.get("/api/papers")
    async def list_papers(scope: str = "library"):
        where = {"library": "in_library=1", "fulltext": "fulltext=1"}.get(scope, "in_library=1")
        rows = a.db.all(f"SELECT * FROM papers WHERE {where} ORDER BY coalesce(fulltext_at, added_at) DESC LIMIT 500")
        return [with_links(papers.public(r)) for r in rows]

    @app.get("/api/papers/{pid}")
    async def paper(pid: int):
        p = papers.get(a.db, pid)
        if not p:
            raise KeyError(pid)
        questions = [{"id": r["id"], "text": r["text"]} for r in a.db.all("SELECT id, text, paper_ids FROM questions ORDER BY id DESC")
                     if pid in json.loads(r["paper_ids"])][:10]
        return {**with_links(p), "questions": questions,
                "page_sizes": json.loads(a.db.val("SELECT page_sizes FROM paper_words WHERE paper_id=?", (pid,)) or "[]")}

    async def find_paper(text: str) -> int:
        """Busca un paper por DOI, id o URL de arXiv, o título, y lo guarda en la biblioteca."""
        text = text.strip()
        if len(text) < 4:
            raise ValueError("Pega un DOI, un enlace de arXiv o el título.")
        arxiv_id, doi = clean_arxiv(text), clean_doi(text)
        meta: PaperMeta | None = None
        work = await a.openalex.lookup(doi=doi if not arxiv_id else None, arxiv_id=arxiv_id,
                                       title=None if (doi or arxiv_id) else text)
        if work:
            meta = openalex_work(work)
        if meta is None and arxiv_id:
            meta = await a.arxiv.by_id(arxiv_id)
        if meta is None:
            raise SourceError("No he encontrado ese paper en OpenAlex ni en arXiv.")
        pid = papers.upsert(a.db, meta)
        # OpenAlex no da el abstract de muchas editoriales; sin él, un paper que añades no se puede
        # leer hasta que traigas el PDF. Si está en arXiv, el abstract sale de allí.
        if not meta.abstract and meta.arxiv_id:
            try:
                extra = await a.arxiv.by_id(meta.arxiv_id)
            except SourceError:
                extra = None
            if extra and extra.abstract:
                papers.upsert(a.db, PaperMeta(title=meta.title, doi=meta.doi, arxiv_id=meta.arxiv_id,
                                              abstract=extra.abstract))
        a.db.run("UPDATE papers SET in_library=1 WHERE id=?", (pid,))
        return pid

    @app.post("/api/papers/add")
    async def add_paper(body: dict[str, Any] = Body(...)):
        """Añade un paper por DOI, id o URL de arXiv, o título."""
        return with_links(papers.get(a.db, await find_paper(str(body.get("identifier") or ""))))

    @app.post("/api/papers/{pid}/save")
    async def save_paper(pid: int, body: dict[str, Any] = Body(default={})):
        a.db.run("UPDATE papers SET in_library=? WHERE id=?", (0 if body.get("saved") is False else 1, pid))
        return with_links(papers.get(a.db, pid))

    @app.post("/api/papers/upload")
    async def upload(files: list[UploadFile] = File(...), paper_id: int | None = Form(default=None),
                     question_id: int | None = Form(default=None)):
        """Sube uno o varios PDF. Con `paper_id`, el PDF es de ese paper; sin él, PERFACT lo empareja.

        Con `question_id` (una pregunta que reúne sus papers), el PDF de un paper que no estaba en
        su lista entra en ella."""
        out = []
        for f in files:
            name = f.filename or "documento.pdf"
            try:
                data = await f.read()
                if len(data) > 80 * 1024 * 1024:
                    raise PdfError("El PDF pasa de 80 MB.")
                result = await a.library.ingest(data, origin="upload", filename=name,
                                                paper_id=paper_id if len(files) == 1 else None)
                out.append({"file": name, "ok": True, **result, "paper": with_links(result["paper"])})
            except (PdfError, SourceError) as exc:
                out.append({"file": name, "ok": False, "error": str(exc)})
        if question_id is not None:
            try:
                added = set(a.analyzer.add_papers(question_id, [r["paper_id"] for r in out if r["ok"]]))
            except (KeyError, ValueError):  # ya no reúne papers (pulsaste «Hecho» mientras subía): no se añade
                added = set()
            for r in out:
                r["added_to_question"] = r.get("paper_id") in added
        reanalyze_affected(out)
        return out

    @app.post("/api/papers/{pid}/fetch-open")
    async def fetch_open(pid: int):
        result = await a.library.fetch_open_access(pid)
        reanalyze_affected([result])
        return {**result, "paper": with_links(result["paper"])}

    @app.delete("/api/papers/{pid}/fulltext")
    async def drop_fulltext(pid: int):
        a.library.remove_fulltext(pid)
        return with_links(papers.get(a.db, pid))

    @app.get("/api/papers/{pid}/pdf")
    async def pdf_file(pid: int):
        sha = a.db.val("SELECT pdf_sha FROM papers WHERE id=? AND fulltext=1", (pid,))
        if not sha or not a.paths.pdf(sha).is_file():
            raise KeyError(pid)
        return FileResponse(a.paths.pdf(sha), media_type="application/pdf")

    @app.get("/api/wanted")
    async def wanted():
        """Textos completos que faltan, de todas las preguntas, por impacto."""
        rows = a.db.all("SELECT w.*, q.text FROM wanted w JOIN questions q ON q.id=w.question_id "
                        "JOIN papers p ON p.id=w.paper_id WHERE p.fulltext=0 ORDER BY w.impact DESC")
        grouped: dict[int, dict[str, Any]] = {}
        for r in rows:
            g = grouped.setdefault(r["paper_id"], {"paper_id": r["paper_id"], "impact": r["impact"], "questions": []})
            g["questions"].append({"id": r["question_id"], "text": r["text"], "impact": r["impact"], "reason": r["reason"]})
        pm = paper_map([g["paper_id"] for g in grouped.values()])
        return [{**g, "paper": pm[str(g["paper_id"])]} for g in grouped.values() if str(g["paper_id"]) in pm]

    @app.get("/api/export")
    async def export(ids: str, format: str = "ris"):
        items = papers.get_many(a.db, [int(i) for i in ids.split(",") if i.strip().isdigit()])
        if not items:
            raise KeyError(ids)
        if format == "bibtex":
            return PlainTextResponse(zotero.bibtex(items), media_type="application/x-bibtex", headers={
                "Content-Disposition": 'attachment; filename="perfact.bib"'})
        return PlainTextResponse(zotero.ris(items), media_type="application/x-research-info-systems", headers={
            "Content-Disposition": 'attachment; filename="perfact.ris"'})

    # --- Zotero ----------------------------------------------------------------------------

    @app.get("/api/zotero/status")
    async def zotero_status():
        return await a.zotero.status()

    @app.get("/api/zotero/collections")
    async def zotero_collections():
        return await a.zotero.collections()

    @app.post("/api/zotero/send")
    async def zotero_send(body: dict[str, Any] = Body(...)):
        items = papers.get_many(a.db, [int(i) for i in body.get("paper_ids") or []])
        return {"sent": await a.zotero.send(items)}

    @app.post("/api/zotero/sync")
    async def zotero_sync():
        report = await a.zotero.sync()
        report["reanalysis"] = reanalyze_affected([{**r, "new_fulltext": True} for r in report["added"]])
        return report

    # --- chat con el PDF ---------------------------------------------------------------------

    @app.get("/api/papers/{pid}/chat")
    async def chat_history(pid: int):
        return a.chat.history(pid)

    @app.post("/api/papers/{pid}/chat")
    async def chat_ask(pid: int, body: dict[str, Any] = Body(...)):
        message = str(body.get("message") or "").strip()
        if not message:
            raise ValueError("Escribe la pregunta.")
        return await a.chat.ask(pid, message)

    @app.post("/api/papers/{pid}/explain")
    async def chat_explain(pid: int, body: dict[str, Any] = Body(...)):
        rect = [float(v) for v in body.get("rect") or []]
        if len(rect) != 4:
            raise ValueError("Falta la región.")
        return await a.chat.explain_region(pid, int(body.get("page") or 0), rect)

    @app.delete("/api/papers/{pid}/chat")
    async def chat_clear(pid: int):
        a.chat.clear(pid)
        return {"ok": True}

    @app.get("/api/crops/{name}")
    async def crop(name: str):
        if not re.fullmatch(r"[a-f0-9]{20}\.png", name) or not (a.paths.crops / name).is_file():
            raise KeyError(name)
        return FileResponse(a.paths.crops / name, media_type="image/png")

    # --- tablas ----------------------------------------------------------------------------

    @app.get("/api/tables")
    async def tables():
        return [{"id": r["id"], "name": r["name"], "created_at": r["created_at"],
                 "papers": a.db.val("SELECT count(*) FROM review_papers WHERE review_id=?", (r["id"],)),
                 "columns": a.db.val("SELECT count(*) FROM review_columns WHERE review_id=?", (r["id"],))}
                for r in a.db.all("SELECT * FROM reviews ORDER BY id DESC")]

    @app.get("/api/tables/presets")
    async def table_presets():
        return PRESETS

    @app.post("/api/tables")
    async def create_table(body: dict[str, Any] = Body(...)):
        rid = a.tables.create(str(body.get("name") or "Tabla"), [int(i) for i in body.get("paper_ids") or []])
        return table_out(rid)

    @app.get("/api/tables/{rid}")
    async def table(rid: int):
        t = table_out(rid)
        if not t:
            raise KeyError(rid)
        return t

    @app.patch("/api/tables/{rid}")
    async def rename_table(rid: int, body: dict[str, Any] = Body(...)):
        a.db.run("UPDATE reviews SET name=? WHERE id=?", (str(body.get("name") or "Tabla").strip(), rid))
        return table_out(rid)

    @app.delete("/api/tables/{rid}")
    async def delete_table(rid: int):
        a.db.run("DELETE FROM reviews WHERE id=?", (rid,))
        return {"ok": True}

    @app.post("/api/tables/{rid}/columns")
    async def add_column(rid: int, body: dict[str, Any] = Body(...)):
        a.tables.add_column(rid, str(body.get("name") or ""), str(body.get("instruction") or ""))
        return table_out(rid)

    @app.put("/api/tables/{rid}/columns/{cid}")
    async def update_column(rid: int, cid: int, body: dict[str, Any] = Body(...)):
        a.tables.update_column(cid, str(body.get("name") or ""), str(body.get("instruction") or ""))
        return table_out(rid)

    @app.delete("/api/tables/{rid}/columns/{cid}")
    async def delete_column(rid: int, cid: int):
        a.db.run("DELETE FROM review_columns WHERE id=? AND review_id=?", (cid, rid))
        return table_out(rid)

    @app.post("/api/tables/{rid}/papers")
    async def table_add_papers(rid: int, body: dict[str, Any] = Body(...)):
        a.tables.add_papers(rid, [int(i) for i in body.get("paper_ids") or []])
        return table_out(rid)

    @app.delete("/api/tables/{rid}/papers/{pid}")
    async def table_remove_paper(rid: int, pid: int):
        a.db.run("DELETE FROM review_papers WHERE review_id=? AND paper_id=?", (rid, pid))
        return table_out(rid)

    @app.post("/api/tables/{rid}/fill")
    async def fill_table(rid: int):
        a.tables.fill(rid)
        return table_out(rid)

    @app.get("/api/tables/{rid}/csv")
    async def table_csv(rid: int):
        return Response("﻿" + a.tables.csv(rid), media_type="text/csv; charset=utf-8", headers={
            "Content-Disposition": f'attachment; filename="perfact-tabla-{rid}.csv"'})

    # --- grafo -----------------------------------------------------------------------------

    @app.get("/api/papers/{pid}/graph")
    async def graph(pid: int):
        g = await a.graphs.build(pid)
        g["nodes"] = [with_links(n) for n in g["nodes"]]
        return g

    # --- alertas ---------------------------------------------------------------------------

    @app.get("/api/alerts")
    async def alerts():
        return alerts_out()

    @app.post("/api/alerts")
    async def create_alert(body: dict[str, Any] = Body(...)):
        query = str(body.get("query") or "").strip()
        if len(query) < 5:
            raise ValueError("Escribe el tema o la pregunta de la alerta.")
        await a.alerts.create(query)
        return alerts_out()

    @app.post("/api/alerts/{aid}/check")
    async def check_alert(aid: int):
        new = await a.alerts.check(aid)
        return {"new": new, "alerts": alerts_out()}

    @app.post("/api/alerts/{aid}/seen")
    async def seen_alert(aid: int):
        a.alerts.mark_seen(aid)
        return alerts_out()

    @app.delete("/api/alerts/{aid}")
    async def delete_alert(aid: int):
        a.alerts.delete(aid)
        return alerts_out()

    # --- fuentes para un texto (pestaña Fuentes del editor) -------------------------------------------------------

    @app.get("/api/writing/status")
    async def writing_status():
        """El editor lo llama para saber si la investigación está lista y cuánto puede gastar."""
        s = a.db.settings()
        return {"ok": True, "claude": a.claude.status(), "max_claims": s["writing_max_claims"],
                "papers_per_topic": s["writing_papers_per_topic"]}

    @app.post("/api/writing/analyze")
    async def writing_analyze(body: dict[str, Any] = Body(...)):
        return a.writing.analyze(str(body.get("text") or ""), str(body.get("thesis") or "") or None)

    @app.get("/api/writing/runs/{rid}")
    async def writing_run(rid: int):
        out = a.writing.get(rid)
        if out["result"]:
            for card in out["result"]["papers"].values():
                card["links"] = zotero.access_links(card, str(a.db.setting("proxy_template")))
        return out

    @app.post("/api/writing/references")
    async def writing_references(body: dict[str, Any] = Body(...)):
        """Las referencias de lo citado en el texto (BibTeX, RIS o APA). Esos papers entran en la biblioteca."""
        ids = [int(i) for i in body.get("paper_ids") or [] if str(i).isdigit()]
        items = papers.get_many(a.db, ids)
        if not items:
            raise ValueError("No hay referencias que exportar.")
        a.db.run(f"UPDATE papers SET in_library=1 WHERE id IN ({','.join('?' * len(items))})", [p["id"] for p in items])
        fmt = body.get("format")
        if fmt == "ris":
            return PlainTextResponse(zotero.ris(items), media_type="application/x-research-info-systems")
        lang = "en" if body.get("language") == "en" else "es"
        if fmt == "cards":  # para citar en el texto un paper de la biblioteca o de una respuesta
            return [writing.paper_card(p, lang) for p in items]
        if fmt == "apa":
            refs = sorted(writing.apa(p, lang) for p in items)
            return PlainTextResponse("\n".join(refs) + "\n")
        return PlainTextResponse(zotero.bibtex(items), media_type="application/x-bibtex")

    return app


def main() -> None:
    import uvicorn

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)  # en INFO escribe la URL entera, con la clave de OpenAlex
    print(f"\n  PERFACT · investigación en http://{HOST}:{PORT} (la web la sirve `npm run dev` o `npm start`)\n")
    uvicorn.run(create_app(), host=HOST, port=PORT, log_level="warning")
