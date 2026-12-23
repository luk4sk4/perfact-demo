"""Los papers tuyos: los que añades a la lista y los que traes a texto completo mientras reúnes.

Reproduce lo que pasaba en la prueba real (13 papers leídos, y ni el del PDF traído ni el añadido
aparecían en la respuesta sin que nada lo explicara) y comprueba cada causa por separado:
- un hallazgo comprobado de un paper tuyo con relevancia baja no llegaba nunca al redactor;
- con muchos hallazgos de otros papers, el tope de 30 dejaba fuera los tuyos;
- un paper añadido sin abstract fallaba al leerse y desaparecía (solo sumaba en «no se pudieron leer»);
- OpenAlex no trae el abstract de muchos papers y no se buscaba en arXiv;
- y, sobre todo, nada decía qué había pasado con cada paper tuyo.
"""

from __future__ import annotations

import json
from typing import Any

from conftest import (
    QUESTION,
    TITLE_A,
    Call,
    FakeClaude,
    FakeWeb,
    evidence_items,
    oa_work,
    sample_pdf,
    scenario_handlers,
    scenario_read,
    scenario_works,
)
from fastapi.testclient import TestClient

from perfact.analysis import WRITER_MAX, writer_evidence
from perfact.app import create_app
from perfact.core import Perfact

EXTRA = "Steering Diffusion Policies with Latent Reinforcement Learning"
EXTRA_ABSTRACT = ("We steer a pretrained diffusion policy with reinforcement learning in its latent noise space. "
                  "On real manipulation tasks the steered diffusion policy outperforms the behavior cloning policy "
                  "it starts from within a few thousand steps.")
EXTRA_QUOTE = "the steered diffusion policy outperforms the behavior cloning policy it starts from"
EXTRA_CLAIM = "La diffusion policy ajustada supera a la política de behavior cloning de la que parte."
NOTE = "Ajusta una diffusion policy con RL; la compara con su punto de partida de behavior cloning."
BARE = "A Closed Paper Without Abstract"


def setup(web: FakeWeb, claude: FakeClaude, *, extra_relevance: int = 2, cite_extra: bool = True) -> None:
    web.works = scenario_works()
    web.known["W300"] = oa_work("W300", EXTRA, EXTRA_ABSTRACT, doi="10.5555/steer.2025")
    web.known["W301"] = oa_work("W301", BARE, None, doi="10.5555/closed.2024")
    for purpose, handler in scenario_handlers().items():
        claude.on(purpose, handler)

    def read(call: Call) -> dict[str, Any]:
        if call.paper == EXTRA:
            # Lo que contestó el lector en la prueba real para un paper así: relevancia baja.
            return {"relevance": extra_relevance, "note": NOTE,
                    "findings": [{"claim": EXTRA_CLAIM, "quote": EXTRA_QUOTE, "passage": "P1"}],
                    "stance": "unclear", "stance_quote": "", "stance_passage": "",
                    "study": {"type": "real_robot_experiment", "real_robot": "yes", "baselines": "yes",
                              "trials_reported": "unclear", "code_available": "unclear", "setup_quote": ""},
                    "missing": {"importance": 1, "what": ""}}
        out = scenario_read(call)
        out.setdefault("note", "Trata de locomoción con patas; no habla de manipulación.")
        return out

    write = claude.handlers["write"]

    def write_citing(call: Call) -> dict[str, Any]:
        out = write(call)
        mine = [e["id"] for e in evidence_items(call.prompt) if "student's paper" in e["tag"]]
        if cite_extra and mine:
            out["sentences"].insert(1, {"text": "Un ajuste con RL de la diffusion policy supera al behavior cloning "
                                                "del que parte.", "evidence": mine})
        return out

    claude.on("read", read).on("write", write_citing)


def collect(client: TestClient, perfact: Perfact) -> int:
    started = client.post("/api/questions", json={"text": QUESTION}).json()
    _wait(perfact, started["run_id"])
    return started["question_id"]


def _wait(perfact: Perfact, run_id: int) -> dict[str, Any]:
    import time
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        row = perfact.db.one("SELECT * FROM runs WHERE id=?", (run_id,))
        if row["status"] != "running":
            return dict(row)
        time.sleep(0.01)
    raise AssertionError("no terminó")


