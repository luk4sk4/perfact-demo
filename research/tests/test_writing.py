"""writing: tesis y afirmaciones de un texto, con evidencia a favor y en contra y la cita propuesta."""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

import pytest
from conftest import (
    QUOTE_A,
    QUOTE_B,
    TITLE_A,
    TITLE_B,
    TITLE_C,
    Call,
    FakeClaude,
    FakeWeb,
    add_paper,
    sample_pdf,
    scenario_works,
)
from fastapi.testclient import TestClient

from perfact import papers
from perfact.app import create_app
from perfact.core import Perfact
from perfact.llm import LLMError
from perfact.writing import apa, ieee, intext, mark_outdated, missing, propose, split_sentences, status, tidy_quote

THESIS = "La diffusion policy es hoy la mejor forma de aprender manipulación por imitación."
S_MEJORA = "Frente a behavior cloning, sube la tasa de éxito media en tareas de manipulación."
S_TIEMPO = "Además, entrena en la mitad de tiempo que cualquier alternativa."
S_OPINION = "Me parece un tema apasionante."
TEXT = f"{THESIS} {S_MEJORA} {S_TIEMPO}\n\n{S_OPINION}"

EN_MEJORA = "Diffusion policy improves the average manipulation success rate over behavior cloning."
EN_TIEMPO = "Diffusion policy trains in half the time of any alternative."
S_TIEMPO_BC = "Además, entrena en la mitad de tiempo que behavior cloning."
EN_TIEMPO_BC = "Diffusion policy trains in half the time of behavior cloning."


def sentence_no(prompt: str, sentence: str) -> int:
    for line in prompt.splitlines():
        if line.endswith(sentence):
            return int(line[2:line.index("]")])
    return 0


def extract(call: Call) -> dict[str, Any]:
    claims = [{"sentence": n, "english": en, "group": 1}
              for s, en in ((S_MEJORA, EN_MEJORA), (S_TIEMPO, EN_TIEMPO), (S_TIEMPO_BC, EN_TIEMPO_BC))
              if (n := sentence_no(call.prompt, s))]
    claims.append({"sentence": sentence_no(call.prompt, S_OPINION) or 99, "english": "", "group": 1})  # sin texto: fuera
    claims.append({"sentence": sentence_no(call.prompt, THESIS), "english": "Thesis again.", "group": 1})  # ya es la tesis
    return {"language": "es", "thesis": THESIS, "thesis_sentence": sentence_no(call.prompt, THESIS),
            "thesis_english": "Diffusion policy is the best way to learn manipulation by imitation.",
            "claims": claims, "groups": [{"id": 1, "english_question": "Does diffusion policy beat behavior cloning?",
                                          "queries": ["diffusion policy behavior cloning manipulation"]}],
            "thesis_group": 1}


def statement(prompt: str, english: str) -> str:
    for line in prompt.splitlines():
        if line.endswith(english):
            return line[1:line.index("]")]
    return ""


def read(call: Call) -> dict[str, Any]:
    paper = call.prompt.split("PAPER: ", 1)[1].split(" — ", 1)[0]
    mejora = statement(call.prompt, EN_MEJORA)
    tiempo = statement(call.prompt, EN_TIEMPO) or statement(call.prompt, EN_TIEMPO_BC)
    items = []
    if paper == TITLE_A and mejora:
        items.append({"claim": mejora, "stance": "supports", "quote": QUOTE_A, "passage": "P1", "note": "Sube un 46,9 %."})
    if paper == TITLE_A and tiempo:  # cita inventada: el código la descarta
        items.append({"claim": tiempo, "stance": "supports", "quote": "training time is reduced by half compared with "
                      "every baseline", "passage": "P1", "note": "Entrena en la mitad."})
    if paper == TITLE_B and mejora:
        items.append({"claim": mejora, "stance": "contradicts", "quote": QUOTE_B, "passage": "P1", "note": "Igualan."})
    if paper == TITLE_C and mejora:  # el comprobador dice que no tiene que ver
        items.append({"claim": mejora, "stance": "supports", "quote": "evaluation protocols differ widely",
                      "passage": "P1", "note": "Protocolos distintos."})
    return {"relevance": 8 if items else 1, "items": items}


