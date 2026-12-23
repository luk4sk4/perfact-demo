"""Monta las piezas de PERFACT una sola vez y las comparte."""

from __future__ import annotations

from dataclasses import dataclass

from .alerts import Alerts
from .analysis import Analyzer
from .chat import Chat
from .config import Paths, paths
from .data import DBnomics
from .db import DB
from .embed import Embedder
from .graph import Graphs
from .library import Library
from .llm import Claude
from .search import Searcher
from .sources import Arxiv, Crossref, Fetcher, OpenAlex, SemanticScholar
from .tables import Tables
from .writing import Writing
from .zotero import Zotero


@dataclass
class Perfact:
    paths: Paths
    db: DB
    claude: Claude
    embedder: Embedder
    fetcher: Fetcher
    openalex: OpenAlex
    arxiv: Arxiv
    s2: SemanticScholar
    searcher: Searcher
    analyzer: Analyzer
    library: Library
    tables: Tables
    chat: Chat
    graphs: Graphs
    alerts: Alerts
    zotero: Zotero
    writing: Writing


def build(p: Paths | None = None, *, claude: Claude | None = None, embedder: Embedder | None = None,
          fetcher: Fetcher | None = None) -> Perfact:
    """`claude`, `embedder` y `fetcher` se pueden sustituir en los tests."""
    p = p or paths()
    db = DB(p.db)
    claude = claude or Claude(db, p)
    embedder = embedder or Embedder(p)
    fetcher = fetcher or Fetcher(db)
    openalex, arxiv, s2 = OpenAlex(fetcher, db), Arxiv(fetcher), SemanticScholar(fetcher, db)
    searcher = Searcher(db, embedder, claude, openalex, arxiv, s2, Crossref(fetcher))
    library = Library(db, p, embedder, fetcher, openalex, arxiv)
    return Perfact(p, db, claude, embedder, fetcher, openalex, arxiv, s2, searcher,
                 Analyzer(db, embedder, claude, searcher), library,
                 Tables(db, embedder, claude), Chat(db, p, embedder, claude), Graphs(db, embedder, openalex),
                 Alerts(db, embedder, searcher), Zotero(db, library), Writing(db, embedder, claude, searcher, library, DBnomics(fetcher)))
