"""papers: identidad (DOI, arXiv, título) y guardado sin duplicar."""

from __future__ import annotations

import json

import pytest

from perfact import papers
from perfact.db import DB
from perfact.embed import ensure_abstracts
from perfact.papers import PaperMeta, clean_arxiv, clean_doi, label, text_hash, title_key, upsert

TITLE = "Diffusion Policy: Visuomotor Policy Learning via Action Diffusion"


@pytest.mark.parametrize(("raw", "doi"), [
    ("10.1109/LRA.2023.3270034", "10.1109/lra.2023.3270034"),
    ("https://doi.org/10.1109/LRA.2023.3270034", "10.1109/lra.2023.3270034"),
    ("  doi:10.1177/02783649241273668.  ", "10.1177/02783649241273668"),
    ("(see https://dx.doi.org/10.15607/RSS.2023.XIX.026);", "10.15607/rss.2023.xix.026"),
    ("10.48550/arXiv.2303.04137", "10.48550/arxiv.2303.04137"),
    ("no es un doi", None), ("", None), (None, None), ("10.12/corto", None),
])
def test_clean_doi(raw: str | None, doi: str | None):
    assert clean_doi(raw) == doi


@pytest.mark.parametrize(("raw", "arxiv"), [
    ("2303.04137", "2303.04137"),
    ("2303.04137v5", "2303.04137"),
    (" arXiv:2303.04137v2 ", "2303.04137"),
    ("https://arxiv.org/abs/2303.04137", "2303.04137"),
    ("http://arxiv.org/abs/2303.04137v5", "2303.04137"),
    ("https://arxiv.org/pdf/2303.04137v5.pdf", "2303.04137"),
    ("https://arxiv.org/html/2403.03954v1", "2403.03954"),
    ("10.48550/arXiv.2303.04137", "2303.04137"),
    ("https://doi.org/10.48550/arxiv.1706.03762", "1706.03762"),
    ("1501.00001", "1501.00001"),
    ("cs/0601001", "cs/0601001"),  # ids antiguos
    ("hep-th/9901001v3", "hep-th/9901001"),
    ("https://arxiv.org/abs/cs.RO/0601001v2", "cs.RO/0601001"),
    ("arXiv:math.GT/0309136", "math.GT/0309136"),
    ("10.1109/LRA.2023.3270034", None),
    ("https://doi.org/10.1016/j.robot.2020.103456", None),
    ("23030.4137", None), ("un título cualquiera 2023", None), ("", None), (None, None),
])
def test_clean_arxiv(raw: str | None, arxiv: str | None):
    assert clean_arxiv(raw) == arxiv


def test_title_key_ignora_acentos_signos_y_mayusculas():
    assert title_key("Diffusion Policy: Visuomotor  Learning!") == title_key("diffusion policy — visuomotor learning")
    assert title_key("Señales de Kálmán") == "senalesdekalman"


def test_papermeta_normaliza_y_deduce_enlaces():
    m = PaperMeta(title="  Un   título\n partido ", doi="https://doi.org/10.48550/arXiv.2303.04137",
                  abstract=" Texto\ncon   saltos. ")
    assert (m.title, m.abstract) == ("Un título partido", "Texto con saltos.")
    assert (m.doi, m.arxiv_id) == ("10.48550/arxiv.2303.04137", "2303.04137")
    assert m.url == "https://arxiv.org/abs/2303.04137" and m.oa_pdf_url == "https://arxiv.org/pdf/2303.04137"
    m = PaperMeta(title="Otro", doi="10.1109/LRA.2023.3270034")
    assert m.arxiv_id is None and m.url == "https://doi.org/10.1109/lra.2023.3270034" and m.oa_pdf_url is None
    assert PaperMeta(title="Otro", url="https://arxiv.org/abs/1706.03762v7").arxiv_id == "1706.03762"


def count(db: DB) -> int:
    return db.val("SELECT count(*) FROM papers")


def test_upsert_no_duplica_por_doi(db: DB):
    a = upsert(db, PaperMeta(title="Título de una fuente", doi="10.1109/LRA.2023.3270034"))
    b = upsert(db, PaperMeta(title="Otro título para el mismo trabajo", doi="https://doi.org/10.1109/lra.2023.3270034"))
    assert a == b and count(db) == 1
    assert papers.get(db, a)["title"] == "Título de una fuente"  # el título no se pisa


def test_upsert_no_duplica_por_arxiv(db: DB):
    a = upsert(db, PaperMeta(title=TITLE, arxiv_id="2303.04137v1"))
    b = upsert(db, PaperMeta(title="DP (preprint v5)", url="https://arxiv.org/abs/2303.04137v5"))
    c = upsert(db, PaperMeta(title="x", doi="10.48550/arXiv.2303.04137"))
    assert a == b == c and count(db) == 1
    assert papers.get(db, a)["doi"] == "10.48550/arxiv.2303.04137"  # y completa el DOI que faltaba


