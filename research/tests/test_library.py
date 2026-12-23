"""library: meter un PDF, emparejarlo con su paper y dejarlo listo para analizar."""

from __future__ import annotations

from pathlib import Path

import httpx
import pytest
from conftest import ABSTRACT_A, FILLER, TITLE_A, FakeWeb, PdfBuilder, add_paper, oa_work, plain_pdf, sample_pdf

from perfact import fetch_papers, papers, pdf
from perfact.core import Perfact
from perfact.db import dumps, now
from perfact.pdf import PdfError
from perfact.sources import SourceError

LEGGED = "A Controller for Legged Robots on Rough Terrain"


def filler_lines() -> list[str]:
    words = FILLER.split()
    return [" ".join(words[i:i + 10]) for i in range(0, len(words), 10)]


def doi_pdf() -> bytes:
    return (PdfBuilder().line("Tactile Servoing for Deformable Objects", size=16)
            .line("IEEE Robotics and Automation Letters, https://doi.org/10.1109/LRA.2023.3270034", gap=8)
            .lines(*filler_lines()).build())


# --- emparejar ------------------------------------------------------------------------------------


async def test_empareja_por_id_de_arxiv(perfact: Perfact, web: FakeWeb):
    pid = add_paper(perfact.db, "El mismo paper con otro título en la fuente", "Abstract de la fuente.",
                    arxiv_id="2303.04137")
    result = await perfact.library.ingest(sample_pdf(), origin="upload", filename="2303.04137v5.pdf")
    assert (result["paper_id"], result["matched"], result["new_fulltext"]) == (pid, "arxiv", True)
    assert result["paper"]["fulltext"] is True and result["paper"]["pdf_pages"] == 2
    assert perfact.db.val("SELECT count(*) FROM papers") == 1 and web.requests == []  # sin preguntar fuera


async def test_empareja_por_doi(perfact: Perfact, web: FakeWeb):
    pid = add_paper(perfact.db, "Otro nombre para el paper de tacto", doi="10.1109/LRA.2023.3270034")
    add_paper(perfact.db, "Un paper que no tiene nada que ver", doi="10.1234/otro.1")
    result = await perfact.library.ingest(doi_pdf(), origin="upload")
    assert (result["paper_id"], result["matched"]) == (pid, "doi") and web.requests == []


async def test_empareja_por_el_titulo_con_la_letra_mas_grande(perfact: Perfact):
    pid = add_paper(perfact.db, "a controller for legged robots: on rough terrain!", year=2021)
    result = await perfact.library.ingest(plain_pdf(LEGGED, FILLER), origin="upload")
    assert (result["paper_id"], result["matched"]) == (pid, "title")


async def test_empareja_por_el_titulo_escrito_en_la_primera_pagina(perfact: Perfact, web: FakeWeb):
    """La letra más grande es la cabecera de la revista: el título se busca dentro del texto."""
    pid = add_paper(perfact.db, LEGGED)
    add_paper(perfact.db, "Legged Robots")  # demasiado corto para fiarse de que aparezca
    data = plain_pdf(LEGGED, FILLER, banner="Journal of Field Robotics", title_size=11)
    assert pdf.parse(data).title_guess == "Journal of Field Robotics"
    result = await perfact.library.ingest(data, origin="upload")
    assert (result["paper_id"], result["matched"]) == (pid, "title") and web.requests == []


async def test_el_usuario_dice_de_que_paper_es(perfact: Perfact):
    other = add_paper(perfact.db, "Un paper cualquiera que nada tiene que ver")
    add_paper(perfact.db, TITLE_A, arxiv_id="2303.04137")
    result = await perfact.library.ingest(sample_pdf(), origin="upload", paper_id=other)
    assert (result["paper_id"], result["matched"]) == (other, "given")


