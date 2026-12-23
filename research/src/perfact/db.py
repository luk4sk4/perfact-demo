"""SQLite: esquema, migraciones y utilidades.

Una sola base de datos en `data/perfact.db` (modo WAL). Las migraciones son una lista
de bloques SQL que se aplican en orden; `PRAGMA user_version` guarda por cuál va.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from .config import DEFAULTS

MIGRATIONS: list[str] = [
    # 1 · esquema inicial
    """
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

    CREATE TABLE papers (
        id INTEGER PRIMARY KEY,
        doi TEXT, arxiv_id TEXT, s2_id TEXT, openalex_id TEXT,
        title TEXT NOT NULL, title_key TEXT NOT NULL,
        authors TEXT NOT NULL DEFAULT '[]',          -- JSON: ["Nombre Apellido", ...]
        year INTEGER, published TEXT, venue TEXT, abstract TEXT, tldr TEXT,
        citation_count INTEGER, reference_count INTEGER,
        pub_types TEXT NOT NULL DEFAULT '[]',
        url TEXT, oa_pdf_url TEXT,
        in_library INTEGER NOT NULL DEFAULT 0,       -- el usuario lo guardó
        fulltext INTEGER NOT NULL DEFAULT 0,         -- hay PDF analizado
        pdf_path TEXT, pdf_sha TEXT, pdf_pages INTEGER,
        pdf_origin TEXT,                             -- upload | zotero | open-access
        text_hash TEXT,                              -- huella del texto que se analiza
        zotero_key TEXT,
        added_at REAL NOT NULL, fulltext_at REAL
    );
    CREATE UNIQUE INDEX papers_doi ON papers(doi) WHERE doi IS NOT NULL;
    CREATE UNIQUE INDEX papers_arxiv ON papers(arxiv_id) WHERE arxiv_id IS NOT NULL;
    CREATE UNIQUE INDEX papers_s2 ON papers(s2_id) WHERE s2_id IS NOT NULL;
    CREATE UNIQUE INDEX papers_oa ON papers(openalex_id) WHERE openalex_id IS NOT NULL;
    CREATE INDEX papers_title ON papers(title_key);

    -- Palabras del PDF en orden de lectura, comprimidas: [[página, x0, y0, x1, y1, "texto"], ...]
    CREATE TABLE paper_words (
        paper_id INTEGER PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
        words BLOB NOT NULL,
        page_sizes TEXT NOT NULL                    -- JSON: [[ancho, alto], ...]
    );

    CREATE TABLE chunks (
        id INTEGER PRIMARY KEY,
        paper_id INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,                          -- abstract | fulltext
        ord INTEGER NOT NULL,
        page INTEGER,                                -- primera página (1..n)
        section TEXT,
        w_start INTEGER, w_end INTEGER,              -- rango en paper_words
        text TEXT NOT NULL,
        embedding BLOB
    );
    CREATE INDEX chunks_paper ON chunks(paper_id, kind, ord);
    CREATE VIRTUAL TABLE chunks_fts USING fts5(text, content='chunks', content_rowid='id',
                                               tokenize='porter unicode61');
    CREATE TRIGGER chunks_ai AFTER INSERT ON chunks BEGIN
        INSERT INTO chunks_fts(rowid, text) VALUES (new.id, new.text);
    END;
    CREATE TRIGGER chunks_ad AFTER DELETE ON chunks BEGIN
        INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.id, old.text);
    END;

    -- Preguntas y sus análisis. Cada re-análisis es un run nuevo que apunta al anterior.
    CREATE TABLE questions (
        id INTEGER PRIMARY KEY,
        text TEXT NOT NULL,
        mode TEXT NOT NULL,                          -- answer | consensus
        plan TEXT,                                   -- JSON del planificador
        paper_ids TEXT NOT NULL DEFAULT '[]',        -- JSON: papers que entran en el análisis
        created_at REAL NOT NULL
    );
    CREATE TABLE runs (
        id INTEGER PRIMARY KEY,
        question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
        parent_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
        status TEXT NOT NULL,                        -- running | collecting | done | error
        stage TEXT, error TEXT,
        result TEXT,                                 -- JSON completo de la respuesta
        diff TEXT,                                   -- JSON: qué cambió respecto al padre
        stats TEXT,                                  -- JSON: llamadas nuevas y reutilizadas
        created_at REAL NOT NULL, finished_at REAL
    );
    CREATE INDEX runs_question ON runs(question_id, id);

    -- Papers cuyo texto completo cambiaría una respuesta.
    CREATE TABLE wanted (
        question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
        paper_id INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        impact REAL NOT NULL, reason TEXT NOT NULL,
        PRIMARY KEY (question_id, paper_id)
    );

    -- Tablas de extracción.
    CREATE TABLE reviews (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, created_at REAL NOT NULL
    );
    CREATE TABLE review_papers (
        review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
        paper_id INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        ord INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (review_id, paper_id)
    );
    CREATE TABLE review_columns (
        id INTEGER PRIMARY KEY,
        review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
        name TEXT NOT NULL, instruction TEXT NOT NULL, ord INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE review_cells (
        column_id INTEGER NOT NULL REFERENCES review_columns(id) ON DELETE CASCADE,
        paper_id INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        value TEXT, quote TEXT, verified INTEGER NOT NULL DEFAULT 0,
        source TEXT,                                 -- fulltext | abstract
        chunk_id INTEGER, locator TEXT,              -- JSON para resaltar en el PDF
        source_hash TEXT,                            -- texto del paper con el que se rellenó
        status TEXT NOT NULL DEFAULT 'done',         -- done | not_found | rejected | error
        prev_value TEXT, prev_source TEXT,           -- lo que decía antes de re-analizar
        updated_at REAL NOT NULL,
        PRIMARY KEY (column_id, paper_id)
    );

    -- Chat con un PDF.
    CREATE TABLE chat_messages (
        id INTEGER PRIMARY KEY,
        paper_id INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        role TEXT NOT NULL,                          -- user | assistant
        content TEXT NOT NULL,                       -- JSON
        created_at REAL NOT NULL
    );
    CREATE INDEX chat_paper ON chat_messages(paper_id, id);

    -- Alertas: búsquedas guardadas que se repiten.
    CREATE TABLE alerts (
        id INTEGER PRIMARY KEY, query TEXT NOT NULL, english TEXT,
        created_at REAL NOT NULL, last_checked REAL, last_error TEXT
    );
    CREATE TABLE alert_hits (
        alert_id INTEGER NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
        paper_id INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        score REAL NOT NULL, first_seen REAL NOT NULL,
        seen INTEGER NOT NULL DEFAULT 0, baseline INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (alert_id, paper_id)
    );

    -- Respuestas de Claude ya pagadas: misma entrada, misma salida, cero llamadas.
    CREATE TABLE llm_cache (
        key TEXT PRIMARY KEY, purpose TEXT NOT NULL, model TEXT NOT NULL,
        response TEXT NOT NULL, created_at REAL NOT NULL
    );
    CREATE TABLE llm_usage (
        id INTEGER PRIMARY KEY, ts REAL NOT NULL, purpose TEXT NOT NULL, model TEXT NOT NULL,
        input_tokens INTEGER, output_tokens INTEGER, duration_ms INTEGER,
        ok INTEGER NOT NULL, error TEXT
    );
    CREATE INDEX llm_usage_ts ON llm_usage(ts);

    CREATE TABLE http_cache (
        key TEXT PRIMARY KEY, body TEXT NOT NULL, fetched_at REAL NOT NULL
    );
    """,
    # 2 · reunir los papers antes de analizar
    """
    -- 0: se analiza del tirón · 1: esperando a que el usuario reúna los papers · 2: ya los reunió
    ALTER TABLE questions ADD COLUMN collect INTEGER NOT NULL DEFAULT 0;
    -- JSON de la búsqueda: {"report": {...}, "scores": {"id": parecido}}. Se guarda para que
    -- «Hecho» no repita la búsqueda y la lista se pueda ordenar por parecido con la pregunta.
    ALTER TABLE questions ADD COLUMN found TEXT;
    """,
    # 3 · los papers tuyos de cada pregunta
    """
    -- JSON {"id del paper": ["added" | "fulltext", ...]}: los que añadiste tú a la lista y los que
    -- leyó a texto completo porque trajiste su PDF. Cada análisis dice qué pasó con cada uno.
    ALTER TABLE questions ADD COLUMN mine TEXT NOT NULL DEFAULT '{}';
    """,
    # 4 · los textos del editor, para verlos desde cualquier navegador (texts.py)
    """
    CREATE TABLE texts (
        key TEXT PRIMARY KEY, value TEXT,            -- NULL: borrado
        rev INTEGER NOT NULL UNIQUE, updated_at REAL NOT NULL
    );
    INSERT INTO settings(key, value) VALUES ('texts_id', '"' || lower(hex(randomblob(8))) || '"');
    """,
]


class DB:
    """Una conexión por hilo; las escrituras se serializan con un cerrojo."""

    def __init__(self, path: Path | str):
        self.path = str(path)
        self._local = threading.local()
        self._write = threading.RLock()
        self.migrate()

    @property
    def conn(self) -> sqlite3.Connection:
        c = getattr(self._local, "conn", None)
        if c is None:
            c = sqlite3.connect(self.path, timeout=30, isolation_level=None, check_same_thread=False)
            c.row_factory = sqlite3.Row
            c.execute("PRAGMA journal_mode=WAL")
            c.execute("PRAGMA foreign_keys=ON")
            c.execute("PRAGMA synchronous=NORMAL")
            self._local.conn = c
        return c

    def migrate(self) -> None:
        version = self.conn.execute("PRAGMA user_version").fetchone()[0]
        for i, sql in enumerate(MIGRATIONS[version:], start=version + 1):
            with self._write:  # el script abre y cierra su propia transacción
                self.conn.executescript(f"BEGIN;{sql};PRAGMA user_version={i};COMMIT;")

    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        """Bloque de escritura. Reentrante: los anidados van en la misma transacción."""
        with self._write:
            c = self.conn
            if c.in_transaction:
                yield c
                return
            c.execute("BEGIN IMMEDIATE")
            try:
                yield c
            except BaseException:
                c.execute("ROLLBACK")
                raise
            else:
                c.execute("COMMIT")

    def all(self, sql: str, params: Iterable[Any] = ()) -> list[sqlite3.Row]:
        return self.conn.execute(sql, tuple(params)).fetchall()

    def one(self, sql: str, params: Iterable[Any] = ()) -> sqlite3.Row | None:
        return self.conn.execute(sql, tuple(params)).fetchone()

    def val(self, sql: str, params: Iterable[Any] = ()) -> Any:
        row = self.one(sql, params)
        return row[0] if row else None

    def run(self, sql: str, params: Iterable[Any] = ()) -> sqlite3.Cursor:
        with self.tx() as c:
            return c.execute(sql, tuple(params))

    # --- ajustes -----------------------------------------------------------------

    def setting(self, key: str) -> Any:
        row = self.one("SELECT value FROM settings WHERE key=?", (key,))
        return json.loads(row[0]) if row else DEFAULTS.get(key)

    def settings(self) -> dict[str, Any]:
        stored = {r["key"]: json.loads(r["value"]) for r in self.all("SELECT * FROM settings")}
        return {**DEFAULTS, **{k: v for k, v in stored.items() if k in DEFAULTS}}

    def set_settings(self, values: dict[str, Any]) -> None:
        with self.tx() as c:
            for key, value in values.items():
                if key not in DEFAULTS:
                    continue
                kind = type(DEFAULTS[key])
                value = kind(value) if not isinstance(value, kind) else value
                c.execute("INSERT INTO settings(key, value) VALUES(?, ?) "
                          "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                          (key, json.dumps(value)))


def now() -> float:
    return time.time()


def loads(text: str | None, default: Any = None) -> Any:
    if not text:
        return default
    try:
        return json.loads(text)
    except ValueError:
        return default


def dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
