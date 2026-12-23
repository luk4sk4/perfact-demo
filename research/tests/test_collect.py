"""Reunir los papers antes de analizar: Perfact planea y busca, se para y espera a que pulses «Hecho».

Se prueba con el escenario común (Claude, OpenAlex y PDFs de mentira): cuántas llamadas se hacen
antes y después de «Hecho», que lo subido mientras se espera no lanza ningún análisis y que la
espera sobrevive a cerrar PERFACT.
"""

from __future__ import annotations

import json
import time
from typing import Any

from conftest import (
    FILLER,
    QUESTION,
    TITLE_A,
    FakeClaude,
    FakeWeb,
    oa_work,
    plain_pdf,
    sample_pdf,
    scenario_handlers,
    scenario_works,
    wait_run,
)
from fastapi.testclient import TestClient

from perfact.app import create_app
from perfact.core import Perfact
from perfact.llm import LLMError

LEGGED = "A Controller for Legged Robots on Rough Terrain"


def setup(web: FakeWeb, claude: FakeClaude) -> None:
    web.works = scenario_works()
    for purpose, handler in scenario_handlers().items():
        claude.on(purpose, handler)


def runs(perfact: Perfact, qid: int) -> list[dict[str, Any]]:
    return [dict(r) for r in perfact.db.all("SELECT * FROM runs WHERE question_id=? ORDER BY id", (qid,))]


def paper_ids(perfact: Perfact, qid: int) -> list[int]:
    return json.loads(perfact.db.val("SELECT paper_ids FROM questions WHERE id=?", (qid,)))


def a_id(perfact: Perfact) -> int:
    return perfact.db.val("SELECT id FROM papers WHERE arxiv_id='2303.04137'")


