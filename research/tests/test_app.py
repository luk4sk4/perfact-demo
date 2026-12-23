"""La API: lo que la web necesita de cada respuesta."""
from __future__ import annotations

from conftest import add_paper, sample_pdf
from fastapi.testclient import TestClient

from perfact.app import create_app
from perfact.core import Perfact


def test_todo_paper_lleva_sus_enlaces(perfact: Perfact) -> None:
    """La web pinta «Traer PDF abierto» y el enlace por la universidad con `links`:
    un paper sin ellos rompía la vista de alertas y la hoja de citas de las tablas."""
    pid = add_paper(perfact.db, "Diffusion policy", "An abstract about diffusion.", doi="10.1234/x")
    table_id = perfact.tables.create("Prueba", [pid])
    perfact.db.set_settings({"proxy_template": "https://proxy.example.edu/login?url="})
    alert = perfact.db.run("INSERT INTO alerts(query, created_at) VALUES('diffusion', 0)").lastrowid
    perfact.db.run("INSERT INTO alert_hits(alert_id, paper_id, score, first_seen, seen) VALUES(?,?,0.8,0,0)", (alert, pid))

    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        row = client.get(f"/api/tables/{table_id}").json()["rows"][0]
        hit = client.get("/api/alerts").json()[0]["hits"][0]
        listed = client.get("/api/papers?scope=library").json()

    for paper in (row["paper"], hit, *listed):
        assert paper["links"]["direct"] == "https://doi.org/10.1234/x"
        assert paper["links"]["proxy"].startswith("https://proxy.example.edu/login?url=")


def test_otro_origen_no_entra(perfact: Perfact) -> None:
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        assert client.get("/api/status", headers={"Origin": "https://evil.example"}).status_code == 403
        assert client.get("/api/status").status_code == 200


def test_un_paper_de_arxiv_nunca_esta_cerrado(perfact: Perfact) -> None:
    """`open_pdf` decide si la web ofrece «Traer PDF abierto» o enseña el DOI para buscarlo a mano."""
    arxiv = add_paper(perfact.db, "Solo en arXiv", arxiv_id="2303.04137")
    oa = add_paper(perfact.db, "En un repositorio", doi="10.1/oa", oa_pdf_url="https://repo.example.org/a.pdf")
    closed = add_paper(perfact.db, "De pago", doi="10.1/closed")
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        links = {pid: client.get(f"/api/papers/{pid}").json()["links"]["open_pdf"] for pid in (arxiv, oa, closed)}
    assert links[arxiv] == "https://arxiv.org/pdf/2303.04137"
    assert links[oa] == "https://repo.example.org/a.pdf"
    assert links[closed] is None


async def test_el_pdf_se_abre_aunque_la_carpeta_de_datos_se_haya_movido(perfact: Perfact) -> None:
    """La base guarda la ruta del ordenador donde entró el PDF: en otro equipo no existe."""
    pid = (await perfact.library.ingest(sample_pdf(), origin="upload"))["paper_id"]
    perfact.db.run("UPDATE papers SET pdf_path='C:\\otro\\sitio.pdf' WHERE id=?", (pid,))
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        assert client.get(f"/api/papers/{pid}/pdf").content == sample_pdf()
