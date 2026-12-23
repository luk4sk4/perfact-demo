"""search y embed: reunir papers de varias fuentes sin duplicar y ordenarlos por parecido."""

from __future__ import annotations

import copy
import json

import httpx
import numpy as np
from conftest import (
    ABSTRACT_A,
    ABSTRACT_D,
    ENGLISH,
    PLAN,
    TITLE_A,
    TITLE_B,
    TITLE_D,
    FakeClaude,
    FakeEmbedder,
    FakeWeb,
    add_paper,
    scenario_works,
)

from perfact.core import Perfact
from perfact.db import DB
from perfact.embed import _fts_query, ensure_abstracts, from_blob, library_search, paper_scores, to_blob, top_chunks

# --- el embedder de mentira se comporta como uno de verdad ------------------------------------------


def test_fake_embedder_da_vectores_unitarios_y_parecidos_con_sentido(embedder: FakeEmbedder):
    vectors = embedder.passages(["diffusion policy for robot manipulation", "robot manipulation with a diffusion policy",
                                 "protein folding with transformers", ""])
    assert vectors.shape == (4, 384) and vectors.dtype == np.float32
    assert np.allclose(np.linalg.norm(vectors, axis=1), 1.0, atol=1e-5)
    assert float(vectors[0] @ vectors[1]) > 0.99 and float(vectors[0] @ vectors[2]) < 0.1
    assert np.array_equal(embedder.query("Diffusion  POLICY!"), embedder.query("policy diffusion"))
    assert embedder.passages([]).shape == (0, 384)
    assert np.array_equal(from_blob(to_blob(vectors[0])), vectors[0])


# --- embed ----------------------------------------------------------------------------------------


def test_ensure_abstracts_crea_un_fragmento_por_paper_una_sola_vez(db: DB, embedder: FakeEmbedder):
    a = add_paper(db, TITLE_A, ABSTRACT_A)
    b = add_paper(db, "Un paper del que solo se sabe el título")
    ensure_abstracts(db, embedder, [a, b])
    ensure_abstracts(db, embedder, [a, b, 999])
    ensure_abstracts(db, embedder, [])
    rows = db.all("SELECT paper_id, kind, text FROM chunks ORDER BY paper_id")
    assert [(r["paper_id"], r["kind"], r["text"]) for r in rows] == [
        (a, "abstract", ABSTRACT_A), (b, "abstract", "Un paper del que solo se sabe el título")]
    scores = paper_scores(db, embedder.query("diffusion policy for visuomotor robot manipulation"), [a, b, 999])
    assert set(scores) == {a, b} and scores[a] > 0.4 > scores[b]
    assert paper_scores(db, embedder.query("x"), []) == {}


def test_fts_query():
    assert _fts_query("Does the diffusion policy improve RL vs BC in sim-to-real?") == \
        '"diffusion" OR "policy" OR "improve" OR "RL" OR "BC" OR "sim" OR "real"'
    assert _fts_query('46.9% "success" rate; rate') == '"success" OR "rate"'  # sin comillas ni repetidos
    assert _fts_query("is it on?") == "" and len(_fts_query(" ".join(f"w{i}x" for i in range(40))).split(" OR ")) == 20


def seed_chunks(db: DB, embedder: FakeEmbedder, pid: int, chunks: list[tuple[str, str]]) -> None:
    vectors = embedder.passages([text for _, text in chunks])
    for n, ((section, text), vector) in enumerate(zip(chunks, vectors, strict=True)):
        db.run("INSERT INTO chunks(paper_id, kind, ord, page, section, w_start, w_end, text, embedding) "
               "VALUES(?, 'fulltext', ?, 1, ?, ?, ?, ?, ?)", (pid, n, section, n * 10, n * 10 + 10, text, to_blob(vector)))


def test_top_chunks_reserva_sitio_a_los_resultados_y_salta_la_bibliografia(db: DB, embedder: FakeEmbedder):
    pid = add_paper(db, TITLE_A, ABSTRACT_A)
    query = "diffusion policy success rate on robot manipulation"
    seed_chunks(db, embedder, pid, [
        ("Abstract", query),
        *[("Introduction", f"{query} motivation part{n}") for n in range(6)],
        ("Experiments", "the diffusion arm reached 95 percent over twenty trials"),
        ("Experimental results", "ablation of the horizon length and the observation window"),
        ("Experiments", "hardware details of the cameras and the gripper"),
        ("Referencias", query),
    ])
    other = add_paper(db, TITLE_B)
    seed_chunks(db, embedder, other, [("Introduction", query)])
    got = top_chunks(db, embedder, pid, [query], k=5)
    assert len(got) == 5 and all(c["embedding"] is None for c in got)
    sections = [c["section"] for c in got]
    assert "Referencias" not in sections and "Abstract" not in sections
    assert sections.count("Introduction") == 3 and len([s for s in sections if s.startswith("Experiment")]) == 2
    assert [c["ord"] for c in got] == sorted(c["ord"] for c in got)  # en el orden del paper
    assert {c["w_start"] for c in got} <= {n * 10 for n in range(1, 10)}
    assert any("95 percent" in c["text"] for c in got)  # el que comparte más palabras con la consulta
    assert top_chunks(db, embedder, 999, [query]) == []
    assert len(top_chunks(db, embedder, pid, [query, "cameras gripper hardware"], k=20)) == 9  # todos menos dos


