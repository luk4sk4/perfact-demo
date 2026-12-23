"""Tablas de extracción: una fila por paper, columnas que define el usuario.

Cada celda es un dato con su cita literal comprobada. Una llamada a Claude por paper
rellena todas sus columnas pendientes. Una celda queda pendiente si no existe o si el
texto del paper cambió desde que se rellenó (llegó el PDF): así, al subir un texto
completo solo se vuelven a leer las filas afectadas.
"""

from __future__ import annotations

import asyncio
import csv
import io
import json
import logging
from typing import Any

from . import papers, prompts
from .analysis import build_passages, check_quote, format_passages
from .db import DB, dumps, now
from .embed import Embedder
from .llm import Claude, LLMError
from .quotes import MIN_CHARS_SHORT

log = logging.getLogger(__name__)

# Columnas de partida para papers de robótica; se pueden borrar o cambiar.
PRESETS = [
    {"name": "Método", "instruction": "Método o algoritmo principal que el paper propone o evalúa, en pocas palabras."},
    {"name": "Robot o simulador", "instruction": "Plataforma de los experimentos: modelo de robot físico y/o simulador concreto."},
    {"name": "Tarea", "instruction": "Tarea o tareas en las que se evalúa (por ejemplo: pick-and-place, locomoción en terreno irregular)."},
    {"name": "Resultado principal", "instruction": "Resultado cuantitativo más importante, con su métrica y su cifra."},
    {"name": "Comparado con", "instruction": "Métodos de referencia (baselines) con los que se compara."},
    {"name": "Limitaciones", "instruction": "Limitaciones que reconocen los propios autores."},
]