async def test_pdf_repetido_se_reconoce_por_su_huella(perfact: Perfact):
    pid = add_paper(perfact.db, TITLE_A, ABSTRACT_A, arxiv_id="2303.04137")
    first = await perfact.library.ingest(sample_pdf(), origin="upload")
    chunks = perfact.db.val("SELECT count(*) FROM chunks")
    stamp = perfact.db.val("SELECT fulltext_at FROM papers WHERE id=?", (pid,))
    again = await perfact.library.ingest(sample_pdf(), origin="zotero", filename="copia.pdf")
    assert (again["paper_id"], again["matched"], again["new_fulltext"]) == (pid, "duplicate", False)
    assert first["new_fulltext"] is True and "affected" not in again
    assert perfact.db.val("SELECT count(*) FROM chunks") == chunks
    row = perfact.db.one("SELECT fulltext_at, pdf_origin FROM papers WHERE id=?", (pid,))
    assert (row["fulltext_at"], row["pdf_origin"]) == (stamp, "upload")
    assert perfact.db.val("SELECT count(*) FROM papers") == 1


# --- identificar fuera ----------------------------------------------------------------------------


async def test_pdf_desconocido_crea_su_paper(perfact: Perfact, web: FakeWeb):
    result = await perfact.library.ingest(plain_pdf(LEGGED, FILLER), origin="upload", filename="descarga (3).pdf")
    assert result["matched"] == "unidentified" and result["affected"] == []
    paper = result["paper"]
    assert (paper["title"], paper["fulltext"], paper["in_library"], paper["authors"]) == (LEGGED, True, True, [])
    assert paper["abstract"].startswith(LEGGED + " Legged robots must keep their balance")  # el principio del PDF
    assert web.hits("api.openalex.org") == 1  # lo intentó por título


async def test_pdf_desconocido_sin_titulo_toma_el_nombre_del_archivo(perfact: Perfact):
    data = plain_pdf("Corto", FILLER, title_size=10)
    assert pdf.parse(data).title_guess is None
    result = await perfact.library.ingest(data, origin="upload", filename="mi_paper_final.pdf")
    assert (result["matched"], result["paper"]["title"]) == ("unidentified", "mi paper final")
    other = plain_pdf("Breve", FILLER + " Y una frase más para que sea otro archivo.", title_size=10)
    assert (await perfact.library.ingest(other, origin="upload"))["paper"]["title"] == "PDF sin título"


async def test_identifica_en_openalex_por_arxiv(perfact: Perfact, web: FakeWeb):
    web.known = {"W101": oa_work("W101", TITLE_A, ABSTRACT_A, arxiv="2303.04137", authors=("Cheng Chi", "Shuran Song"),
                                 venue="Robotics: Science and Systems", venue_type="conference", cited=900)}
    result = await perfact.library.ingest(sample_pdf(), origin="upload")
    assert result["matched"] == "online"
    paper = result["paper"]
    assert (paper["authors"], paper["venue"], paper["label"]) == (
        ["Cheng Chi", "Shuran Song"], "Robotics: Science and Systems", "Chi y Song 2023")
    assert paper["abstract"] == ABSTRACT_A and paper["arxiv_id"] == "2303.04137"
    assert perfact.db.val("SELECT openalex_id FROM papers WHERE id=?", (result["paper_id"],)) == "W101"


async def test_identifica_en_openalex_por_titulo(perfact: Perfact, web: FakeWeb):
    web.known = {"W7": oa_work("W7", LEGGED + ".", "A quadruped walks.", year=2021, doi="10.1126/scirobotics.abc5986")}
    result = await perfact.library.ingest(plain_pdf(LEGGED, FILLER), origin="upload")
    assert (result["matched"], result["paper"]["doi"], result["paper"]["year"]) == ("online", "10.1126/scirobotics.abc5986", 2021)


async def test_si_openalex_no_lo_conoce_pregunta_a_arxiv(perfact: Perfact, web: FakeWeb):
    web.arxiv = [{"id": "2303.04137", "title": TITLE_A, "summary": ABSTRACT_A, "authors": ["Cheng Chi"],
                  "published": "2023-03-07"}]
    result = await perfact.library.ingest(sample_pdf(), origin="upload")
    assert (result["matched"], result["paper"]["venue"], result["paper"]["year"]) == ("online", "arXiv", 2023)
    assert web.hits("export.arxiv.org") == 1