def finish(client: TestClient, perfact: Perfact, qid: int) -> dict[str, Any]:
    rid = client.post(f"/api/questions/{qid}/start").json()["run_id"]
    row = _wait(perfact, rid)
    assert row["status"] == "done", row["error"]
    return json.loads(row["result"])


def pid_of(perfact: Perfact, title: str) -> int:
    return perfact.db.val("SELECT id FROM papers WHERE title=?", (title,))


def test_un_paper_anadido_con_relevancia_baja_llega_al_redactor_y_se_cita(perfact: Perfact, web: FakeWeb,
                                                                          claude: FakeClaude):
    setup(web, claude, extra_relevance=2)
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        qid = collect(client, perfact)
        added = client.post(f"/api/questions/{qid}/papers", json={"identifier": "10.5555/steer.2025"}).json()
        payload = client.get(f"/api/questions/{qid}").json()
        assert payload["run"]["collect"]["mine"] == {str(added["id"]): ["added"]}
        result = finish(client, perfact, qid)

    prompt = claude.last("write").prompt
    # Antes: relevancia 2 < 3, y el hallazgo comprobado no llegaba nunca al redactor.
    assert EXTRA_CLAIM in prompt and "student's paper" in prompt
    assert prompt.count("student's paper") == 1  # solo el suyo va marcado
    mine = result["mine"]
    assert [m["paper_id"] for m in mine] == [added["id"]]
    assert mine[0]["status"] == "cited" and mine[0]["why"] == ["added"]
    assert mine[0]["sentences"] == [1] and mine[0]["unused"] == [] and mine[0]["note"] == NOTE
    assert next(s for s in result["sources"] if s["paper_id"] == added["id"])["note"] == NOTE


def test_si_el_redactor_no_lo_usa_se_ensenan_sus_hallazgos(perfact: Perfact, web: FakeWeb, claude: FakeClaude):
    setup(web, claude, cite_extra=False)
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        qid = collect(client, perfact)
        added = client.post(f"/api/questions/{qid}/papers", json={"identifier": "10.5555/steer.2025"}).json()
        result = finish(client, perfact, qid)
    [m] = result["mine"]
    assert m["status"] == "unused" and m["sentences"] == []
    assert [result["evidence"][e]["claim"] for e in m["unused"]] == [EXTRA_CLAIM]
    assert result["evidence"][m["unused"][0]]["paper_id"] == added["id"]


def test_sin_nada_que_ver_con_la_pregunta_lo_dice_con_el_motivo(perfact: Perfact, web: FakeWeb, claude: FakeClaude):
    setup(web, claude)
    web.known["W302"] = oa_work("W302", "Legged Robots on Ice", "A quadruped walks on ice with a learned gait.",
                                doi="10.5555/ice.2024")
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        qid = collect(client, perfact)
        client.post(f"/api/questions/{qid}/papers", json={"identifier": "10.5555/ice.2024"})
        result = finish(client, perfact, qid)
    [m] = result["mine"]
    assert m["status"] == "nothing" and m["unused"] == []
    assert m["note"] == "Trata de locomoción con patas; no habla de manipulación."


def test_un_paper_anadido_sin_texto_no_desaparece(perfact: Perfact, web: FakeWeb, claude: FakeClaude):
    setup(web, claude)
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        qid = collect(client, perfact)
        bare = client.post(f"/api/questions/{qid}/papers", json={"identifier": "10.5555/closed.2024"}).json()
        assert not bare["abstract"]
        result = finish(client, perfact, qid)
    assert BARE not in {c.paper for c in claude.log if c.purpose == "read"}
    assert bare["id"] not in {s["paper_id"] for s in result["sources"]}
    # Antes solo sumaba 1 en «no se pudieron leer», sin decir cuál ni por qué.
    assert result["unread"] == [{"paper_id": bare["id"], "reason": "no_text"}]
    [m] = result["mine"]
    assert m == {"paper_id": bare["id"], "why": ["added"], "status": "unread", "reason": "no_text",
                 "sentences": [], "unused": [], "note": ""}