def test_upsert_por_openalex_y_s2(db: DB):
    a = upsert(db, PaperMeta(title="Primero con este nombre", openalex_id="W1", s2_id="abc"))
    assert upsert(db, PaperMeta(title="Renombrado en OpenAlex", openalex_id="W1")) == a
    assert upsert(db, PaperMeta(title="Renombrado en Semantic Scholar", s2_id="abc")) == a
    assert count(db) == 1


def test_preprint_y_version_publicada_son_el_mismo_paper(db: DB):
    pre = upsert(db, PaperMeta(title=TITLE, arxiv_id="2303.04137", year=2023, venue="arXiv",
                               authors=["Cheng Chi", "Siyuan Feng"], abstract="Short abstract of the preprint."))
    pub = upsert(db, PaperMeta(title="Diffusion policy: visuomotor policy learning via action diffusion.",
                               doi="10.1177/02783649241273668", year=2024,
                               venue="The International Journal of Robotics Research", citation_count=800,
                               authors=["Cheng Chi", "Siyuan Feng", "Yilun Du"], pub_types=["article"]))
    assert pre == pub and count(db) == 1
    p = papers.get(db, pre)
    assert p["arxiv_id"] == "2303.04137"
    assert (p["venue"], p["year"]) == ("The International Journal of Robotics Research", 2024)  # la revista gana a «arXiv»
    assert p["authors"] == ["Cheng Chi", "Siyuan Feng", "Yilun Du"]
    assert p["citation_count"] == 800 and p["pub_types"] == ["article"]
    # y al revés: la ficha de arXiv llega después y solo añade su id
    again = upsert(db, PaperMeta(title=TITLE, arxiv_id="2303.04137", year=2023, venue="arXiv"))
    assert again == pre and papers.get(db, pre)["venue"] == "The International Journal of Robotics Research"


def test_publicada_primero_y_preprint_despues(db: DB):
    pub = upsert(db, PaperMeta(title=TITLE, doi="10.1177/02783649241273668", year=2024, venue="IJRR"))
    pre = upsert(db, PaperMeta(title=TITLE, arxiv_id="2303.04137", doi="10.48550/arXiv.2303.04137", year=2023,
                               venue="arXiv"))
    assert pub == pre and count(db) == 1
    p = papers.get(db, pub)
    assert (p["doi"], p["arxiv_id"], p["venue"], p["year"]) == ("10.1177/02783649241273668", "2303.04137", "IJRR", 2024)
    assert p["oa_pdf_url"] == "https://arxiv.org/pdf/2303.04137"


def test_mismo_titulo_con_anos_lejanos_son_dos_papers(db: DB):
    a = upsert(db, PaperMeta(title="A Survey of Robot Learning from Demonstration", year=2009))
    b = upsert(db, PaperMeta(title="A survey of robot learning from demonstration", year=2023))
    c = upsert(db, PaperMeta(title="A Survey of Robot Learning from Demonstration", year=2011))
    d = upsert(db, PaperMeta(title="A Survey of Robot Learning from Demonstration"))  # sin año: el primero que haya
    assert a != b and c == a and d == a and count(db) == 2


def test_titulos_cortos_no_se_unen_por_titulo(db: DB):
    a = upsert(db, PaperMeta(title="Attention", year=2020))
    b = upsert(db, PaperMeta(title="Attention", year=2020))
    assert a != b
    with pytest.raises(ValueError):
        upsert(db, PaperMeta(title="   "))


def test_rellena_lo_que_falta_sin_pisar_lo_que_hay(db: DB):
    pid = upsert(db, PaperMeta(title=TITLE, doi="10.1234/abcd.1", year=2023, venue="RSS", citation_count=10,
                               url="https://example.org/a"))
    upsert(db, PaperMeta(title=TITLE, doi="10.1234/abcd.1", year=2024, venue="ICRA", tldr="Resumen corto.",
                         published="2023-07-10", citation_count=7, reference_count=40, s2_id="s2",
                         url="https://example.org/b", oa_pdf_url="https://example.org/a.pdf"))
    row = db.one("SELECT * FROM papers WHERE id=?", (pid,))
    assert (row["year"], row["venue"], row["url"]) == (2023, "RSS", "https://example.org/a")
    assert (row["tldr"], row["published"], row["s2_id"]) == ("Resumen corto.", "2023-07-10", "s2")
    assert (row["citation_count"], row["reference_count"]) == (10, 40)  # las citas solo suben
    assert row["oa_pdf_url"] == "https://example.org/a.pdf"
    upsert(db, PaperMeta(title=TITLE, doi="10.1234/abcd.1", citation_count=0))
    assert db.val("SELECT citation_count FROM papers WHERE id=?", (pid,)) == 10


