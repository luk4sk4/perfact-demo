"""Los textos del usuario, guardados en la base para verlos desde cualquier navegador.

El navegador trabaja con su copia (`localStorage`) y la iguala con esta (web/src/write/sync.ts).
Aquí solo hay claves con su valor (JSON opaco) y un número de cambio, `rev`: quien escribe dice
sobre qué `rev` lo hace y, si otro se adelantó, se rechaza en vez de pisarlo.
Un valor nulo es algo borrado: se guarda la marca para que los demás navegadores se enteren.
"""

from __future__ import annotations

import re
from typing import Any

from .db import DB, loads, now

KEY = re.compile(r"doc\.[^.\s]{1,60}\.(meta|text|sources|references|versions)|dictionary|dismissed|disabledRules")
MAX_CHARS = 4_000_000


def changes(db: DB, since: int) -> dict[str, Any]:
    """Lo cambiado después de `since`. `id` distingue esta base de otra: con otra, el navegador empieza de cero."""
    items = [dict(r) for r in db.all("SELECT key, value, rev FROM texts WHERE rev>? ORDER BY rev", (since,))]
    return {"id": loads(db.val("SELECT value FROM settings WHERE key='texts_id'")),
            "rev": items[-1]["rev"] if items else since, "items": items}


def put(db: DB, key: str, value: str | None, base: int) -> int | None:
    """Guarda y devuelve el `rev` nuevo, o None si la clave ya no va por `base`."""
    if not KEY.fullmatch(key):
        raise ValueError("Clave no válida.")
    if value is not None and len(value) > MAX_CHARS:
        raise ValueError("El texto es demasiado largo para guardarlo.")
    with db.tx() as c:
        row = c.execute("SELECT rev FROM texts WHERE key=?", (key,)).fetchone()
        if (row["rev"] if row else 0) != base:
            return None
        rev = c.execute("SELECT coalesce(max(rev), 0) + 1 FROM texts").fetchone()[0]
        c.execute("INSERT INTO texts(key, value, rev, updated_at) VALUES(?,?,?,?) "
                  "ON CONFLICT(key) DO UPDATE SET value=excluded.value, rev=excluded.rev, updated_at=excluded.updated_at",
                  (key, value, rev, now()))
    return rev