async def test_sin_red_el_pdf_entra_igual(perfact: Perfact, web: FakeWeb):
    web.fail = {"api.openalex.org": httpx.Response(503, text="caído"), "export.arxiv.org": httpx.Response(503)}
    result = await perfact.library.ingest(sample_pdf(), origin="upload")
    assert (result["matched"], result["paper"]["title"], result["paper"]["arxiv_id"]) == ("unidentified", TITLE_A, "2303.04137")
    assert result["paper"]["abstract"].startswith("Abstract We present a diffusion policy")  # la sección Abstract


async def test_pdf_ilegible_no_deja_rastro(perfact: Perfact, paths):
    with pytest.raises(PdfError):
        await perfact.library.ingest(b"%PDF-1.4 roto", origin="upload")
    assert perfact.db.val("SELECT count(*) FROM papers") == 0 and list(paths.pdfs.iterdir()) == []


# --- guardar --------------------------------------------------------------------------------------


async def test_store_deja_el_texto_completo_listo(perfact: Perfact, paths):
    db = perfact.db
    pid = add_paper(db, TITLE_A, ABSTRACT_A, arxiv_id="2303.04137")
    before = db.one("SELECT * FROM papers WHERE id=?", (pid,))
    assert before["text_hash"] == papers.text_hash(ABSTRACT_A) and before["in_library"] == 0
    qid = db.run("INSERT INTO questions(text, mode, created_at) VALUES('q', 'auto', 0)").lastrowid
    other = add_paper(db, "Otro paper que también falta por leer entero")
    for wanted in (pid, other):
        db.run("INSERT INTO wanted(question_id, paper_id, impact, reason) VALUES(?,?,50,'falta')", (qid, wanted))
    started = now()
    await perfact.library.ingest(sample_pdf(), origin="upload", zotero_key="ZK1")
    parsed = pdf.parse(sample_pdf())
    row = db.one("SELECT * FROM papers WHERE id=?", (pid,))
    assert (row["fulltext"], row["in_library"], row["pdf_pages"], row["pdf_origin"]) == (1, 1, 2, "upload")
    assert row["text_hash"] == parsed.sha[:16] != before["text_hash"]  # el texto que se analiza ha cambiado
    assert row["pdf_sha"] == parsed.sha and row["fulltext_at"] >= started and row["zotero_key"] == "ZK1"
    assert Path(row["pdf_path"]) == paths.pdfs / f"{parsed.sha}.pdf" and Path(row["pdf_path"]).read_bytes() == sample_pdf()
    assert row["abstract"] == ABSTRACT_A  # el abstract de la fuente no se toca
    chunks = db.all("SELECT * FROM chunks WHERE paper_id=? AND kind='fulltext' ORDER BY ord", (pid,))
    assert [(c["section"], c["page"], c["w_start"], c["w_end"]) for c in chunks] == \
        [(c["section"], c["page"], c["w_start"], c["w_end"]) for c in parsed.chunks]
    assert all(len(c["embedding"]) == 384 * 4 for c in chunks)
    assert db.val("SELECT count(*) FROM chunks WHERE paper_id=? AND kind='abstract'", (pid,)) == 1
    assert db.val("SELECT count(*) FROM chunks_fts WHERE chunks_fts MATCH 'UR5'") == 1
    doc = pdf.document(db, pid)
    assert doc is not None and len(doc.words) == len(parsed.words) and doc.page_sizes == [[595.0, 842.0]] * 2
    assert [r["paper_id"] for r in db.all("SELECT paper_id FROM wanted")] == [other]  # ya no hace falta pedirlo


async def test_otro_pdf_para_el_mismo_paper_sustituye_al_anterior(perfact: Perfact):
    pid = add_paper(perfact.db, TITLE_A, ABSTRACT_A)
    await perfact.library.ingest(plain_pdf(LEGGED, FILLER), origin="upload", paper_id=pid)
    first = perfact.db.val("SELECT text_hash FROM papers WHERE id=?", (pid,))
    await perfact.library.ingest(sample_pdf(), origin="upload", paper_id=pid)
    assert perfact.db.val("SELECT text_hash FROM papers WHERE id=?", (pid,)) not in (first, papers.text_hash(ABSTRACT_A))
    sections = [r["section"] for r in perfact.db.all("SELECT section FROM chunks WHERE paper_id=? AND kind='fulltext' "
                                                    "ORDER BY ord", (pid,))]
    assert sections == [c["section"] for c in pdf.parse(sample_pdf()).chunks]
    assert pdf.document(perfact.db, pid).find("Each simulated task was run with three seeds") is not None