def test_prefiere_el_abstract_mas_largo_y_rehace_su_fragmento(db: DB, embedder):
    short = "A short abstract about diffusion."
    long = short + " It adds a full sentence with the numbers that the short one leaves out."
    pid = upsert(db, PaperMeta(title=TITLE, doi="10.1234/abcd.1", abstract=short))
    assert db.val("SELECT text_hash FROM papers WHERE id=?", (pid,)) == text_hash(short)
    ensure_abstracts(db, embedder, [pid])
    upsert(db, PaperMeta(title=TITLE, doi="10.1234/abcd.1", abstract=short + " Minor."))  # casi igual: no se cambia
    assert papers.get(db, pid)["abstract"] == short
    assert db.val("SELECT count(*) FROM chunks WHERE paper_id=? AND kind='abstract'", (pid,)) == 1
    upsert(db, PaperMeta(title=TITLE, doi="10.1234/abcd.1", abstract=long))
    row = db.one("SELECT abstract, text_hash FROM papers WHERE id=?", (pid,))
    assert (row["abstract"], row["text_hash"]) == (long, text_hash(long))
    assert db.val("SELECT count(*) FROM chunks WHERE paper_id=? AND kind='abstract'", (pid,)) == 0
    upsert(db, PaperMeta(title=TITLE, doi="10.1234/abcd.1", abstract=short))  # y el corto no vuelve
    assert papers.get(db, pid)["abstract"] == long


def test_abstract_nuevo_no_cambia_la_huella_si_hay_texto_completo(db: DB):
    pid = upsert(db, PaperMeta(title=TITLE, doi="10.1234/abcd.1", abstract="Corto."))
    db.run("UPDATE papers SET fulltext=1, text_hash='huelladelpdf' WHERE id=?", (pid,))
    upsert(db, PaperMeta(title=TITLE, doi="10.1234/abcd.1", abstract="Un abstract bastante más largo que el anterior, con detalle."))
    assert db.val("SELECT text_hash FROM papers WHERE id=?", (pid,)) == "huelladelpdf"


def test_un_identificador_que_ya_es_de_otro_paper_no_se_pisa(db: DB):
    one = upsert(db, PaperMeta(title="El primero de los dos trabajos", doi="10.1234/uno.1"))
    two = upsert(db, PaperMeta(title="El segundo de los dos trabajos", arxiv_id="2101.00001", openalex_id="W2"))
    # Una ficha confusa: el DOI del primero con el arXiv y el OpenAlex del segundo.
    assert upsert(db, PaperMeta(title="Mezcla", doi="10.1234/uno.1", arxiv_id="2101.00001", openalex_id="W2")) == one
    assert db.one("SELECT arxiv_id, openalex_id FROM papers WHERE id=?", (one,))["arxiv_id"] is None
    assert db.one("SELECT arxiv_id FROM papers WHERE id=?", (two,))["arxiv_id"] == "2101.00001"
    # Por título encuentra el segundo, pero el DOI ya es del primero.
    assert upsert(db, PaperMeta(title="El segundo de los dos trabajos", s2_id="s2-2")) == two
    assert count(db) == 2


def test_public_y_get_many_respetan_el_orden(db: DB):
    a = upsert(db, PaperMeta(title="Primer trabajo de la lista", authors=["Ana Pérez", "Luis Gil"], year=2020))
    b = upsert(db, PaperMeta(title="Segundo trabajo de la lista"))
    got = papers.get_many(db, [b, 999, a])
    assert [p["id"] for p in got] == [b, a]
    assert got[1]["label"] == "Pérez y Gil 2020" and got[1]["fulltext"] is False and got[1]["in_library"] is False
    assert json.dumps(got)  # la ficha es JSON tal cual
    assert papers.get(db, 999) is None and papers.get_many(db, []) == []


@pytest.mark.parametrize(("authors", "year", "expected"), [
    ([], 2023, "Anónimo 2023"),
    ([], None, "Anónimo"),
    (["Cheng Chi"], 2023, "Chi 2023"),
    (["Cheng Chi", "Siyuan Feng"], 2023, "Chi y Feng 2023"),
    (["Cheng Chi", "Siyuan Feng", "Yilun Du"], 2023, "Chi et al. 2023"),
    (["Cheng Chi", "Siyuan Feng", "Yilun Du"], None, "Chi et al."),
    (["Google DeepMind"], 2024, "DeepMind 2024"),
    (["Madonna"], None, "Madonna"),
])
def test_label(authors: list[str], year: int | None, expected: str):
    assert label(authors, year) == expected
