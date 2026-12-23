"""pdf: palabras, secciones, identidad y los rectángulos de una cita."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pymupdf
import pytest
from conftest import ABSTRACT_A, FILLER, TITLE_A, UR5_SENTENCE, PdfBuilder, plain_pdf, sample_pdf

from perfact import pdf
from perfact.pdf import PdfError, build_document, join_words, make_chunks

# --- palabras hechas a mano -----------------------------------------------------------------------


def words_from(lines: list[tuple[str, int]], page: int = 1) -> list[pdf.Word]:
    """Líneas (texto, bloque) → palabras como las da PyMuPDF."""
    out: list[pdf.Word] = []
    for n, (text, block) in enumerate(lines):
        for i, word in enumerate(text.split()):
            out.append((page, 72.0 + 40 * i, 80.0 + 14 * n, 108.0 + 40 * i, 90.0 + 14 * n, word, block, n))
    return out


def body(n_lines: int, block: int, word: str = "palabra") -> list[tuple[str, int]]:
    return [(" ".join(f"{word}{i}" for i in range(10)), block) for _ in range(n_lines)]


def test_join_words_cose_las_palabras_partidas():
    words = words_from([("robot manipu-", 0), ("lation with a state-of-the-art long- horizon planner and multi-", 0),
                        ("Task learning for pick-", 0), ("and-place", 0)])
    assert join_words(words, 0, len(words)) == ("robot manipulation with a state-of-the-art long- horizon planner and "
                                                "multi- Task learning for pickand-place")
    assert join_words(words, 0, 2) == "robot manipu-"  # la continuación queda fuera del rango: no se cose


def test_secciones_por_sus_titulos():
    lines = [("A Paper About Grasping With Tactile Sensing", 0), *body(5, 1),
             ("Abstract", 2), *body(5, 3),
             ("I. I NTRODUCTION", 4), *body(5, 5),
             ("2. Related Work", 6), *body(5, 7),
             ("3 Tactile Servoing Controller", 8), *body(5, 9),
             ("4.1 Experimental Setup", 10), *body(5, 11),
             ("V. RESULTS AND DISCUSSION", 12), *body(5, 13),
             ("Conclusion", 14), *body(5, 15),
             ("REFERENCES", 16), *body(5, 17)]
    chunks = make_chunks(words_from(lines))
    assert [c["section"] for c in chunks] == [
        None, "Abstract", "Introduction", "Related work", "Tactile servoing controller", "Experimental setup",
        "Results", "Conclusion", "Referencias"]
    assert [c["ord"] for c in chunks] == list(range(9))
    assert chunks[2]["text"].startswith("I. I NTRODUCTION palabra0")  # el título abre su fragmento
    assert all(c["w_end"] > c["w_start"] for c in chunks)
    assert chunks[0]["w_start"] == 0 and chunks[-1]["w_end"] == sum(len(t.split()) for t, _ in lines)


def test_una_linea_numerada_de_la_bibliografia_no_abre_seccion():
    numbered = "12. Robotics and Automation Letters"
    in_body = make_chunks(words_from([("1 Introduction", 0), *body(5, 1), (numbered, 2), *body(5, 3)]))
    assert [c["section"] for c in in_body] == ["Introduction", "Robotics and automation letters"]
    in_refs = make_chunks(words_from([("References", 0), *body(5, 1), (numbered, 2), *body(5, 3),
                                      ("7 Results", 4), *body(5, 5)]))
    assert [c["section"] for c in in_refs] == ["Referencias", "Results"]  # un título conocido sí cierra la bibliografía
    assert "12. Robotics and Automation Letters" in in_refs[0]["text"]


def test_frases_que_parecen_titulos_pero_no_lo_son():
    lines = [("Introduction", 0), *body(4, 1),
             ("3 Robots were used in total.", 2),  # acaba en punto
             ("12 trials per task and method", 2),  # empieza en minúscula tras el número
             ("Results were better than expected in most of the tasks tested here", 2),  # más de 8 palabras
             ("2 Further Considerations", 2)]  # mismo bloque que la línea anterior: no es un título
    assert [c["section"] for c in make_chunks(words_from(lines))] == ["Introduction"]


def test_fragmentos_de_unas_260_palabras_sin_partir_bloques():
    blocks = [line for b in range(9) for line in body(10, b)]  # nueve bloques de 100 palabras
    chunks = make_chunks(words_from(blocks))
    assert [c["w_end"] - c["w_start"] for c in chunks] == [300, 300, 300]
    one_block = make_chunks(words_from(body(100, 0)))  # un bloque de 1000 palabras: se corta por tamaño
    sizes = [c["w_end"] - c["w_start"] for c in one_block]
    assert sum(sizes) == 1000 and max(sizes) <= pdf.CHUNK_MAX and min(sizes[:-1]) >= pdf.CHUNK_WORDS
    assert [c["w_start"] for c in one_block[1:]] == [c["w_end"] for c in one_block[:-1]]  # sin huecos ni solapes


# --- un PDF de verdad -----------------------------------------------------------------------------


@pytest.fixture(scope="module")
def parsed() -> pdf.Parsed:
    return pdf.parse(sample_pdf())


@pytest.fixture(scope="module")
def doc(parsed: pdf.Parsed) -> pdf.Document:
    return build_document([list(w[:6]) for w in parsed.words], [list(s) for s in parsed.page_sizes])


def test_parse_identidad_y_paginas(parsed: pdf.Parsed):
    assert parsed.pages == 2 and parsed.page_sizes == [(595.0, 842.0), (595.0, 842.0)]
    assert parsed.title_guess == TITLE_A  # la letra más grande, no el sello de arXiv
    assert parsed.arxiv_id == "2303.04137" and parsed.doi is None
    assert len(parsed.sha) == 64 and parsed.sha == pdf.parse(sample_pdf()).sha
    assert {w[0] for w in parsed.words} == {1, 2} and len(parsed.words) > 80
    first = parsed.words[[w[5] for w in parsed.words].index("Diffusion")]
    assert first[0] == 1 and first[1] == 72.0 and first[3] > first[1] and first[4] > first[2]


def test_parse_secciones_del_pdf(parsed: pdf.Parsed):
    sections = [c["section"] for c in parsed.chunks]
    assert sections == [None, "Abstract", "Introduction", "Visuomotor policy learning", "Experiments", "Referencias"]
    by = {c["section"]: c for c in parsed.chunks}
    assert by["Abstract"]["text"] == "Abstract " + ABSTRACT_A  # «manipu-/lation» cosido
    assert (by["Abstract"]["page"], by["Experiments"]["page"]) == (1, 2)
    assert UR5_SENTENCE in by["Experiments"]["text"]
    assert "12. Robotics and Automation Letters" in by["Referencias"]["text"]  # no abrió sección
    assert by["Introduction"]["text"].endswith("with a real robot arm and in simulation.")  # sigue en la página 2
    for c in parsed.chunks:
        assert c["text"] == join_words(parsed.words, c["w_start"], c["w_end"])


def test_parse_saca_el_doi_de_la_primera_pagina():
    data = (PdfBuilder().line("Tactile Servoing for Deformable Objects", size=16)
            .line("IEEE Robotics and Automation Letters. https://doi.org/10.1109/LRA.2023.3270034.", gap=8)
            .lines(*[FILLER[i:i + 90] for i in range(0, len(FILLER), 90)]).build())
    parsed = pdf.parse(data)
    assert parsed.doi == "10.1109/lra.2023.3270034" and parsed.arxiv_id is None
    assert parsed.title_guess == "Tactile Servoing for Deformable Objects"


def covered(doc: pdf.Document, match: Any, rects: list[dict[str, Any]]) -> list[str]:
    """Palabras de la cita; comprueba que la caja de cada una cae dentro de un rectángulo de su página."""
    words = [w for w, off in zip(doc.words, doc.offsets, strict=True) if match.start <= off < match.end]
    for page, x0, y0, x1, y1, text in words:
        assert any(r["page"] == page and r["rect"][0] <= x0 + 0.2 and r["rect"][1] <= y0 + 0.2
                   and r["rect"][2] >= x1 - 0.2 and r["rect"][3] >= y1 - 0.2 for r in rects), text
    return [w[5] for w in words]


def test_cita_en_una_linea(doc: pdf.Document):
    quote = "Experiments on a real robot arm confirm the improvement."
    match = doc.find(quote)
    loc = doc.locate(match)
    assert loc["page"] == 1 and loc["page_size"] == [595.0, 842.0] and len(loc["rects"]) == 1
    assert covered(doc, match, loc["rects"]) == quote.split()
    x0, y0, x1, y1 = loc["rects"][0]["rect"]
    assert x0 == 72.0 and x1 - x0 > 150 and 8 < y1 - y0 < 20  # una línea de texto, no un bloque


def test_cita_que_salta_de_linea(doc: pdf.Document):
    quote = "the diffusion policy improves the average success rate by 46.9% over behavior cloning baselines"
    match = doc.find(quote)
    loc = doc.locate(match)
    assert [r["page"] for r in loc["rects"]] == [1, 1]
    assert covered(doc, match, loc["rects"]) == quote.split()[:-1] + ["baselines."]
    top, bottom = (r["rect"] for r in loc["rects"])
    assert bottom[1] > top[1] and bottom[0] == 72.0 and top[0] > 72.0  # empieza a media línea y sigue en la siguiente


def test_cita_con_palabra_partida_por_guion(doc: pdf.Document):
    match = doc.find("a diffusion policy for visuomotor robot manipulation that models actions")
    loc = doc.locate(match)
    assert len(loc["rects"]) == 2
    assert covered(doc, match, loc["rects"])[6:9] == ["manipu-", "lation", "that"]


def test_cita_que_salta_de_pagina(doc: pdf.Document):
    quote = "The policy was evaluated on twelve manipulation tasks with a real robot arm"
    match = doc.find(quote)
    loc = doc.locate(match)
    assert loc["page"] == 1 and [r["page"] for r in loc["rects"]] == [1, 2]
    assert covered(doc, match, loc["rects"]) == quote.split()
    assert loc["rects"][0]["rect"][1] > loc["rects"][1]["rect"][1]  # final de una página, principio de la otra


def test_cita_con_puntos_suspensivos_da_un_rectangulo_por_trozo(doc: pdf.Document):
    match = doc.find("We present a diffusion policy ... Each simulated task was run with three seeds")
    loc = doc.locate(match)
    assert [r["page"] for r in loc["rects"]] == [1, 2] and loc["page"] == 1


def test_find_busca_primero_en_el_fragmento_indicado(parsed: pdf.Parsed, doc: pdf.Document):
    quote = "twelve manipulation tasks"  # está en el abstract y en la introducción
    intro = next(c for c in parsed.chunks if c["section"] == "Introduction")
    first = doc.find(quote, min_chars=6)
    in_intro = doc.find(quote, intro["w_start"], intro["w_end"], min_chars=6)
    assert first.start < doc.offsets[intro["w_start"]] <= in_intro.start
    assert doc.locate(in_intro)["page"] == 2
    # si no está en ese fragmento, vale en cualquier otro sitio del paper
    assert doc.find("three seeds for each task", intro["w_start"], intro["w_end"], min_chars=6) is None
    assert doc.find("Each simulated task was run", intro["w_start"], intro["w_end"]).start > in_intro.start
    assert doc.find("the diffusion policy reached a success rate of 59%") is None
    last = parsed.chunks[-1]
    assert doc.find("Denoising diffusion models. 2020.", last["w_start"], last["w_end"]) is not None  # hasta el final


def test_page_text(doc: pdf.Document):
    assert doc.page_text(2).startswith("twelve manipulation tasks") and "UR5" not in doc.page_text(1)
    assert doc.page_text(3) == ""


def test_pdf_escaneado_roto_o_con_poco_texto():
    scanned = pymupdf.open()
    page = scanned.new_page()
    page.draw_rect(pymupdf.Rect(50, 50, 500, 700), fill=(0.8, 0.8, 0.8))  # una «foto» de la página, sin texto
    with pytest.raises(PdfError, match="escaneado"):
        pdf.parse(scanned.tobytes())
    with pytest.raises(PdfError, match="escaneado"):
        pdf.parse(PdfBuilder().line("Solo una portada con muy poco texto").build())
    with pytest.raises(PdfError, match="No se puede abrir"):
        pdf.parse(b"esto no es un PDF")
    with pytest.raises(PdfError, match="No se puede abrir"):
        pdf.parse(b"")


def test_pdf_con_contrasena():
    src = pymupdf.open(stream=plain_pdf("Un título para el documento", FILLER), filetype="pdf")
    locked = src.tobytes(encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="secreto", owner_pw="dueño")
    with pytest.raises(PdfError, match="contraseña"):
        pdf.parse(locked)


def test_titulo_de_los_metadatos_si_la_pagina_no_lo_da():
    doc = pymupdf.open(stream=plain_pdf("Corto", FILLER, title_size=10), filetype="pdf")
    doc.set_metadata({"title": "A Controller  for Legged Robots on Rough Terrain"})
    assert pdf.parse(doc.tobytes()).title_guess == "A Controller for Legged Robots on Rough Terrain"
    doc.set_metadata({"title": "manuscript_final_v3.pdf"})
    assert pdf.parse(doc.tobytes()).title_guess is None


def test_crop_png(tmp_path: Path):
    path = tmp_path / "a.pdf"
    path.write_bytes(sample_pdf())
    png = pdf.crop_png(str(path), 2, [60, 60, 400, 200])
    assert png.startswith(b"\x89PNG")
    pix = pymupdf.Pixmap(png)
    assert pix.width / pix.height == pytest.approx(340 / 140, rel=0.02) and pix.width > 340  # a más de 72 ppp
    clipped = pymupdf.Pixmap(pdf.crop_png(str(path), 1, [500, 700, 5000, 5000]))  # se recorta al borde de la página
    assert clipped.width / clipped.height == pytest.approx(95 / 142, rel=0.03)


@pytest.mark.parametrize(("page", "rect", "message"), [
    (2, [100, 100, 104, 300], "demasiado pequeña"),  # 4 puntos de ancho
    (2, [100, 100, 300, 105], "demasiado pequeña"),
    (2, [100, 100, 100, 100], "demasiado pequeña"),  # un clic sin arrastrar
    (2, [300, 300, 100, 100], "demasiado pequeña"),  # esquinas al revés
    (2, [900, 900, 1200, 1200], "demasiado pequeña"),  # fuera de la página
    (0, [60, 60, 400, 200], "no existe"),
    (3, [60, 60, 400, 200], "no existe"),
])
def test_crop_png_region_no_valida(tmp_path: Path, page: int, rect: list[float], message: str):
    path = tmp_path / "a.pdf"
    path.write_bytes(sample_pdf())
    with pytest.raises(PdfError, match=message):
        pdf.crop_png(str(path), page, rect)


def test_document_se_guarda_y_se_renueva_con_el_pdf(db, parsed: pdf.Parsed):
    assert pdf.document(db, 1) is None
    db.run("INSERT INTO papers(id, title, title_key, added_at, pdf_sha) VALUES(1, 'T', 't', 0, 'sha-1')")
    db.run("INSERT INTO paper_words(paper_id, words, page_sizes) VALUES(1, ?, '[[595, 842], [595, 842]]')",
           (pdf.pack_words(parsed.words),))
    first = pdf.document(db, 1)
    assert first.find("Each simulated task was run with three seeds") is not None
    assert pdf.document(db, 1) is first  # en memoria
    db.run("UPDATE papers SET pdf_sha='sha-2' WHERE id=1")
    assert pdf.document(db, 1) is not first  # otro PDF: se vuelve a leer
