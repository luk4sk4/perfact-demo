"""Llega un texto completo → las preguntas que lo leyeron por el abstract se re-analizan solas.

El recorrido de verdad se sustituye por uno de mentira que se puede parar: aquí lo que se prueba
es cuándo se lanza un análisis y cuántos, no qué contesta.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest
from conftest import ABSTRACT_A, FILLER, TITLE_A, FakeWeb, add_paper, plain_pdf, sample_pdf, wait_run
from fastapi.testclient import TestClient

from perfact.app import create_app
from perfact.core import Perfact
from perfact.db import dumps

LEGGED = "A Controller for Legged Robots on Rough Terrain"


def empty_result(*sources: tuple[int, str]) -> dict[str, Any]:
    return {"sources": [{"paper_id": pid, "source": src, "stance": None, "findings": []} for pid, src in sources],
            "gaps": [], "evidence": {}, "answer": []}


class Gate:
    """Sustituye a `Analyzer._analyze`: cada análisis espera a que el test lo suelte."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, perfact: Perfact, *, wait: bool = True):
        self.started: list[int] = []
        self.release = asyncio.Event()
        self.fail = False
        if not wait:
            self.release.set()

        async def analyze(_self: Any, question_id: int, run_id: int):
            self.started.append(run_id)
            await self.release.wait()
            if self.fail:
                raise RuntimeError("se cayó")
            ids = perfact.db.val("SELECT paper_ids FROM questions WHERE id=?", (question_id,))

            return empty_result(*((p, "fulltext") for p in json.loads(ids))), {"calls_new": 0, "calls_reused": 0}

        monkeypatch.setattr("perfact.analysis.Analyzer._analyze", analyze)


def question_read_by_abstract(perfact: Perfact, *pids: int) -> tuple[int, int]:
    """Una pregunta con un análisis terminado que leyó estos papers solo por el abstract."""
    qid = perfact.db.run("INSERT INTO questions(text, mode, paper_ids, created_at) VALUES('¿Pregunta?', 'auto', ?, 0)",
                       (dumps(list(pids)),)).lastrowid
    rid = perfact.db.run("INSERT INTO runs(question_id, status, result, created_at) VALUES(?, 'done', ?, 0)",
                       (qid, dumps(empty_result(*((p, "abstract") for p in pids))))).lastrowid
    return qid, rid


def runs(perfact: Perfact, qid: int) -> list[dict[str, Any]]:
    return [dict(r) for r in perfact.db.all("SELECT * FROM runs WHERE question_id=? ORDER BY id", (qid,))]


async def settle() -> None:
    for _ in range(20):
        await asyncio.sleep(0)


async def test_refresh_arranca_un_reanalisis(perfact: Perfact, monkeypatch: pytest.MonkeyPatch):
    gate = Gate(monkeypatch, perfact, wait=False)
    pid = add_paper(perfact.db, TITLE_A, ABSTRACT_A)
    qid, first = question_read_by_abstract(perfact, pid)
    [started] = perfact.analyzer.refresh([qid, qid])
    assert started["queued"] is False
    row = await wait_run(perfact.db, started["run_id"])
    assert (row["status"], row["parent_id"]) == ("done", first)
    assert gate.started == [started["run_id"]] and len(runs(perfact, qid)) == 2


async def test_textos_que_llegan_mientras_corre_dejan_una_sola_pasada_mas(perfact: Perfact, monkeypatch: pytest.MonkeyPatch):
    """Tres textos seguidos («Traer los abiertos»): uno arranca el análisis, los otros dos dejan
    pendiente UNA pasada más, que compara con el mismo punto de partida."""
    gate = Gate(monkeypatch, perfact)
    pid = add_paper(perfact.db, TITLE_A, ABSTRACT_A)
    qid, first = question_read_by_abstract(perfact, pid)
    [a] = perfact.analyzer.refresh([qid])
    await settle()
    [b] = perfact.analyzer.refresh([qid])
    [c] = perfact.analyzer.refresh([qid])
    assert (b["queued"], c["queued"]) == (True, True) and b["run_id"] == c["run_id"] == a["run_id"]
    assert len(runs(perfact, qid)) == 2  # el de antes y el que corre: ninguno en paralelo

    gate.release.set()
    await wait_run(perfact.db, a["run_id"])
    await settle()
    follow = runs(perfact, qid)[-1]
    assert follow["id"] != a["run_id"] and follow["parent_id"] == first
    await wait_run(perfact.db, follow["id"])
    await settle()
    assert len(runs(perfact, qid)) == 3 and gate.started == [a["run_id"], follow["id"]]


async def test_si_el_analisis_falla_no_se_repite(perfact: Perfact, monkeypatch: pytest.MonkeyPatch):
    gate = Gate(monkeypatch, perfact)
    pid = add_paper(perfact.db, TITLE_A, ABSTRACT_A)
    qid, _ = question_read_by_abstract(perfact, pid)
    [a] = perfact.analyzer.refresh([qid])
    await settle()
    perfact.analyzer.refresh([qid])
    gate.fail = True
    gate.release.set()
    assert (await wait_run(perfact.db, a["run_id"]))["status"] == "error"
    await settle()
    assert len(runs(perfact, qid)) == 2 and not perfact.analyzer._again


async def test_refresh_ignora_preguntas_borradas(perfact: Perfact, monkeypatch: pytest.MonkeyPatch):
    Gate(monkeypatch, perfact, wait=False)
    assert perfact.analyzer.refresh([999]) == []


# --- desde la API ---------------------------------------------------------------------------------


def test_subir_varios_pdf_lanza_un_solo_analisis_por_pregunta(perfact: Perfact, monkeypatch: pytest.MonkeyPatch):
    gate = Gate(monkeypatch, perfact, wait=False)
    a = add_paper(perfact.db, TITLE_A, ABSTRACT_A, arxiv_id="2303.04137")
    b = add_paper(perfact.db, LEGGED, "Legged robots on rough terrain.")
    qid, first = question_read_by_abstract(perfact, a, b)
    files = [("files", ("a.pdf", sample_pdf(), "application/pdf")),
             ("files", ("b.pdf", plain_pdf(LEGGED, FILLER), "application/pdf"))]
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        out = client.post("/api/papers/upload", files=files).json()
        assert [r["paper_id"] for r in out] == [a, b]
        assert out[0]["reanalysis"] == out[1]["reanalysis"] == [
            {"question_id": qid, "run_id": out[0]["reanalysis"][0]["run_id"], "queued": False}]
        assert len(runs(perfact, qid)) == 2 and len(gate.started) <= 1


def test_traer_pdf_abierto_reanaliza_y_lo_dice(perfact: Perfact, web: FakeWeb, monkeypatch: pytest.MonkeyPatch):
    Gate(monkeypatch, perfact, wait=False)
    pid = add_paper(perfact.db, TITLE_A, ABSTRACT_A, arxiv_id="2303.04137")
    qid, first = question_read_by_abstract(perfact, pid)
    web.files["https://arxiv.org/pdf/2303.04137"] = sample_pdf()
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        out = client.post(f"/api/papers/{pid}/fetch-open").json()
        [started] = out["reanalysis"]
        assert started["question_id"] == qid and started["queued"] is False
        assert runs(perfact, qid)[-1]["id"] == started["run_id"]
        # Repetir el mismo PDF no cambia nada: no hay texto nuevo, no se reanaliza.
        again = client.post("/api/papers/upload", files=[("files", ("a.pdf", sample_pdf(), "application/pdf"))]).json()
        assert again[0]["matched"] == "duplicate" and again[0]["reanalysis"] == []