def test_library_search_solo_lo_guardado_y_el_mejor_fragmento(db: DB, embedder: FakeEmbedder):
    saved = add_paper(db, TITLE_A, ABSTRACT_A)
    seen = add_paper(db, TITLE_B, "diffusion policy for visuomotor robot manipulation")  # visto, no guardado
    far = add_paper(db, TITLE_D, ABSTRACT_D)
    ensure_abstracts(db, embedder, [saved, seen, far])
    db.run("UPDATE papers SET in_library=1 WHERE id IN (?, ?)", (saved, far))
    seed_chunks(db, embedder, saved, [("Experiments", "diffusion policy visuomotor robot manipulation"),
                                      ("Referencias", "legged locomotion rough terrain reinforcement learning")])
    found = library_search(db, embedder, "diffusion policy visuomotor robot manipulation")
    assert [pid for pid, _ in found] == [saved, far]
    assert found[0][1] > 0.99 and found[1][1] < 0.3
    assert library_search(db, embedder, "legged locomotion rough terrain reinforcement learning", limit=1)[0][0] == far
    assert library_search(DB(":memory:"), embedder, "x") == []


# --- search ---------------------------------------------------------------------------------------


async def test_plan_ordena_lo_que_devuelve_claude(perfact: Perfact, claude: FakeClaude):
    claude.on("plan", lambda call: {"language": "ES-es", "english_question": "Is X better?", "yes_no": True,
                                    "queries": ["  uno ", "", "dos", "tres", "cuatro"]})
    plan = await perfact.searcher.plan("  ¿Es X mejor?  ")
    assert plan == {"language": "es", "english_question": "Is X better?", "yes_no": True, "queries": ["uno", "dos", "tres"]}
    assert claude.last("plan").prompt == "¿Es X mejor?"
    claude.on("plan", lambda call: {"english_question": "Only this", "yes_no": False, "queries": [" "]})
    plan = await perfact.searcher.plan("otra pregunta")
    assert plan["queries"] == ["Only this"] and plan["language"] == "es"
    await perfact.searcher.plan("otra pregunta")
    assert claude.calls["plan"] == 2 and claude.reused["plan"] == 1


async def test_gather_une_las_fuentes_sin_duplicar(perfact: Perfact, web: FakeWeb):
    web.works = scenario_works()
    web.arxiv = [{"id": "2303.04137v5", "title": TITLE_A + " (preprint)", "summary": "Short.", "authors": ["Cheng Chi"]},
                 {"id": "2401.00001", "title": "Only on arXiv: A Fresh Preprint", "summary": "New.", "authors": ["Eva Ruiz"]}]
    # Crossref: un working paper que OpenAlex no devolvió, con el abstract en JATS.
    web.crossref = [{"DOI": "10.2139/ssrn.999", "title": ["Minimum Wage Effects in Spain"], "type": "posted-content",
                     "author": [{"given": "Ana", "family": "Lacuesta"}, {"name": "Banco de España"}],
                     "issued": {"date-parts": [[2019, 7, 2]]}, "is-referenced-by-count": 4,
                     "abstract": "<jats:title>Abstract</jats:title><jats:p>We study the 2019 rise.</jats:p>"}]
    ids, report = await perfact.searcher.gather(copy.deepcopy(PLAN))
    assert len(ids) == len(set(ids)) == 6 and perfact.db.val("SELECT count(*) FROM papers") == 6
    assert report == {"openalex": 12, "arxiv": 2, "crossref": 1, "semantic_scholar": 0, "library": 0, "notes": []}
    titles = [perfact.db.val("SELECT title FROM papers WHERE id=?", (i,)) for i in ids]
    assert titles[:4] == [w["display_name"] for w in web.works] and titles[4] == "Only on arXiv: A Fresh Preprint"
    wp = perfact.db.one("SELECT * FROM papers WHERE id=?", (ids[5],))
    assert (wp["doi"], wp["year"], wp["published"], wp["abstract"]) == ("10.2139/ssrn.999", 2019, "2019-07-02",
                                                                         "We study the 2019 rise.")
    assert json.loads(wp["authors"]) == ["Ana Lacuesta", "Banco de España"]
    assert web.hits("api.crossref.org") == 1
    assert web.hits("api.openalex.org") == 3 and web.hits("export.arxiv.org") == 1  # arXiv: una sola consulta
    sent = [r.url.params for r in web.requests if r.url.host == "api.openalex.org"]
    assert sorted(p.get("search.semantic") or p.get("search") for p in sent) == sorted([ENGLISH, *PLAN["queries"][:2]])