class Tables:
    def __init__(self, db: DB, embedder: Embedder, claude: Claude):
        self.db, self.embedder, self.claude = db, embedder, claude
        self.progress: dict[int, dict[str, Any]] = {}
        self._tasks: set[asyncio.Task] = set()

    # --- edición ---------------------------------------------------------------------------

    def create(self, name: str, paper_ids: list[int], presets: bool = True) -> int:
        with self.db.tx() as c:
            rid = c.execute("INSERT INTO reviews(name, created_at) VALUES(?,?)", (name.strip() or "Tabla", now())).lastrowid
            for i, pid in enumerate(dict.fromkeys(paper_ids)):
                c.execute("INSERT OR IGNORE INTO review_papers(review_id, paper_id, ord) VALUES(?,?,?)", (rid, pid, i))
            if presets:
                for i, col in enumerate(PRESETS[:4]):
                    c.execute("INSERT INTO review_columns(review_id, name, instruction, ord) VALUES(?,?,?,?)",
                              (rid, col["name"], col["instruction"], i))
        return int(rid)

    def add_papers(self, review_id: int, paper_ids: list[int]) -> None:
        with self.db.tx() as c:
            base = c.execute("SELECT coalesce(max(ord), -1) FROM review_papers WHERE review_id=?", (review_id,)).fetchone()[0]
            for i, pid in enumerate(dict.fromkeys(paper_ids), start=1):
                c.execute("INSERT OR IGNORE INTO review_papers(review_id, paper_id, ord) VALUES(?,?,?)",
                          (review_id, pid, base + i))

    def add_column(self, review_id: int, name: str, instruction: str) -> int:
        name, instruction = name.strip(), instruction.strip()
        if not name:
            raise ValueError("La columna necesita un nombre.")
        with self.db.tx() as c:
            ord_ = c.execute("SELECT coalesce(max(ord), -1) + 1 FROM review_columns WHERE review_id=?", (review_id,)).fetchone()[0]
            return int(c.execute("INSERT INTO review_columns(review_id, name, instruction, ord) VALUES(?,?,?,?)",
                                 (review_id, name, instruction or name, ord_)).lastrowid)

    def update_column(self, column_id: int, name: str, instruction: str) -> None:
        with self.db.tx() as c:
            old = c.execute("SELECT instruction FROM review_columns WHERE id=?", (column_id,)).fetchone()
            if not old:
                raise KeyError(column_id)
            c.execute("UPDATE review_columns SET name=?, instruction=? WHERE id=?",
                      (name.strip(), instruction.strip() or name.strip(), column_id))
            if old["instruction"] != (instruction.strip() or name.strip()):
                c.execute("DELETE FROM review_cells WHERE column_id=?", (column_id,))  # otra pregunta: otras respuestas

    # --- lectura ---------------------------------------------------------------------------

    def get(self, review_id: int) -> dict[str, Any] | None:
        review = self.db.one("SELECT * FROM reviews WHERE id=?", (review_id,))
        if not review:
            return None
        columns = [dict(r) for r in self.db.all(
            "SELECT id, name, instruction FROM review_columns WHERE review_id=? ORDER BY ord, id", (review_id,))]
        ids = [r["paper_id"] for r in self.db.all(
            "SELECT paper_id FROM review_papers WHERE review_id=? ORDER BY ord, paper_id", (review_id,))]
        hashes = {r["id"]: r["text_hash"] for r in self.db.all(
            f"SELECT id, text_hash FROM papers WHERE id IN ({','.join('?' * len(ids)) or 'NULL'})", ids)}
        cells: dict[int, dict[int, dict[str, Any]]] = {pid: {} for pid in ids}
        for r in self.db.all("SELECT c.* FROM review_cells c JOIN review_columns k ON k.id=c.column_id "
                             "WHERE k.review_id=?", (review_id,)):
            if r["paper_id"] in cells:
                cells[r["paper_id"]][r["column_id"]] = {
                    "value": r["value"], "quote": r["quote"], "source": r["source"], "status": r["status"],
                    "locator": json.loads(r["locator"]) if r["locator"] else None,
                    "stale": r["source_hash"] != hashes.get(r["paper_id"]),
                    "prev_value": r["prev_value"], "prev_source": r["prev_source"],
                }
        pending = sum(1 for pid in ids for col in columns
                      if col["id"] not in cells[pid] or cells[pid][col["id"]]["stale"])
        return {
            "id": review["id"], "name": review["name"], "columns": columns, "pending": pending,
            "rows": [{"paper": p, "cells": cells[p["id"]]} for p in papers.get_many(self.db, ids)],
            "progress": self.progress.get(review_id),
        }

    def csv(self, review_id: int) -> str:
        table = self.get(review_id)
        if not table:
            raise KeyError(review_id)
        out = io.StringIO()
        w = csv.writer(out)
        header = ["Paper", "Autores", "Año", "DOI o URL"]
        for col in table["columns"]:
            header += [col["name"], f"{col['name']} · cita", f"{col['name']} · fuente"]
        w.writerow(header)
        for row in table["rows"]:
            p = row["paper"]
            line = [p["title"], "; ".join(p["authors"]), p["year"] or "", p["doi"] or p["url"] or ""]
            for col in table["columns"]:
                cell = row["cells"].get(col["id"]) or {}
                source = {"fulltext": "texto completo", "abstract": "abstract"}.get(cell.get("source") or "", "")
                line += [cell.get("value") or "", cell.get("quote") or "", source]
            w.writerow(line)
        return out.getvalue()

    # --- rellenar --------------------------------------------------------------------------

    def fill(self, review_id: int) -> bool:
        """Lanza el relleno de lo pendiente. False si ya había uno en marcha."""
        if self.progress.get(review_id, {}).get("running"):
            return False
        self.progress[review_id] = {"running": True, "done": 0, "total": 0, "error": None}
        task = asyncio.get_running_loop().create_task(self._fill(review_id))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return True

    async def _fill(self, review_id: int) -> None:
        state = self.progress[review_id]
        try:
            table = self.get(review_id)
            jobs = []
            for row in table["rows"] if table else []:
                todo = [c for c in table["columns"]
                        if c["id"] not in row["cells"] or row["cells"][c["id"]]["stale"]]
                if todo:
                    jobs.append((row["paper"], todo))
            state["total"] = len(jobs)

            async def one(paper: dict[str, Any], columns: list[dict[str, Any]]) -> None:
                try:
                    await self.fill_paper(paper, columns)
                except LLMError as exc:
                    state["error"] = str(exc)
                finally:
                    state["done"] += 1

            await asyncio.gather(*(one(p, cols) for p, cols in jobs))
        except Exception as exc:
            log.exception("relleno de la tabla %s falló", review_id)
            state["error"] = str(exc)
        finally:
            state["running"] = False

    async def fill_paper(self, paper: dict[str, Any], columns: list[dict[str, Any]]) -> None:
        lang = prompts.lang_name(str(self.db.setting("language")))
        queries = [f"{c['name']}: {c['instruction']}" for c in columns]
        passages = await asyncio.to_thread(build_passages, self.db, self.embedder, paper, queries,
                                           min(12, 3 + 2 * len(columns)))
        text_hash = self.db.val("SELECT text_hash FROM papers WHERE id=?", (paper["id"],))
        if not passages:
            self._save(paper["id"], [{"column": c["id"], "status": "not_found"} for c in columns], text_hash)
            return
        cols = "\n".join(f"- id: C{c['id']} | name: {c['name']} | instruction: {c['instruction']}" for c in columns)
        prompt = (f"PAPER: {paper['title']} — {paper['label']}\n"
                  f"SOURCE: {'abstract + passages of the full text' if paper['fulltext'] else 'abstract only'}\n\n"
                  f"COLUMNS:\n{cols}\n\nPASSAGES:\n{format_passages(passages)}")
        reply = await self.claude.call("extract", prompts.EXTRACT_SYSTEM.replace("{lang}", lang), prompt,
                                       prompts.EXTRACT_SCHEMA)
        by_col = {str(c.get("column", "")).strip().lstrip("C"): c for c in reply.data.get("cells") or []}
        out = []
        for col in columns:
            cell = by_col.get(str(col["id"]))
            if not cell or not cell.get("found") or not (cell.get("value") or "").strip():
                out.append({"column": col["id"], "status": "not_found"})
                continue
            where = check_quote(self.db, paper, passages, cell.get("quote", ""), cell.get("passage", ""),
                                min_chars=MIN_CHARS_SHORT)
            if where is None:  # el dato venía sin cita literal: no se muestra
                out.append({"column": col["id"], "status": "rejected"})
                continue
            out.append({"column": col["id"], "status": "done", "value": cell["value"].strip(),
                        "quote": where["text"], "source": where["source"], "chunk_id": where["chunk_id"],
                        "locator": where["locator"]})
        self._save(paper["id"], out, text_hash)

    def _save(self, paper_id: int, cells: list[dict[str, Any]], text_hash: str | None) -> None:
        with self.db.tx() as c:
            for cell in cells:
                old = c.execute("SELECT value, source, status FROM review_cells WHERE column_id=? AND paper_id=?",
                                (cell["column"], paper_id)).fetchone()
                changed = old is not None and (old["value"] or "") != (cell.get("value") or "")
                c.execute(
                    "INSERT OR REPLACE INTO review_cells(column_id, paper_id, value, quote, verified, source, chunk_id,"
                    " locator, source_hash, status, prev_value, prev_source, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (cell["column"], paper_id, cell.get("value"), cell.get("quote"), int(cell["status"] == "done"),
                     cell.get("source"), cell.get("chunk_id"), dumps(cell["locator"]) if cell.get("locator") else None,
                     text_hash, cell["status"],
                     (old["value"] or ("—" if old["status"] != "done" else "")) if changed else None,
                     old["source"] if changed else None, now()))