async def test_affected_questions(perfact: Perfact):
    db = perfact.db
    pid = add_paper(db, TITLE_A, ABSTRACT_A, arxiv_id="2303.04137")
    other = add_paper(db, "Otro paper que entra en alguna pregunta")

    def question(text: str, ids: list[int], *runs: tuple[str, str | None]) -> int:
        qid = db.run("INSERT INTO questions(text, mode, paper_ids, created_at) VALUES(?, 'auto', ?, 0)",
                     (text, dumps(ids))).lastrowid
        for status, source in runs:
            result = dumps({"sources": [{"paper_id": pid, "source": source}]}) if source else None
            db.run("INSERT INTO runs(question_id, status, result, created_at) VALUES(?,?,?,0)", (qid, status, result))
        return qid

    by_abstract = question("leída por el abstract", [other, pid], ("done", "abstract"))
    question("ya leída entera", [pid], ("done", "abstract"), ("done", "fulltext"))
    question("sin este paper", [other], ("done", "abstract"))
    question("todavía analizando", [pid], ("running", None))
    regressed = question("re-análisis a medias sobre uno terminado", [pid], ("done", "abstract"), ("error", None))
    assert perfact.library.affected_questions(pid) == [
        {"question_id": regressed, "text": "re-análisis a medias sobre uno terminado"},
        {"question_id": by_abstract, "text": "leída por el abstract"}]
    result = await perfact.library.ingest(sample_pdf(), origin="upload")
    assert [a["question_id"] for a in result["affected"]] == [regressed, by_abstract]


async def test_remove_fulltext_vuelve_al_abstract(perfact: Perfact):
    db = perfact.db
    pid = add_paper(db, TITLE_A, ABSTRACT_A, arxiv_id="2303.04137")
    await perfact.library.ingest(sample_pdf(), origin="upload")
    perfact.library.remove_fulltext(pid)
    row = db.one("SELECT * FROM papers WHERE id=?", (pid,))
    assert (row["fulltext"], row["pdf_path"], row["pdf_sha"], row["pdf_pages"], row["pdf_origin"], row["fulltext_at"]) == \
        (0, None, None, None, None, None)
    assert row["text_hash"] == papers.text_hash(ABSTRACT_A) and row["in_library"] == 1
    assert db.val("SELECT count(*) FROM chunks WHERE paper_id=? AND kind='fulltext'", (pid,)) == 0
    assert db.val("SELECT count(*) FROM chunks WHERE paper_id=? AND kind='abstract'", (pid,)) == 1
    assert db.val("SELECT count(*) FROM paper_words") == 0 and pdf.document(db, pid) is None
    again = await perfact.library.ingest(sample_pdf(), origin="upload")  # y se puede volver a subir
    assert (again["matched"], again["new_fulltext"]) == ("arxiv", True)


async def test_fetch_open_access(perfact: Perfact, web: FakeWeb):
    pid = add_paper(perfact.db, TITLE_A, ABSTRACT_A, arxiv_id="2303.04137")
    web.files["https://arxiv.org/pdf/2303.04137"] = sample_pdf()
    result = await perfact.library.fetch_open_access(pid)
    assert (result["paper_id"], result["matched"], result["paper"]["pdf_origin"]) == (pid, "given", "open-access")
    closed = add_paper(perfact.db, "Un paper de pago sin copia en abierto", doi="10.1234/cerrado.1")
    with pytest.raises(SourceError, match="hay que subirlo"):
        await perfact.library.fetch_open_access(closed)
    with pytest.raises(SourceError, match="no existe"):
        await perfact.library.fetch_open_access(999)
    login = add_paper(perfact.db, "Un paper cuyo enlace pide identificarse", oa_pdf_url="https://example.org/login")
    web.files["https://example.org/login"] = b"<html>login</html>"
    with pytest.raises(SourceError, match="no devuelve un PDF"):
        await perfact.library.fetch_open_access(login)