async def test_gather_sigue_si_una_fuente_falla_y_lo_apunta(perfact: Perfact, web: FakeWeb):
    web.fail["api.openalex.org"] = httpx.Response(429, json={"reason": "daily_budget"})
    web.arxiv = [{"id": "2303.04137", "title": TITLE_A, "summary": ABSTRACT_A}]
    ids, report = await perfact.searcher.gather(copy.deepcopy(PLAN))
    assert len(ids) == 1 and report["arxiv"] == 1 and report["openalex"] == 0
    assert len(report["notes"]) == 1 and "cuota diaria agotada" in report["notes"][0]  # una vez, no tres
    web.fail["export.arxiv.org"] = httpx.Response(500, text="boom")
    ids, report = await perfact.searcher.gather({**PLAN, "queries": ["otra consulta distinta"]})
    assert ids == [] and len(report["notes"]) == 2 and any("export.arxiv.org" in n for n in report["notes"])


async def test_gather_cuenta_con_lo_que_ya_esta_en_la_biblioteca(perfact: Perfact, web: FakeWeb, embedder: FakeEmbedder):
    db = perfact.db
    mine = add_paper(db, "Diffusion policy improve robot manipulation", "Behavior cloning.")
    unsaved = add_paper(db, "Diffusion policy improve robot manipulation behavior", "Cloning.")
    far = add_paper(db, TITLE_D, ABSTRACT_D)
    ensure_abstracts(db, embedder, [mine, unsaved, far])
    db.run("UPDATE papers SET in_library=1 WHERE id IN (?, ?)", (mine, far))
    ids, report = await perfact.searcher.gather(copy.deepcopy(PLAN))
    assert ids == [mine] and report["library"] == 1


async def test_rank_por_parecido_con_empujones_pequenos(perfact: Perfact):
    db = perfact.db
    text = "Diffusion policy improves robot manipulation over behavior cloning."
    plain = add_paper(db, "Paper one", text)
    cited = add_paper(db, "Paper two", text, citation_count=5000)
    full = add_paper(db, "Paper three", text)
    db.run("UPDATE papers SET fulltext=1 WHERE id=?", (full,))
    related = add_paper(db, "Paper four", "A diffusion policy for locomotion of legged robots.")
    title_only = add_paper(db, "Diffusion policy improve robot manipulation behavior cloning")
    far = add_paper(db, TITLE_D, ABSTRACT_D)
    ranked = await perfact.searcher.rank(ENGLISH, [far, title_only, related, full, cited, plain, 999], 10)
    assert [p["id"] for p in ranked] == [cited, full, plain, title_only, related, far]
    by = {p["id"]: p for p in ranked}
    assert by[cited]["similarity"] == by[plain]["similarity"] == by[full]["similarity"]
    assert by[cited]["score"] - by[plain]["score"] == 0.02 * np.log10(5001).round(4) or \
        abs(by[cited]["score"] - by[plain]["score"] - 0.074) < 0.001
    assert abs(by[full]["score"] - by[plain]["score"] - 0.03) < 1e-6
    assert by[title_only]["similarity"] > by[plain]["similarity"]  # se parece más, pero sin abstract no hay qué leer
    assert abs(by[title_only]["score"] - (by[title_only]["similarity"] - 0.25)) < 1e-6
    assert [p["id"] for p in await perfact.searcher.rank(ENGLISH, [far, related, plain], 2)] == [plain, related]
    assert await perfact.searcher.rank(ENGLISH, [], 5) == []


async def test_search_devuelve_plan_informe_y_resultados(perfact: Perfact, web: FakeWeb, claude: FakeClaude):
    web.works = scenario_works()
    claude.on("plan", lambda call: copy.deepcopy(PLAN))
    out = await perfact.searcher.search(" ¿Mejora la diffusion policy? ", limit=3)
    assert out["plan"]["english_question"] == ENGLISH and out["report"]["openalex"] == 12
    assert len(out["results"]) == 3 and TITLE_D not in [p["title"] for p in out["results"]]
    assert all({"score", "similarity", "label", "abstract"} <= set(p) for p in out["results"])
    assert [p["score"] for p in out["results"]] == sorted((p["score"] for p in out["results"]), reverse=True)
