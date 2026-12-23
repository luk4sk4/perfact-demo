"""Los textos en la base: cambios desde un punto, choques y borrados."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from perfact import texts
from perfact.app import create_app
from perfact.core import Perfact
from perfact.db import DB


def test_cambios_choques_y_borrados(db: DB) -> None:
    one = texts.put(db, "doc.a1.text", '"Hola"', 0)
    two = texts.put(db, "doc.a1.meta", '{"title":"T"}', 0)
    assert one and two and two > one
    assert [i["key"] for i in texts.changes(db, one)["items"]] == ["doc.a1.meta"]

    assert texts.put(db, "doc.a1.text", '"De otro que no vio el cambio"', 0) is None  # no pisa
    assert texts.changes(db, 0)["items"][0]["value"] == '"Hola"'

    gone = texts.put(db, "doc.a1.text", None, one)
    assert texts.changes(db, two) == {"id": texts.changes(db, 0)["id"], "rev": gone,
                                      "items": [{"key": "doc.a1.text", "value": None, "rev": gone}]}


@pytest.mark.parametrize("key", ["settings", "doc.a.pending", "doc.a b.text", "doc.a.text; DROP", ""])
def test_solo_las_claves_del_editor(db: DB, key: str) -> None:
    with pytest.raises(ValueError):
        texts.put(db, key, "1", 0)


def test_por_la_api(perfact: Perfact) -> None:
    with TestClient(create_app(perfact), base_url="http://127.0.0.1:8471") as client:
        put = {"key": "doc.a1.text", "value": '"Hola"', "base": 0}
        assert client.put("/api/texts", json=put).json() == {"rev": 1}
        assert client.put("/api/texts", json=put).status_code == 409
        got = client.get("/api/texts?since=0").json()
        assert got["rev"] == 1 and len(got["id"]) == 16 and "texts_id" not in client.get("/api/settings").json()
