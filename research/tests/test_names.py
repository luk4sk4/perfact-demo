"""names: qué apellido se cita, con los casos reales que salieron mal."""

import pytest

from perfact.names import initials, split_name, surname
from perfact.papers import web_url
from perfact.zotero import bibtex, ris


@pytest.mark.parametrize(("name", "expected"), [
    ("Cheng Chi", "Chi"),
    ("Juan José Arnadillo Pérez", "Arnadillo Pérez"),
    ("Lucía Gorjón García", "Gorjón García"),
    ("Juan José Pérez", "Pérez"),
    ("Miguel Ángel García", "García"),
    ("Manuela Adelaida de Paz Báñez", "de Paz Báñez"),
    ("Bruno de Brito da Silva", "de Brito da Silva"),
    ("María del Carmen García López", "García López"),
    ("Pablo García de la Torre", "García de la Torre"),
    ("Ludwig van Beethoven", "van Beethoven"),
    ("John P. Garcia", "Garcia"),
    ("Michael Thomas Garcia", "Garcia"),
    ("Yann LeCun", "LeCun"),
    ("de la Fuente, Ana", "de la Fuente"),
    ("Plato", "Plato"),
])
def test_apellido(name: str, expected: str) -> None:
    assert surname(name) == expected


def test_bibtex_y_ris_con_apellidos_y_claves_ascii() -> None:
    paper = {"title": "Effects of the minimum wage", "authors": ["Manuela Adelaida de Paz Báñez"], "year": 2024,
             "venue": "Preprints.org", "doi": "10.1/x"}
    bib = bibtex([paper])
    assert bib.startswith("@misc{depazbanez2024effects,") and "author = {de Paz Báñez, Manuela Adelaida}" in bib
    assert "AU  - de Paz Báñez, Manuela Adelaida" in ris([paper])


def test_solo_enlaces_a_la_red_publica() -> None:
    assert web_url("https://arxiv.org/pdf/2303.04137") == "https://arxiv.org/pdf/2303.04137"
    for bad in ("javascript:alert(1)", "file:///etc/passwd", "http://127.0.0.1:8471/api", "http://192.168.1.1/x",
                "http://localhost/x", "", None):
        assert web_url(bad) is None


def test_iniciales() -> None:
    assert initials("Juan José Arnadillo Pérez") == "J. J."
    assert initials("Jean-Pierre Dupont") == "J.-P."
    assert split_name("Plato") == ("", "Plato")