def wait_status(perfact: Perfact, run_id: int, timeout: float = 20.0) -> dict[str, Any]:
    """Como `wait_run`, para los tests síncronos: el análisis corre en el bucle del TestClient."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        row = perfact.db.one("SELECT * FROM runs WHERE id=?", (run_id,))
        if row["status"] != "running":
            return dict(row)
        time.sleep(0.01)
    raise AssertionError(f"el análisis {run_id} no terminó en {timeout} s")


async def test_se_para_antes_de_leer_y_no_hace_llamadas_por_paper(perfact: Perfact, web: FakeWeb, claude: FakeClaude):
    setup(web, claude)
    started = perfact.analyzer.ask(QUESTION, collect=True)
    row = await wait_run(perfact.db, started["run_id"])
    assert row["status"] == "collecting" and json.loads(row["stage"]) == {"stage": "collect"}
    assert dict(claude.calls) == {"plan": 1}  # ni una lectura: todavía no hay nada que leer
    ids = paper_ids(perfact, started["question_id"])
    found = json.loads(perfact.db.val("SELECT found FROM questions WHERE id=?", (started["question_id"],)))
    assert ids and set(found["scores"]) == {str(i) for i in ids}
    assert [found["scores"][str(i)] for i in ids] == sorted(found["scores"].values(), reverse=True)
    assert found["report"]["openalex"] > 0


async def test_hecho_lee_con_los_textos_de_ahora_sin_repetir_plan_ni_busqueda(perfact: Perfact, web: FakeWeb,
                                                                               claude: FakeClaude):
    setup(web, claude)
    started = perfact.analyzer.ask(QUESTION, collect=True)
    qid = started["question_id"]
    await wait_run(perfact.db, started["run_id"])
    searches = web.hits("api.openalex.org")
    pid = a_id(perfact)
    uploaded = await perfact.library.ingest(sample_pdf(), origin="upload")
    assert uploaded["paper_id"] == pid and uploaded["affected"] == []  # nada que re-analizar todavía

    again = perfact.analyzer.start(qid)
    assert again["run_id"] == started["run_id"]  # el mismo análisis sigue, no se crea otro
    row = await wait_run(perfact.db, again["run_id"])
    assert row["status"] == "done" and len(runs(perfact, qid)) == 1
    assert claude.calls["plan"] == 1 and web.hits("api.openalex.org") == searches
    assert claude.calls["read"] == len(paper_ids(perfact, qid))
    read_a = next(c for c in claude.log if c.purpose == "read" and c.paper == TITLE_A)
    assert read_a.fulltext
    result = json.loads(row["result"])
    assert next(s for s in result["sources"] if s["paper_id"] == pid)["source"] == "fulltext"
    assert result["searched"]["openalex"] > 0  # el informe de la búsqueda se guardó al reunir
    assert perfact.db.val("SELECT collect FROM questions WHERE id=?", (qid,)) == 2


async def test_la_espera_sobrevive_a_cerrar_perfact(perfact: Perfact, web: FakeWeb, claude: FakeClaude):
    setup(web, claude)
    started = perfact.analyzer.ask(QUESTION, collect=True)
    await wait_run(perfact.db, started["run_id"])
    perfact.analyzer.recover()
    assert runs(perfact, started["question_id"])[0]["status"] == "collecting"


async def test_si_falla_al_planear_reintentar_vuelve_a_esperar_los_papers(perfact: Perfact, web: FakeWeb,
                                                                         claude: FakeClaude):
    setup(web, claude)
    plan = claude.handlers["plan"]

    def down(call: Any) -> dict[str, Any]:
        raise LLMError("Claude no responde.")

    claude.on("plan", down)
    started = perfact.analyzer.ask(QUESTION, collect=True)
    assert (await wait_run(perfact.db, started["run_id"]))["status"] == "error"
    claude.on("plan", plan)
    retry = perfact.analyzer.reanalyze(started["question_id"])
    assert (await wait_run(perfact.db, retry["run_id"]))["status"] == "collecting"
    assert claude.calls["read"] == 0


async def test_un_texto_que_llega_mientras_espera_no_lanza_un_reanalisis(perfact: Perfact, web: FakeWeb,
                                                                        claude: FakeClaude):
    setup(web, claude)
    started = perfact.analyzer.ask(QUESTION, collect=True)
    await wait_run(perfact.db, started["run_id"])
    assert perfact.analyzer.refresh([started["question_id"]]) == []
    assert len(runs(perfact, started["question_id"])) == 1 and claude.calls["read"] == 0


async def test_sin_reunir_sigue_del_tiron(perfact: Perfact, web: FakeWeb, claude: FakeClaude):
    setup(web, claude)
    started = perfact.analyzer.ask(QUESTION)
    row = await wait_run(perfact.db, started["run_id"])
    assert row["status"] == "done" and claude.calls["read"] > 0
    assert perfact.db.val("SELECT collect FROM questions WHERE id=?", (started["question_id"],)) == 0


# --- desde la API ---------------------------------------------------------------------------------


def test_api_reunir_anadir_quitar_subir_y_hecho(perfact: Perfact, web: FakeWeb, claude: FakeClaude):
    setup(web, claude)
    web.known["W200"] = oa_work("W200", "Sim-to-real Transfer for Diffusion Policies",
                                "Diffusion policies trained in simulation transfer to a real robot arm.",
                                doi="10.1234/extra.2024")
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        started = client.post("/api/questions", json={"text": QUESTION, "mode": "auto"}).json()  # por defecto, reunir
        qid = started["question_id"]
        wait_status(perfact, started["run_id"])
        listed = client.get("/api/questions").json()[0]
        assert listed["status"] == "collecting" and listed["papers"] == len(paper_ids(perfact, qid))

        q = client.get(f"/api/questions/{qid}").json()
        assert q["collect"] == "waiting" and q["run"]["status"] == "collecting" and q["run"]["result"] is None
        assert q["run"]["collect"]["paper_ids"] == paper_ids(perfact, qid)
        assert all(str(p) in q["run"]["papers"] for p in q["run"]["collect"]["paper_ids"])

        # Añadir por DOI y quitar uno que no interesa.
        extra = client.post(f"/api/questions/{qid}/papers", json={"identifier": "https://doi.org/10.1234/extra.2024"})
        assert extra.status_code == 200 and paper_ids(perfact, qid)[-1] == extra.json()["id"]
        assert extra.json()["added_to_question"] is True
        twice = client.post(f"/api/questions/{qid}/papers", json={"identifier": "10.1234/extra.2024"}).json()
        assert twice["added_to_question"] is False and paper_ids(perfact, qid).count(twice["id"]) == 1
        unwanted = next(p for p in paper_ids(perfact, qid) if p != a_id(perfact))
        assert client.delete(f"/api/questions/{qid}/papers/{unwanted}").json() == {"ok": True}
        assert unwanted not in paper_ids(perfact, qid)

        # Subir el PDF de uno de la lista y otro que no estaba: entra en la lista. Ningún re-análisis.
        files = [("files", ("a.pdf", sample_pdf(), "application/pdf")),
                 ("files", ("b.pdf", plain_pdf(LEGGED, FILLER), "application/pdf"))]
        out = client.post("/api/papers/upload", files=files, data={"question_id": str(qid)}).json()
        assert [r["reanalysis"] for r in out] == [[], []]
        assert [r["added_to_question"] for r in out] == [False, True]  # A ya estaba en la lista
        assert out[1]["paper_id"] in paper_ids(perfact, qid) and len(runs(perfact, qid)) == 1
        assert claude.calls["read"] == 0

        done = client.post(f"/api/questions/{qid}/start").json()
        assert done["run_id"] == started["run_id"]
        row = wait_status(perfact, done["run_id"])
        assert row["status"] == "done"
        read = {c.paper for c in claude.log if c.purpose == "read"}
        assert LEGGED in read and "Sim-to-real Transfer for Diffusion Policies" in read

        # Hecho el análisis, la lista ya no se toca así (y «Hecho» otra vez no hace nada nuevo).
        assert client.post(f"/api/questions/{qid}/papers", json={"paper_id": 1}).status_code == 422
        assert client.post(f"/api/questions/{qid}/start").status_code == 422
        assert client.get(f"/api/questions/{qid}").json()["collect"] == "done"


def test_api_sin_reunir(perfact: Perfact, web: FakeWeb, claude: FakeClaude):
    setup(web, claude)
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        started = client.post("/api/questions", json={"text": QUESTION, "collect": False}).json()
        assert wait_status(perfact, started["run_id"])["status"] == "done"
        assert client.get(f"/api/questions/{started['question_id']}").json()["collect"] is None