async def test_check_goes_in_batches(perfact: Perfact, claude: FakeClaude):
    """Cada tanda numera desde 1, y si una falla solo esa queda sin comprobar."""
    sizes: list[int] = []

    def verdicts(call: Call) -> dict[str, Any]:
        blocks = call.prompt.split("\n\n")
        sizes.append(len(blocks))
        if "cita 45." in call.prompt:
            raise LLMError("sin respuesta")
        return {"verdicts": [{"n": n, "verdict": "unrelated" if "cita 21." in b else "nuances"}
                             for n, b in enumerate(blocks, start=1)]}

    claude.on("writing_check", verdicts)
    items = [{"claim_id": "a", "quote": f"cita {i}.", "stance": "supports"} for i in range(50)]
    stats = {"calls_new": 0, "calls_reused": 0}
    kept = await perfact.writing._check(items, {"a": {"english": "x"}}, stats)
    assert sorted(sizes) == [10, 20, 20]
    assert [i["quote"] for i in kept] == [f"cita {i}." for i in range(50) if i != 21]
    assert [i.get("checked", False) for i in kept] == [True] * 39 + [False] * 10
    assert await perfact.writing._check([], {}, stats) == []


def check(call: Call) -> dict[str, Any]:
    verdicts = []
    for n, block in enumerate(call.prompt.split("\n\n"), start=1):
        verdicts.append({"n": n, "verdict": "unrelated" if "protocols differ" in block else
                         "contradicts" if "7 of 9" in block else "supports"})
    return {"verdicts": verdicts}


@pytest.fixture
def setup(perfact: Perfact, web: FakeWeb, claude: FakeClaude) -> Perfact:
    web.works = scenario_works()
    claude.on("writing_extract", extract).on("writing_read", read).on("writing_check", check)
    return perfact


