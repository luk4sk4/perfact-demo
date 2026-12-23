"""sources: lectura de OpenAlex y arXiv, y el `Fetcher` (caché, reintentos, errores claros)."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from conftest import FakeWeb, arxiv_atom, inverted, oa_work

from perfact.db import DB
from perfact.sources import (
    Arxiv,
    Fetcher,
    OpenAlex,
    SemanticScholar,
    SourceError,
    abstract_from_index,
    arxiv_feed,
    arxiv_query,
    openalex_work,
    s2_paper,
)

# --- OpenAlex → ficha -----------------------------------------------------------------------------


def test_abstract_from_index():
    assert abstract_from_index({"robots": [1, 4], "Real": [0], "beat": [2], "simulated": [3]}) == \
        "Real robots beat simulated robots"
    assert abstract_from_index(None) is None and abstract_from_index({}) is None
    text = "We present a policy that we test on a robot and on a simulator"
    assert abstract_from_index(inverted(text)) == text


def work(**over: Any) -> dict[str, Any]:
    base = {
        "id": "https://openalex.org/W4323927000", "doi": "https://doi.org/10.15607/RSS.2023.XIX.026",
        "display_name": "Diffusion Policy: <i>Visuomotor</i> Policy Learning", "publication_year": 2023,
        "publication_date": "2023-07-10",
        "authorships": [{"author": {"display_name": "Cheng Chi"}}, {"author": {}}, {"author": {"display_name": "Shuran Song"}}],
        "primary_location": {"landing_page_url": "https://doi.org/10.15607/rss.2023.xix.026", "pdf_url": None,
                             "source": {"display_name": "Robotics: Science and Systems", "type": "conference"}},
        "best_oa_location": {"pdf_url": "https://www.roboticsproceedings.org/rss19/p026.pdf"},
        "open_access": {"is_oa": True, "oa_url": "https://example.org/oa"},
        "cited_by_count": 1200, "referenced_works_count": 80,
        "abstract_inverted_index": inverted("Diffusion as a policy."), "type": "article",
        "locations": [{"landing_page_url": "https://arxiv.org/abs/2303.04137", "pdf_url": "https://arxiv.org/pdf/2303.04137",
                       "source": {"display_name": "arXiv (Cornell University)", "type": "repository"}}],
    }
    return {**base, **over}


def test_openalex_work_ficha_completa():
    m = openalex_work(work())
    assert m is not None
    assert m.title == "Diffusion Policy: Visuomotor Policy Learning"  # sin etiquetas HTML
    assert (m.doi, m.openalex_id, m.arxiv_id) == ("10.15607/rss.2023.xix.026", "W4323927000", "2303.04137")
    assert m.authors == ["Cheng Chi", "Shuran Song"]
    assert (m.year, m.published, m.venue) == (2023, "2023-07-10", "Robotics: Science and Systems")
    assert (m.citation_count, m.reference_count, m.pub_types) == (1200, 80, ["article"])
    assert m.abstract == "Diffusion as a policy."
    assert m.url == "https://doi.org/10.15607/rss.2023.xix.026"
    assert m.oa_pdf_url == "https://www.roboticsproceedings.org/rss19/p026.pdf"


def test_openalex_work_prefiere_la_revista_al_repositorio():
    arxiv_loc = {"landing_page_url": "https://arxiv.org/abs/2303.04137", "pdf_url": None,
                 "source": {"display_name": "arXiv (Cornell University)", "type": "repository"}}
    journal = {"landing_page_url": "https://doi.org/10.1177/1", "pdf_url": None,
               "source": {"display_name": "The International Journal of Robotics Research", "type": "journal"}}
    m = openalex_work(work(primary_location=arxiv_loc, best_oa_location=arxiv_loc, locations=[arxiv_loc, journal]))
    assert m.venue == "The International Journal of Robotics Research" and m.arxiv_id == "2303.04137"
    m = openalex_work(work(primary_location=arxiv_loc, best_oa_location=None, locations=[arxiv_loc]))
    assert m.venue == "arXiv (Cornell University)"  # si solo hay repositorio, el repositorio
    m = openalex_work(work(primary_location=None, best_oa_location=None, locations=None))
    assert m.venue is None and m.arxiv_id is None and m.url == "https://doi.org/10.15607/RSS.2023.XIX.026"


def test_openalex_work_pdf_abierto_solo_si_es_oa():
    closed = work(open_access={"is_oa": False, "oa_url": "https://example.org/oa"}, locations=[],
                  best_oa_location={"pdf_url": "https://example.org/sospechoso.pdf"})
    assert openalex_work(closed).oa_pdf_url is None
    only_url = work(best_oa_location=None, locations=[])
    assert openalex_work(only_url).oa_pdf_url == "https://example.org/oa"
    # un paper de arXiv siempre tiene su PDF, diga lo que diga OpenAlex
    assert openalex_work(work(open_access={"is_oa": False})).oa_pdf_url == "https://arxiv.org/pdf/2303.04137"


def test_openalex_work_sin_titulo_o_medio_vacio():
    assert openalex_work({"id": "https://openalex.org/W1"}) is None
    m = openalex_work({"id": "https://openalex.org/W1", "title": "Solo el título que llega"})
    assert (m.title, m.openalex_id, m.authors, m.abstract, m.doi) == ("Solo el título que llega", "W1", [], None, None)


# --- arXiv ----------------------------------------------------------------------------------------


def test_arxiv_feed():
    xml = arxiv_atom([
        {"id": "2303.04137v5", "title": "Diffusion Policy:\n  Visuomotor Policy Learning", "published": "2023-03-07",
         "summary": "  We introduce\n a policy.  ", "authors": ["Cheng Chi", "Shuran Song"]},
        {"id": "2109.00137v2", "title": "Implicit Behavioral Cloning", "published": "2021-09-01",
         "authors": ["Pete Florence"], "doi": "10.1234/corl.2021.7", "journal": "CoRL 2021"},
        {"id": "x", "url": "http://arxiv.org/api/errors#incorrect_id_format", "title": "Error"},
    ])
    first, second = arxiv_feed(xml)  # la entrada de error no cuenta
    assert (first.arxiv_id, first.title) == ("2303.04137", "Diffusion Policy: Visuomotor Policy Learning")
    assert (first.year, first.published, first.venue, first.pub_types) == (2023, "2023-03-07", "arXiv", ["preprint"])
    assert first.abstract == "We introduce a policy." and first.authors == ["Cheng Chi", "Shuran Song"]
    assert first.oa_pdf_url == "https://arxiv.org/pdf/2303.04137" and first.doi is None
    assert (second.venue, second.doi, second.arxiv_id) == ("CoRL 2021", "10.1234/corl.2021.7", "2109.00137")
    assert arxiv_feed("<feed") == [] and arxiv_feed(arxiv_atom([])) == []


def test_arxiv_query():
    assert arxiv_query("Does diffusion policy improve robot manipulation?") == \
        "all:diffusion AND all:policy AND all:improve AND all:robot AND all:manipulation"
    assert arxiv_query("sim-to-real transfer of the RL policy for a UR5e") == \
        "all:sim-to-real AND all:transfer AND all:RL AND all:policy AND all:UR5e"
    assert len(arxiv_query("one two three four five six seven eight nine ten").split(" AND ")) == 7
    assert arxiv_query("¿a?") == "" and arxiv_query("the of and") == ""


async def test_arxiv_search_y_by_id(db: DB, web: FakeWeb):
    web.arxiv = [{"id": "2303.04137", "title": "Diffusion Policy", "authors": ["Cheng Chi"]}]
    arxiv = Arxiv(Fetcher(db, web.client()))
    found = await arxiv.search("diffusion policy manipulation", 5, newest=True)
    assert [m.arxiv_id for m in found] == ["2303.04137"]
    params = web.requests[-1].url.params
    assert params["search_query"] == "all:diffusion AND all:policy AND all:manipulation"
    assert (params["sortBy"], params["max_results"]) == ("submittedDate", "5")
    assert (await arxiv.by_id("2303.04137")).title == "Diffusion Policy"
    assert await arxiv.by_id("9999.99999") is None
    assert await arxiv.search("the of") == [] and web.hits("export.arxiv.org") == 3  # sin palabras no se pregunta


# --- Fetcher --------------------------------------------------------------------------------------


class Server:
    """Un servidor que contesta lo que haya en `queue` (y después, 200) y cuenta las peticiones."""

    def __init__(self, *queue: httpx.Response):
        self.queue = list(queue)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.queue.pop(0) if self.queue else httpx.Response(200, text=f"ok {len(self.requests)}")

    def fetcher(self, db: DB) -> Fetcher:
        return Fetcher(db, httpx.AsyncClient(transport=httpx.MockTransport(self)))


URL = "https://api.openalex.org/works"


async def test_fetcher_guarda_por_parametros(db: DB):
    server = Server()
    f = server.fetcher(db)
    assert await f.get(URL, {"search": "robots"}) == "ok 1"
    assert await f.get(URL, {"search": "robots"}) == "ok 1"  # de la caché
    assert len(server.requests) == 1
    assert await f.get(URL, {"search": "drones"}) == "ok 2"
    assert await f.get("https://export.arxiv.org/api/query", {"search": "robots"}) == "ok 3"
    assert await f.get(URL, {"search": "robots"}, ttl=0) == "ok 4"  # caducada: se vuelve a pedir
    assert await f.get(URL, {"search": "robots"}) == "ok 4"
    assert len(server.requests) == 4
    again = server.fetcher(db)  # otra sesión, misma base de datos
    assert await again.get(URL, {"search": "drones"}) == "ok 2" and len(server.requests) == 4


async def test_fetcher_reintenta_los_5xx(db: DB, sleeps):
    server = Server(httpx.Response(503, text="mantenimiento"), httpx.Response(500, text="ups"))
    assert await server.fetcher(db).get(URL, {"q": 1}) == "ok 3"
    assert len(server.requests) == 3 and sleeps.slept == [1.5, 3.0]


async def test_fetcher_se_rinde_al_tercer_fallo_y_no_guarda_el_error(db: DB):
    server = Server(*(httpx.Response(502, text="bad gateway") for _ in range(3)))
    f = server.fetcher(db)
    with pytest.raises(SourceError, match=r"api\.openalex\.org: HTTP 502"):
        await f.get(URL, {"q": 1})
    assert len(server.requests) == 3
    assert await f.get(URL, {"q": 1}) == "ok 4"


async def test_fetcher_reintenta_si_se_cae_la_conexion(db: DB):
    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if len(calls) == 1:
            raise httpx.ConnectError("sin red", request=request)
        return httpx.Response(200, text="de vuelta")

    calls: list[httpx.Request] = []
    f = Fetcher(db, httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    assert await f.get(URL) == "de vuelta" and len(calls) == 2


async def test_fetcher_un_404_no_se_reintenta(db: DB):
    server = Server(httpx.Response(404, text="no such work"))
    with pytest.raises(SourceError, match="HTTP 404: no such work"):
        await server.fetcher(db).get(URL, {"q": 1})
    assert len(server.requests) == 1


async def test_fetcher_cuota_diaria_agotada(db: DB):
    server = Server(httpx.Response(429, json={"error": "Rate limit exceeded", "reason": "daily_budget"}))
    with pytest.raises(SourceError, match="cuota diaria agotada") as exc:
        await server.fetcher(db).get(URL, {"q": 1})
    assert "clave gratuita" in str(exc.value)
    assert len(server.requests) == 1  # no insiste: hasta mañana no hay más


async def test_fetcher_429_pasajero_espera_lo_que_pide_el_servidor(db: DB, sleeps):
    server = Server(httpx.Response(429, text="slow down", headers={"Retry-After": "3"}),
                    httpx.Response(429, json={"reason": "burst"}, headers={"Retry-After": "600"}))
    assert await server.fetcher(db).get(URL, {"q": 1}) == "ok 3"
    assert sleeps.slept == [3.0, 8.0]  # nunca más de 8 s


async def test_fetcher_respeta_el_ritmo_por_servidor(db: DB, sleeps):
    f = Server().fetcher(db)
    await f.get("https://export.arxiv.org/api/query", {"q": 1}, min_interval=3.1)
    assert sleeps.slept == []
    await f.get("https://export.arxiv.org/api/query", {"q": 2}, min_interval=3.1)
    assert len(sleeps.slept) == 1 and 3.0 < sleeps.slept[0] <= 3.1
    await f.get(URL, {"q": 2}, min_interval=3.1)  # otro servidor no espera
    assert len(sleeps.slept) == 1


async def test_fetcher_apunta_el_presupuesto_de_openalex(db: DB, web: FakeWeb):
    f = Fetcher(db, web.client())
    assert f.openalex_budget == {}
    await f.get(URL, {"search": "x"})
    assert (f.openalex_budget["remaining_usd"], f.openalex_budget["limit_usd"]) == (0.08, 0.1)


async def test_la_clave_de_openalex_no_entra_en_la_cache(db: DB, web: FakeWeb):
    web.works = [oa_work("W1", "Un paper cualquiera sobre robots")]
    openalex = OpenAlex(Fetcher(db, web.client()), db)
    assert len(await openalex.search("robots")) == 1
    assert "api_key" not in web.requests[-1].url.params
    db.set_settings({"openalex_api_key": "clave-secreta"})
    assert len(await openalex.search("robots")) == 1
    assert web.hits("api.openalex.org") == 1  # misma búsqueda con clave: sale de la caché
    await openalex.search("drones")
    assert web.requests[-1].url.params["api_key"] == "clave-secreta"  # pero sí viaja en la petición
    stored = db.all("SELECT key, body FROM http_cache")
    assert len(stored) == 2 and all("clave-secreta" not in r["key"] + r["body"] for r in stored)


async def test_openalex_consultas(db: DB, web: FakeWeb):
    web.works = [oa_work("W1", "Paper antiguo", date="2020-01-01"), oa_work("W2", "Paper reciente", date="2026-11-30")]
    web.known = {"W9": oa_work("W9", "Fuera de la búsqueda", doi="10.1234/fuera", arxiv="2101.00001")}
    web.refs = {"W1": [web.works[1]]}
    web.citing = {"W2": [web.works[0]]}
    openalex = OpenAlex(Fetcher(db, web.client()), db)
    assert [w["id"][-2:] for w in await openalex.search("robots", 7)] == ["W1", "W2"]
    assert web.requests[-1].url.params["per_page"] == "7"
    recent = await openalex.search("robots", from_date="2026-11-01")
    assert [w["id"][-2:] for w in recent] == ["W2"]
    assert web.requests[-1].url.params["sort"] == "publication_date:desc"
    await openalex.semantic("a question in plain English", 99)
    params = web.requests[-1].url.params
    assert params["search.semantic"] == "a question in plain English" and params["per_page"] == "50"
    assert [w["id"][-2:] for w in await openalex.by_ids(["W9", "W2"])] == ["W2", "W9"]
    assert (await openalex.lookup(doi="10.1234/fuera"))["id"].endswith("W9")
    assert (await openalex.lookup(arxiv_id="2101.00001"))["id"].endswith("W9")
    assert (await openalex.lookup(title="Fuera de la búsqueda!"))["id"].endswith("W9")
    assert await openalex.lookup(doi="10.1234/nadie") is None and await openalex.lookup() is None
    assert [w["id"][-2:] for w in await openalex.references("W1")] == ["W2"]
    assert [w["id"][-2:] for w in await openalex.citing("W2")] == ["W1"]
    assert await openalex.citing("W1") == []


# --- descarga y Semantic Scholar ------------------------------------------------------------------


async def test_download_solo_acepta_pdf(db: DB):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("ok.pdf"):
            return httpx.Response(200, content=b"\n %PDF-1.7 contenido")
        if request.url.path.endswith("login"):
            return httpx.Response(200, text="<html>Inicia sesión para ver el artículo</html>")
        return httpx.Response(403, text="forbidden")

    f = Fetcher(db, httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    assert (await f.download("https://example.org/ok.pdf")).lstrip().startswith(b"%PDF")
    with pytest.raises(SourceError, match="no devuelve un PDF"):
        await f.download("https://example.org/login")
    with pytest.raises(SourceError, match=r"example\.org: HTTP 403"):
        await f.download("https://example.org/paywall.pdf")
    with pytest.raises(SourceError, match="60 MB"):
        await f.download("https://example.org/ok.pdf", max_bytes=8)


async def test_semantic_scholar_solo_con_clave(db: DB):
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"data": [
            {"paperId": "abc", "title": "Implicit Behavioral Cloning", "year": 2021, "venue": "",
             "authors": [{"name": "Pete Florence"}], "externalIds": {"DOI": "10.1234/x.1", "ArXiv": "2109.00137"},
             "tldr": {"text": "Energy-based policies."}, "openAccessPdf": {"url": ""}, "citationCount": 5},
            {"paperId": "sin-titulo"}]})

    seen: list[httpx.Request] = []
    s2 = SemanticScholar(Fetcher(db, httpx.AsyncClient(transport=httpx.MockTransport(handler))), db)
    assert not s2.enabled and await s2.search("behavior-cloning") == [] and seen == []
    db.set_settings({"s2_api_key": "clave-s2"})
    (found,) = await s2.search("behavior-cloning")
    assert (found.s2_id, found.arxiv_id, found.tldr, found.venue) == ("abc", "2109.00137", "Energy-based policies.", None)
    assert seen[0].headers["x-api-key"] == "clave-s2" and seen[0].url.params["query"] == "behavior cloning"
    assert s2_paper({}) is None
    assert "clave-s2" not in json.dumps([dict(r) for r in db.all("SELECT * FROM http_cache")])