def test_el_abstract_que_openalex_no_trae_sale_de_arxiv(perfact: Perfact, web: FakeWeb, claude: FakeClaude):
    setup(web, claude)
    web.known["W303"] = oa_work("W303", "Action Chunking with Transformers", None, doi="10.15607/rss.2023.xix.016",
                                arxiv="2304.13705")
    web.arxiv.append({"id": "2304.13705", "title": "Learning Fine-Grained Bimanual Manipulation",
                      "summary": "We learn bimanual manipulation from demonstrations with action chunking."})
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        qid = collect(client, perfact)
        added = client.post(f"/api/questions/{qid}/papers", json={"identifier": "10.48550/arXiv.2304.13705"}).json()
    assert added["abstract"] == "We learn bimanual manipulation from demonstrations with action chunking."
    assert added["doi"] == "10.15607/rss.2023.xix.016"


def test_el_pdf_traido_mientras_reunes_cuenta_como_tuyo_y_sobrevive_al_reanalisis(perfact: Perfact, web: FakeWeb,
                                                                                 claude: FakeClaude):
    setup(web, claude)
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        qid = collect(client, perfact)
        a = pid_of(perfact, TITLE_A)
        files = [("files", ("a.pdf", sample_pdf(), "application/pdf"))]
        out = client.post("/api/papers/upload", files=files, data={"question_id": str(qid)}).json()
        assert out[0]["paper_id"] == a and out[0]["added_to_question"] is False
        assert perfact.analyzer.mine(qid) == {a: ["fulltext"]}
        result = finish(client, perfact, qid)
        [m] = result["mine"]
        assert m["paper_id"] == a and m["why"] == ["fulltext"] and m["status"] == "cited"
        cited = [result["evidence"][e] for i in m["sentences"] for e in result["answer"][i]["evidence"]]
        assert any(e["source"] == "fulltext" and e["page"] == 2 for e in cited)  # la frase del UR5, en su página

        # Reanalizar: lo tuyo sigue siendo tuyo.
        rid = client.post(f"/api/questions/{qid}/reanalyze", json={}).json()["run_id"]
        again = json.loads(_wait(perfact, rid)["result"])
        assert [x["paper_id"] for x in again["mine"]] == [a]


def test_quitar_de_la_lista_lo_deja_de_contar_como_tuyo(perfact: Perfact, web: FakeWeb, claude: FakeClaude):
    setup(web, claude)
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        qid = collect(client, perfact)
        added = client.post(f"/api/questions/{qid}/papers", json={"identifier": "10.5555/steer.2025"}).json()
        client.delete(f"/api/questions/{qid}/papers/{added['id']}")
        assert perfact.analyzer.mine(qid) == {}
        assert finish(client, perfact, qid)["mine"] == []


def test_traer_el_abierto_tambien_cuenta(perfact: Perfact, web: FakeWeb, claude: FakeClaude):
    setup(web, claude)
    web.files["https://arxiv.org/pdf/2303.04137"] = sample_pdf()
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        qid = collect(client, perfact)
        a = pid_of(perfact, TITLE_A)
        assert client.post(f"/api/papers/{a}/fetch-open").json()["new_fulltext"] is True
        assert perfact.analyzer.mine(qid) == {a: ["fulltext"]}
        assert client.get(f"/api/questions/{qid}").json()["run"]["collect"]["mine"] == {str(a): ["fulltext"]}


def test_el_tope_del_redactor_no_deja_fuera_lo_tuyo():
    sources, evidence = [], {}
    for pid in range(1, 9):  # 8 papers muy relevantes con 5 hallazgos cada uno: 40 > 30
        ids = []
        for k in range(5):
            eid = f"E{len(evidence) + 1}"
            evidence[eid] = {"id": eid, "paper_id": pid, "claim": f"c{pid}.{k}", "quote": "q", "source": "abstract"}
            ids.append(eid)
        sources.append({"paper_id": pid, "relevance": 9, "findings": ids})
    evidence["E99"] = {"id": "E99", "paper_id": 50, "claim": "tuyo", "quote": "q", "source": "fulltext"}
    sources.append({"paper_id": 50, "relevance": 4, "findings": ["E99"]})

    assert "E99" not in {e["id"] for e in writer_evidence(sources, evidence, set())}  # lo que pasaba
    picked = writer_evidence(sources, evidence, {50})
    assert "E99" in {e["id"] for e in picked} and len(picked) == WRITER_MAX
    assert picked[-1]["id"] == "E99"  # el orden sigue siendo el de relevancia: no se adelanta