async def finish(perfact: Perfact, run_id: int, timeout: float = 20.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        out = perfact.writing.get(run_id)
        if out["status"] != "running":
            return out
        await asyncio.sleep(0.01)
    raise AssertionError("el análisis del texto no terminó")


# --- frases ---------------------------------------------------------------------------------------


def test_parte_en_frases_sin_cortar_abreviaturas_ni_decimales():
    text = "Chi et al. (2023) lo miden. Sube un 46.9 % de media, e.g. en UR5! ¿Y en simulación? Sí.\nOtra línea sin punto"
    parts = split_sentences(text)
    assert [p["text"] for p in parts] == ["Chi et al. (2023) lo miden.", "Sube un 46.9 % de media, e.g. en UR5!",
                                          "¿Y en simulación?", "Sí.", "Otra línea sin punto"]
    assert all(text[p["start"]:p["end"]] == p["text"] for p in parts)


def test_citas_en_formato_apa():
    chi = {"authors": ["Cheng Chi", "Siyuan Feng", "Yilun Du"], "year": 2023, "title": "Diffusion Policy",
           "venue": "RSS", "doi": "10.1/x"}
    two = {"authors": ["Pete Florence", "Corey Lynch"], "year": 2022, "title": "BC"}
    assert intext([chi, two], "es") == "(Chi et al., 2023; Florence y Lynch, 2022)"
    assert intext([two], "en") == "(Florence & Lynch, 2022)"
    assert intext([{"authors": ["Ana Wolf"], "year": None}], "es") == "(Wolf, s. f.)"
    # Sin autores: el principio del título, como pide APA, en vez de «Anónimo».
    assert intext([{"authors": [], "year": None, "title": "LFP/NMC composite cathodes for high-rate discharge"}],
                  "es") == "(“LFP/NMC composite cathodes for”, s. f.)"
    assert intext([{"authors": [], "year": 2018, "title": "Transforming Our World: The 2030 Agenda"}],
                  "en") == "(“Transforming Our World”, 2018)"
    assert apa(chi) == "Chi, C., Feng, S., & Du, Y. (2023). Diffusion Policy. RSS. https://doi.org/10.1/x"


# --- el análisis ------------------------------------------------------------------------------------


async def test_tesis_y_afirmaciones_con_evidencia_a_favor_y_en_contra(setup: Perfact, claude: FakeClaude):
    started = setup.writing.analyze(TEXT)
    out = await finish(setup, started["run_id"])
    assert out["status"] == "done", out["error"]
    r = out["result"]

    thesis = r["thesis"]
    assert thesis["text"] == THESIS and TEXT[thesis["start"]:thesis["end"]] == THESIS
    assert [c["text"] for c in r["claims"]] == [S_MEJORA, S_TIEMPO]  # la opinión no es una afirmación
    mejora, tiempo = r["claims"]
    assert TEXT[mejora["start"]:mejora["end"]] == S_MEJORA

    # A favor y en contra, cada una con su cita literal (del abstract: no hay PDF).
    stances = {(r["papers"][str(e["paper_id"])]["title"], e["stance"]) for e in mejora["evidence"]}
    assert stances == {(TITLE_A, "supports"), (TITLE_B, "contradicts")}
    assert all(e["source"] == "abstract" and e["page"] is None and e["checked"] for e in mejora["evidence"])
    assert {e["quote"] for e in mejora["evidence"]} == {QUOTE_A, QUOTE_B}
    assert mejora["status"] == "contested"
    assert mejora["citation"]["text"] == "(Chi et al., 2023)"

    # La cita inventada se descarta: la frase se queda sin apoyo y sin cita propuesta.
    assert tiempo["evidence"] == [] and tiempo["status"] == "none" and tiempo["citation"] is None
    card = r["papers"][str(mejora["citation"]["paper_ids"][0])]
    assert card["reference"].startswith("Chi, C., Feng, S., & Du, Y. (2023). Diffusion Policy for Visuomotor")

    # Una llamada para extraer, una lectura por paper del tema y una comprobación.
    assert claude.calls["writing_extract"] == 1 and claude.calls["writing_check"] == 1
    assert claude.calls["writing_read"] == out["stats"]["papers_read"] <= 5
    assert out["stats"]["quotes_discarded"] == 1 and out["stats"]["claims_searched"] == 3


async def test_mismo_texto_no_vuelve_a_gastar(setup: Perfact, claude: FakeClaude):
    first = setup.writing.analyze(TEXT)
    await finish(setup, first["run_id"])
    again = setup.writing.analyze(TEXT)
    assert again == {"run_id": first["run_id"], "reused": True}
    assert claude.calls["writing_extract"] == 1


async def test_al_editar_solo_se_paga_la_frase_cambiada(setup: Perfact, claude: FakeClaude):
    await finish(setup, setup.writing.analyze(TEXT)["run_id"])
    reads = claude.calls["writing_read"]

    edited = TEXT.replace(S_TIEMPO, S_TIEMPO_BC)
    out = await finish(setup, setup.writing.analyze(edited)["run_id"])
    assert out["status"] == "done"
    assert claude.calls["writing_extract"] == 2  # el texto cambió: se vuelve a leer entero
    assert out["stats"]["claims_reused"] == 2 and out["stats"]["claims_searched"] == 1  # tesis y la primera, de caché
    assert claude.calls["writing_read"] > reads  # solo con la frase nueva
    reread = [c for c in claude.log[-(claude.calls["writing_read"] - reads) - 2:] if c.purpose == "writing_read"]
    assert all(EN_MEJORA not in c.prompt for c in reread)
    mejora = out["result"]["claims"][0]
    assert mejora["reused"] and mejora["citation"]["text"] == "(Chi et al., 2023)"


async def test_texto_demasiado_corto(setup: Perfact):
    with pytest.raises(ValueError):
        setup.writing.analyze("Corto.")


# --- la API desde el editor ------------------------------------------------------------------------


def test_sin_cors_y_solo_desde_este_ordenador(perfact: Perfact):
    """La web llega por el servidor de Node (mismo origen): ya no hace falta CORS para nadie."""
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        ok = client.get("/api/writing/status", headers={"Origin": "http://localhost:5173"})
        assert ok.status_code == 200 and ok.json()["max_claims"] == 8
        assert "access-control-allow-origin" not in ok.headers
        assert client.get("/api/writing/status", headers={"Origin": "https://perfact.example"}).status_code == 403


async def test_api_de_extremo_a_extremo_y_referencias(setup: Perfact):
    with TestClient(create_app(setup), base_url="http://127.0.0.1:8471") as client:
        started = client.post("/api/writing/analyze", json={"text": TEXT}).json()
        for _ in range(500):
            run = client.get(f"/api/writing/runs/{started['run_id']}").json()
            if run["status"] != "running":
                break
            await asyncio.sleep(0.01)
        assert run["status"] == "done"
        pid = run["result"]["claims"][0]["citation"]["paper_ids"][0]
        assert run["result"]["papers"][str(pid)]["links"]["direct"] == "https://arxiv.org/abs/2303.04137"

        bib = client.post("/api/writing/references", json={"paper_ids": [pid], "format": "bibtex"}).text
        assert bib.startswith("@misc{chi2023diffusion,") and "eprint = {2303.04137}" in bib
        ref = client.post("/api/writing/references", json={"paper_ids": [pid], "format": "apa"}).text
        assert ref.startswith("Chi, C., Feng, S., & Du, Y. (2023).")
        assert setup.db.val("SELECT in_library FROM papers WHERE id=?", (pid,)) == 1  # lo citado, a la biblioteca
        assert client.post("/api/writing/analyze", json={"text": "hola"}).status_code == 422


# --- citas honestas ---------------------------------------------------------------------------------


CHI = {"id": 1, "authors": ["Cheng Chi", "Siyuan Feng", "Yilun Du"], "year": 2023, "title": "Diffusion Policy",
       "venue": "RSS", "doi": "10.1/x"}
LEE = {"id": 2, "authors": ["Ana Lee"], "year": 2024, "title": "Against"}


def cita(pid: int, stance: str) -> dict[str, Any]:
    return {"paper_id": pid, "stance": stance, "checked": True, "source": "abstract"}


def dato(period: str, stance: str = "supports", provider: str = "Eurostat") -> dict[str, Any]:
    return {"series": f"{provider}/{period}", "provider": provider, "dataset": "Paro", "name": "Paro", "period": period,
            "value": 1.0, "url": "https://x.org", "stance": stance}


def test_con_fuentes_en_contra_se_ofrece_citar_las_dos_posturas():
    out = propose([cita(1, "supports"), cita(2, "contradicts")], {1: CHI, 2: LEE}, "es")
    assert out and out["text"] == "(Chi et al., 2023)"
    assert out["both"] == {"text": "(Chi et al., 2023; pero véase Lee, 2024)", "paper_ids": [1, 2], "data": []}
    out = propose([cita(2, "contradicts")], {2: LEE}, "en", [dato("2024")])
    assert out and out["both"]["text"] == "(Eurostat, 2024; but see Lee, 2024)" and out["both"]["data"] == ["Eurostat/2024"]
    solo = propose([cita(1, "supports")], {1: CHI}, "es")
    assert solo and "both" not in solo
    # Un paper que dice las dos cosas no sale a los dos lados de la misma cita.
    mixto = propose([cita(1, "supports"), cita(1, "contradicts")], {1: CHI}, "es")
    assert mixto and "both" not in mixto
    mixto = propose([cita(1, "supports"), cita(1, "contradicts"), cita(2, "contradicts")], {1: CHI, 2: LEE}, "es")
    assert mixto and mixto["both"]["text"] == "(Chi et al., 2023; pero véase Lee, 2024)"


def test_un_dato_viejo_no_decide_una_frase_sobre_hoy():
    viejo, nuevo = dato("2024"), dato("2026-Q3", "contradicts", "INE")
    mark_outdated([viejo, nuevo])
    assert viejo["outdated"] and viejo["stance"] == "nuances" and status([], [viejo, nuevo]) == "against"
    cerca = [dato("2025"), dato("2026-Q3")]  # el dato anual del año pasado sigue valiendo
    mark_outdated(cerca)
    assert not any("outdated" in d for d in cerca)
    # Entre los que apoyan se cita el más reciente, no el primero.
    out = propose([], {}, "es", [dato("2022"), dato("2025", provider="INE")])
    assert out and out["text"] == "(INE, 2025)"


def test_avisa_si_ninguna_fuente_contiene_la_cifra_de_la_frase():
    claim = {"specific": "170.000 empleos", "evidence": [{"specific": False}], "data": []}
    assert missing(claim) == "170.000 empleos"
    assert missing({**claim, "evidence": [{"specific": False}, {"specific": True}]}) == ""
    assert missing({**claim, "evidence": [{}]}) == ""  # sin comprobar no se acusa
    assert missing({**claim, "evidence": []}) == ""  # ya sale «sin apoyo encontrado»


def test_cita_sin_los_restos_del_pdf():
    assert tidy_quote("rises sig- nificantly in short- and long-term, says Gorj ´on; we ﬁnd") \
        == "rises significantly in short- and long-term, says Gorjón; we find"


def test_referencia_ieee():
    assert ieee(CHI) == "C. Chi, S. Feng y Y. Du, “Diffusion Policy,” RSS, 2023, doi: 10.1/x."
    assert ieee({**CHI, "authors": ["Juan José Arnadillo Pérez"], "doi": None, "url": "https://a.b"}, "en") \
        == "J. J. Arnadillo Pérez, “Diffusion Policy,” RSS, 2023. Available: https://a.b"


async def test_eurostat_directo_con_el_dato_mas_nuevo_y_dbnomics_de_respaldo() -> None:
    from perfact.data import DBnomics
    from perfact.sources import SourceError

    stat = {"label": "Unemployment by sex and age", "id": ["freq", "age", "unit", "geo", "time"], "size": [1, 2, 1, 1, 2],
            "value": {"0": 10.0, "2": 26.5, "3": 24.9},
            "dimension": {
                "freq": {"category": {"index": {"A": 0}, "label": {"A": "Annual"}}},
                "age": {"category": {"index": {"Y25-74": 0, "Y15-24": 1},
                                     "label": {"Y25-74": "From 25 to 74 years", "Y15-24": "From 15 to 24 years"}}},
                "unit": {"category": {"index": {"PC_ACT": 0}, "label": {"PC_ACT": "Percentage"}}},
                "geo": {"category": {"index": {"ES": 0}, "label": {"ES": "Spain"}}},
                "time": {"category": {"index": {"2024": 0, "2025": 1}, "label": {}}}}}
    down = False

    class Red:
        async def get(self, url: str, params: Any = None, **_: Any) -> str:
            if "ec.europa.eu" in url:
                if down:
                    raise SourceError("ec.europa.eu: HTTP 503: caído")
                return json.dumps(stat)
            if url.endswith("/search"):
                return json.dumps({"results": {"docs": []}})
            return json.dumps({"series": {"docs": [{"series_code": "X", "period": ["2024"], "value": [26.5]}]}})

    data = DBnomics(Red())  # type: ignore[arg-type]
    first, *_ = await data.candidates("youth unemployment rate", "Spain", ["Eurostat/une_rt_a"])
    assert first["id"] == "Eurostat/une_rt_a/A.Y15-24.PC_ACT.ES"  # la misma clave que usa el ranking de la UE
    assert first["observations"] == [("2024", 26.5), ("2025", 24.9)]
    down = True
    assert [c["id"] for c in await data.candidates("youth", "Spain", ["Eurostat/une_rt_a"])] == ["Eurostat/une_rt_a/X"]


# --- veredicto, texto completo y datos oficiales ------------------------------------------------------


def ev(pid: int, stance: str) -> dict[str, Any]:
    return {"paper_id": pid, "stance": stance}


def test_un_paper_en_contra_entre_varios_que_matizan_no_tumba_la_frase():
    # Seguridad de las LFP en la prueba real: uno en contra (y que también matiza), tres que matizan.
    lfp = [ev(1, "contradicts"), ev(1, "nuances"), ev(2, "nuances"), ev(3, "nuances")]
    assert status(lfp) == "nuanced"
    assert status([ev(1, "contradicts"), ev(2, "contradicts"), ev(3, "nuances")]) == "against"
    assert status([ev(1, "supports"), ev(2, "contradicts")]) == "contested"
    assert status([ev(1, "supports"), ev(2, "nuances")]) == "supported"
    assert status([]) == "none"
    # Con datos oficiales deciden ellos, aunque un paper viejo diga otra cosa.
    assert status([ev(1, "contradicts")], [{"series": "Eurostat/une_rt_a/X", "stance": "supports"}]) == "supported"
    # Un dato que solo matiza no tapa a los papers que apoyan.
    assert status([ev(1, "supports"), ev(2, "nuances")], [{"series": "ILO/X", "stance": "nuances"}]) == "supported"
    assert status([], [{"series": "ILO/X", "stance": "nuances"}]) == "nuanced"


S_PARO = "Hoy el paro juvenil en España sigue por encima del 25 %."
EN_PARO = "Youth unemployment in Spain is currently above 25%."
SERIES = "A.Y15-24.PC_ACT.T.ES"


def dbnomics(web: FakeWeb) -> None:
    web.json["/v22/search"] = {"results": {"docs": [
        {"provider_code": "Eurostat", "provider_name": "Eurostat", "code": "une_rt_a",
         "name": "Unemployment by sex and age – annual data"}]}}
    web.json["/v22/series/Eurostat/une_rt_a"] = {
        "dataset": {"provider_name": "Eurostat", "name": "Unemployment by sex and age – annual data"},
        "series": {"docs": [
        {"series_code": SERIES, "series_name": "Annual – From 15 to 24 years – Percentage – Total – Spain",
         "period": ["2022", "2023", "2024"], "value": [29.8, 28.7, 26.5]}]}}
    # El conjunto que sugiere Claude va primero; uno que no existe no rompe nada.
    web.json["/v22/series/WB/WDI"] = {"series": {"docs": []}}


async def test_cifra_contrastada_con_datos_oficiales_y_comprobada_en_codigo(perfact: Perfact, web: FakeWeb,
                                                                           claude: FakeClaude):
    dbnomics(web)
    text = f"{S_PARO} Es un problema que viene de lejos y que pide reformas."

    def extract_paro(call: Call) -> dict[str, Any]:
        return {"language": "es", "thesis": "", "thesis_sentence": 0, "thesis_english": "",
                "claims": [{"sentence": 1, "english": EN_PARO, "group": 1, "data_query": "youth unemployment rate",
                            "data_place": "Spain", "data_datasets": ["WB/WDI", "Nadie/inventado"]}],
                "groups": [{"id": 1, "english_question": "Youth unemployment in Spain", "queries": ["youth unemployment spain"]}],
                "thesis_group": 1}

    def data(call: Call) -> dict[str, Any]:
        assert "2024: 26.5" in call.prompt and SERIES in call.prompt
        sid = f"Eurostat/une_rt_a/{SERIES}"
        return {"items": [
            {"claim": "C1", "series": sid, "period": "2024", "value": 26.5, "stance": "supports", "note": "26,5 % en 2024."},
            {"claim": "C1", "series": sid, "period": "2025", "value": 25.1, "stance": "supports", "note": "Inventado."}]}

    claude.on("writing_extract", extract_paro).on("writing_read", lambda c: {"relevance": 0, "items": []})
    claude.on("writing_check", check).on("writing_data", data)
    out = await finish(perfact, perfact.writing.analyze(text)["run_id"])
    assert out["status"] == "done", out["error"]
    paro = out["result"]["claims"][0]
    assert [(d["period"], d["value"]) for d in paro["data"]] == [("2024", 26.5)]  # el dato inventado, fuera
    assert out["stats"]["data_discarded"] == 1
    assert paro["status"] == "supported"
    assert paro["citation"]["text"] == "(Eurostat, 2024)"
    assert paro["data"][0]["reference"].startswith("Eurostat. (2024). Unemployment by sex and age")
    assert paro["data"][0]["url"] == f"https://db.nomics.world/Eurostat/une_rt_a/{SERIES}"
    bib = paro["citation"]["bibtex"]  # el dato también sale en el BibTeX, como @misc con su URL
    assert bib.startswith("@misc{eurostat2024_") and "author = {{Eurostat}}" in bib
    assert f"\\url{{https://db.nomics.world/Eurostat/une_rt_a/{SERIES}}}" in bib and bib == paro["data"][0]["bibtex"]


async def test_el_mas_alto_de_la_ue_se_comprueba_con_los_27(perfact: Perfact, web: FakeWeb, claude: FakeClaude):
    dbnomics(web)
    # Eurostat, la misma serie para todos los países: Grecia por encima de España; Bosnia no cuenta (no es UE).
    others = ["AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "FI", "FR", "HR", "HU", "IE", "IT", "LT", "LU",
              "LV", "MT", "NL", "PL", "PT", "RO", "SE", "SI", "SK"]
    rows = [("EL", "27.0"), ("ES", "26.5"), ("BA", "30.2"), ("EU27_2020", "14.9")] + [(g, "10.0") for g in others]
    web.text["/eurostat/api/dissemination/sdmx/2.1/data/une_rt_a/A.Y15-24.PC_ACT.T."] = (
        "DATAFLOW,LAST UPDATE,freq,age,unit,sex,geo,TIME_PERIOD,OBS_VALUE,OBS_FLAG,CONF_STATUS\n"
        + "".join(f"ESTAT:UNE_RT_A(1.0),x,A,Y15-24,PC_ACT,T,{g},2024,{v},,\n" for g, v in rows))
    text = "España tiene el paro juvenil más alto de la UE, por encima del 25 %. Es un problema que viene de lejos."
    web.json["/wstempus/js/ES/DATOS_TABLA/65334"] = [{"COD": "EPA452436", "Nombre": "Total Nacional. Menores de 25 años.",
                                                     "Data": [{"FK_Periodo": 21, "Anyo": 2026, "Valor": 23.33}]}]

    def extract(call: Call) -> dict[str, Any]:
        return {"language": "es", "thesis": "", "thesis_sentence": 0, "thesis_english": "",
                "claims": [{"sentence": 1, "english": "Spain has the highest youth unemployment in the EU, above 25%.",
                            "group": 1, "data_query": "youth unemployment rate", "data_place": "Spain",
                            "data_datasets": ["INE/65334", "Eurostat/une_rt_a"], "data_rank": "highest"}],
                "groups": [{"id": 1, "english_question": "Youth unemployment", "queries": ["youth unemployment"]}],
                "thesis_group": 1}

    def data(call: Call) -> dict[str, Any]:
        return {"items": [  # el INE va primero: el ranking tiene que salir igual, con la serie de Eurostat
            {"claim": "C1", "series": "INE/65334/EPA452436", "period": "2026-Q3", "value": 23.33, "stance": "nuances",
             "note": "23,33 %."},
            {"claim": "C1", "series": f"Eurostat/une_rt_a/{SERIES}", "period": "2024", "value": 26.5,
             "stance": "supports", "note": "26,5 % en 2024."}]}

    claude.on("writing_extract", extract).on("writing_read", lambda c: {"relevance": 0, "items": []})
    claude.on("writing_check", check).on("writing_data", data)
    out = await finish(perfact, perfact.writing.analyze(text)["run_id"])
    assert out["status"] == "done", out["error"]
    figures = out["result"]["claims"][0]["data"]
    assert len(figures) == 3 and not any("rank" in f for f in figures[:2])
    rank = figures[2]
    assert rank["rank"] == {"position": 2, "of": 27, "order": "highest"} and rank["stance"] == "contradicts"
    assert rank["note"].startswith("España: puesto 2 de 27 en la UE en 2024 (más alto primero: Grecia 27, España 26,5")
    # La cifra cuadra pero no es la más alta: discutida, no «con apoyo».
    assert out["result"]["claims"][0]["status"] == "contested"


async def test_lee_entero_el_pdf_abierto_del_paper(setup: Perfact, web: FakeWeb):
    web.files["https://arxiv.org/pdf/2303.04137"] = sample_pdf()
    out = await finish(setup, setup.writing.analyze(TEXT)["run_id"])
    assert out["status"] == "done", out["error"]
    chi = next(p for p in out["result"]["papers"].values() if p["title"] == TITLE_A)
    assert chi["fulltext"]
    assert setup.db.val("SELECT count(*) FROM chunks WHERE paper_id=? AND kind='fulltext'", (chi["id"],)) > 0


async def test_sin_pdf_conocido_pregunta_por_el_doi(perfact: Perfact, web: FakeWeb):
    """Un paper con DOI y sin PDF conocido también se intenta leer entero; si no hay copia, sigue con el abstract."""
    perfact.library.find_pdfs = lambda doi, email: (None, ["https://repo.example.org/copia.pdf"] if doi == "10.1234/abc.1" else [])
    web.files["https://repo.example.org/copia.pdf"] = sample_pdf()
    ids = [add_paper(perfact.db, TITLE_A, "Resumen.", doi="10.1234/abc.1"), add_paper(perfact.db, "De pago", "Resumen.", doi="10.1234/cerrado.2")]
    out = await perfact.writing._open_fulltexts(0, [papers.get_many(perfact.db, ids)])
    assert [bool(p["fulltext"]) for p in out[0]] == [True, False]


def test_cifras_grandes_llegan_enteras_a_claude_y_pasan_la_comprobacion() -> None:
    from perfact.data import format_candidates, verify
    serie = {"id": "Eurostat/nama_10_gdp/A.CP_MEUR.B1GQ.ES", "provider": "Eurostat", "dataset": "GDP",
             "name": "Gross domestic product – Spain", "observations": [("2024", 1594330.0)]}
    assert "2024: 1594330" in format_candidates([serie])  # con :g salía 1.59433e+06 y Claude no podía acertar
    assert verify({"series": serie["id"], "period": "2024", "value": 1594330}, {serie["id"]: serie})


async def test_un_fallo_de_red_en_datos_oficiales_no_se_traga_como_conjunto_inexistente() -> None:
    from perfact.data import DBnomics
    from perfact.sources import SourceError

    class Red:
        async def get(self, url: str, params: Any = None, **_: Any) -> str:
            if url.endswith("/search"):
                return json.dumps({"results": {"docs": []}})
            if "Nadie" in url:
                raise SourceError("api.db.nomics.world: HTTP 404: no existe")
            raise SourceError("api.db.nomics.world: HTTP 503: caído")

    data = DBnomics(Red())  # type: ignore[arg-type]
    assert await data.candidates("gdp", "Spain", ["Nadie/inventado"]) == []
    with pytest.raises(SourceError, match="503"):
        await data.candidates("gdp", "Spain", ["Eurostat/nama_10_gdp"])


async def test_tablas_del_ine_aunque_dbnomics_este_caido() -> None:
    from perfact.data import DBnomics, verify
    from perfact.sources import SourceError

    table = [{"COD": "EPA452436", "Nombre": "Tasa de paro de la población. Ambos sexos. Total Nacional. Menores de 25 años. ",
              "Data": [{"FK_Periodo": 21, "Anyo": 2026, "Valor": 23.33}, {"FK_Periodo": 20, "Anyo": 2026, "Valor": 23.77},
                       {"FK_Periodo": 22, "Anyo": 2025, "Valor": None, "Secreto": True}]},
             {"COD": "EPA1", "Nombre": "Tasa de paro de la población. Ambos sexos. Andalucía. Total. ",
              "Data": [{"FK_Periodo": 21, "Anyo": 2026, "Valor": 15.1}]}]
    asked: list[str] = []

    class Red:
        async def get(self, url: str, params: Any = None, **_: Any) -> str:
            asked.append(url)
            if "servicios.ine.es" in url:
                return json.dumps(table)
            raise SourceError("api.db.nomics.world: HTTP 500: caído")

    data = DBnomics(Red())  # type: ignore[arg-type]
    found = await data.candidates("youth unemployment rate", "Spain", ["INE/65334", "INE/../x", "Eurostat/une_rt_a"])
    assert [c["id"] for c in found] == ["INE/65334/EPA452436"]  # solo lo nacional; la ruta rara ni se pide
    assert found[0]["observations"] == [("2026-Q2", 23.77), ("2026-Q3", 23.33)]  # lo secreto, fuera
    assert not any("/../" in u for u in asked)
    figure = verify({"series": "INE/65334/EPA452436", "period": "2026-Q3", "value": 23.33}, {c["id"]: c for c in found})
    assert figure and figure["url"] == "https://www.ine.es/jaxiT3/Tabla.htm?t=65334"
    assert figure["provider"] == "Instituto Nacional de Estadística"
