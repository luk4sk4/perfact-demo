"""Ajustes de PERFACT: rutas, modelos y límites.

Lo que el usuario puede cambiar desde la web vive en la tabla `settings` de la base
de datos; aquí están los valores por defecto y las rutas, que salen del entorno.
"""

from __future__ import annotations

import os
import shutil
from dataclasses import dataclass, field
from pathlib import Path

# research/src/perfact/config.py → la raíz del repo, donde vive data/.
ROOT = Path(__file__).resolve().parents[3]

# Ajustes editables desde la web, con su valor por defecto.
DEFAULTS: dict[str, object] = {
    # Modelos (alias de Claude Code: haiku, sonnet, opus, fable).
    "model_fast": "haiku",  # lectura de cada paper: muchas llamadas, cortas
    "model_smart": "sonnet",  # síntesis, chat y ecuaciones
    # Límites de uso de la suscripción.
    "concurrency": 8,  # llamadas a Claude a la vez
    "max_calls_per_hour": 400,  # tope propio, por debajo del de la suscripción
    # Cuántos papers lee por pregunta.
    "papers_per_question": 12,
    # Enlace por el proxy de la universidad. {url} se sustituye por la URL del paper.
    "proxy_template": "",
    # Correo de contacto que pide Unpaywall para buscar PDF abiertos (opcional; sin cuenta).
    "contact_email": "",
    "s2_api_key": "",
    "openalex_api_key": "",
    # Zotero de escritorio (API local, sin clave).
    "zotero_url": "http://127.0.0.1:23119",
    # Cuenta de zotero.org: con clave se usa esta en vez del Zotero de escritorio.
    "zotero_api_key": "",
    "zotero_collection": "",  # clave de la colección donde entran los papers enviados; vacía, ninguna
    "language": "es",
    # Fuentes para un texto (pestaña Fuentes del editor): cuántas afirmaciones por análisis y papers por tema.
    "writing_max_claims": 8,
    "writing_papers_per_topic": 20,
}


@dataclass(frozen=True)
class Paths:
    data: Path
    db: Path = field(init=False)
    pdfs: Path = field(init=False)
    work: Path = field(init=False)  # carpeta vacía donde corre `claude -p`
    models: Path = field(init=False)
    crops: Path = field(init=False)

    def __post_init__(self) -> None:
        object.__setattr__(self, "db", self.data / "perfact.db")
        object.__setattr__(self, "pdfs", self.data / "pdfs")
        object.__setattr__(self, "work", self.data / "work")
        object.__setattr__(self, "models", self.data / "models")
        object.__setattr__(self, "crops", self.data / "crops")
        for p in (self.data, self.pdfs, self.work, self.models, self.crops):
            p.mkdir(parents=True, exist_ok=True)

    def pdf(self, sha: str) -> Path:
        """El PDF de un paper, por su huella. La ruta guardada en la base no vale si `data/` se mueve o se copia."""
        return self.pdfs / f"{sha}.pdf"


def paths() -> Paths:
    return Paths(Path(os.getenv("PERFACT_DATA") or ROOT / "data"))


def claude_bin() -> str:
    return os.getenv("CLAUDE_BIN") or shutil.which("claude") or "claude"


EMBED_MODEL = os.getenv("PERFACT_EMBED_MODEL", "BAAI/bge-small-en-v1.5")
EMBED_DIM = 384
HOST = os.getenv("PERFACT_HOST", "127.0.0.1")
PORT = int(os.getenv("PERFACT_PORT", "8471"))