async def test_fetch_open_access_asks_other_sources(perfact: Perfact, web: FakeWeb):
    """Sin PDF conocido (o con uno que no sirve), se pregunta por DOI a `fetch_papers`."""
    asked: list[tuple[str, str | None]] = []

    def find(doi: str, email: str | None):
        asked.append((doi, email))
        return "Título", ["https://example.org/roto.pdf", "https://repo.example.org/copia.pdf"]

    perfact.library.find_pdfs = find
    perfact.db.set_settings({"contact_email": "yo@example.org"})
    web.files["https://example.org/login"] = b"<html>login</html>"
    web.files["https://example.org/roto.pdf"] = b"<html>nada</html>"
    web.files["https://repo.example.org/copia.pdf"] = sample_pdf()
    pid = add_paper(perfact.db, TITLE_A, ABSTRACT_A, doi="10.1234/abc.1", oa_pdf_url="https://example.org/login")
    result = await perfact.library.fetch_open_access(pid)
    assert (result["new_fulltext"], result["paper"]["pdf_origin"]) == (True, "open-access")
    assert asked == [("10.1234/abc.1", "yo@example.org")]

    perfact.library.find_pdfs = lambda doi, email: (None, [])
    closed = add_paper(perfact.db, "Un paper de pago sin copia en abierto", doi="10.1234/cerrado.2")
    with pytest.raises(SourceError, match="hay que subirlo"):
        await perfact.library.fetch_open_access(closed)


def test_fetch_papers_retries_when_told_to_wait(monkeypatch: pytest.MonkeyPatch):
    """Un 429 no es «no hay PDF»: se espera y se vuelve a preguntar."""
    class Reply:
        def __init__(self, status_code: int) -> None:
            self.status_code = status_code

        def json(self) -> dict[str, int]:
            return {"ok": 1}

    replies = [Reply(429), Reply(200), Reply(404)]
    monkeypatch.setattr(fetch_papers.requests, "get", lambda *a, **k: replies.pop(0))
    monkeypatch.setattr(fetch_papers.time, "sleep", lambda s: None)
    assert fetch_papers._get_json("https://x.org") == {"ok": 1}
    assert fetch_papers._get_json("https://x.org") is None and not replies


def test_fetch_papers_asks_europe_pmc_and_openaire(monkeypatch: pytest.MonkeyPatch):
    def copy(url: str, label: str = "OPEN", doi: str | None = None) -> dict:
        return {"accessRight": {"label": label}, "urls": [url], "pids": [{"scheme": "doi", "value": doi}] if doi else None}

    pmc = [{"documentStyle": "pdf", "availability": "Open access", "url": "https://pmc/a.pdf"},
           {"documentStyle": "pdf", "availability": "Subscription required", "url": "https://pago/a.pdf"},
           {"documentStyle": "html", "availability": "Free", "url": "https://pmc/a"}]
    replies = {
        "www.ebi.ac.uk": {"resultList": {"result": [{"fullTextUrlList": {"fullTextUrl": pmc}}]}},
        "api.openaire.eu": {"results": [{"instances": [
            copy("https://repo/b.pdf"), copy("https://repo/mio.pdf", doi="10.1234/ABC"), copy("https://repo/otro.pdf", doi="10.9/otro"),
            copy("https://repo/cerrado.pdf", "RESTRICTED"), copy("https://doi.org/10.1234/abc"), {"accessRight": None}]}]},
    }
    monkeypatch.setattr(fetch_papers, "_get_json", lambda url, **params: replies.get(url.split("/")[2]))
    assert fetch_papers.candidates_for_doi("10.1234/abc", None) == (
        None, ["https://pmc/a.pdf", "https://repo/b.pdf", "https://repo/mio.pdf"])


def test_fetch_papers_extracts_ids():
    from perfact.fetch_papers import extract_items

    text = "Chi 2023 https://arxiv.org/abs/2303.04137v4, doi:10.1109/LRA.2021.3068908. y 10.48550/arXiv.2304.13705"
    assert extract_items(text) == [("arxiv", "2303.04137"), ("doi", "10.1109/LRA.2021.3068908"), ("arxiv", "2304.13705")]
