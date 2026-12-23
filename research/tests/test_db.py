"""db: migraciones, transacciones y ajustes."""

from __future__ import annotations

import sqlite3

import pytest

from perfact.config import DEFAULTS, Paths
from perfact.db import DB, MIGRATIONS, dumps, loads


def test_migrar_una_sola_vez(paths: Paths, db: DB):
    assert db.val("PRAGMA user_version") == len(MIGRATIONS)
    db.run("INSERT INTO settings(key, value) VALUES('language', '\"en\"')")
    again = DB(paths.db)  # reabrir no vuelve a crear las tablas ni borra nada
    assert again.val("PRAGMA user_version") == len(MIGRATIONS)
    assert again.setting("language") == "en"
    assert again.val("PRAGMA foreign_keys") == 1 and again.val("PRAGMA journal_mode") == "wal"


def test_tx_deshace_todo_si_falla(db: DB):
    with pytest.raises(RuntimeError):
        with db.tx() as c:
            c.execute("INSERT INTO reviews(name, created_at) VALUES('a', 0)")
            with db.tx() as inner:  # anidada: misma transacción
                inner.execute("INSERT INTO reviews(name, created_at) VALUES('b', 0)")
            raise RuntimeError("fallo a mitad")
    assert db.val("SELECT count(*) FROM reviews") == 0
    with db.tx() as c:
        c.execute("INSERT INTO reviews(name, created_at) VALUES('c', 0)")
    assert [r["name"] for r in db.all("SELECT name FROM reviews")] == ["c"]


def test_ajustes_por_defecto_tipos_y_claves_desconocidas(db: DB):
    assert db.settings() == DEFAULTS
    db.set_settings({"concurrency": "3", "language": "en", "inventada": 1})
    assert db.setting("concurrency") == 3 and db.setting("language") == "en"
    assert "inventada" not in db.settings() and db.setting("inventada") is None
    assert db.val("SELECT count(*) FROM settings WHERE key<>'texts_id'") == 2
    with pytest.raises(ValueError):
        db.set_settings({"concurrency": "muchas"})
    assert db.setting("concurrency") == 3


def test_borrar_un_paper_arrastra_lo_suyo_y_el_indice_de_texto(db: DB):
    pid = db.run("INSERT INTO papers(title, title_key, added_at) VALUES('T', 't', 0)").lastrowid
    db.run("INSERT INTO chunks(paper_id, kind, ord, text) VALUES(?, 'fulltext', 0, 'grasping deformable objects')", (pid,))
    match = "SELECT count(*) FROM chunks_fts WHERE chunks_fts MATCH ?"
    assert db.val(match, ('"grasp"',)) == 1  # porter: grasping → grasp
    db.run("DELETE FROM papers WHERE id=?", (pid,))
    assert db.val("SELECT count(*) FROM chunks") == 0
    assert db.val(match, ('"grasp"',)) == 0
    with pytest.raises(sqlite3.IntegrityError):
        db.run("INSERT INTO chunks(paper_id, kind, ord, text) VALUES(999, 'fulltext', 0, 'x')")


def test_loads_y_dumps():
    assert loads(None, []) == [] and loads("", 3) == 3 and loads("{roto", {}) == {}
    assert loads(dumps({"á": [1, 2]})) == {"á": [1, 2]}
    assert dumps({"á": [1, 2]}) == '{"á":[1,2]}'
