"""Piezas falsas que comparten los tests: Claude, embeddings, OpenAlex/arXiv y PDFs de prueba.

Ningún test lanza `claude`, sale a la red ni descarga el modelo de embeddings: hay un
cerrojo (`sin_mundo_real`) que hace fallar al que lo intente.
"""

from __future__ import annotations

import asyncio
import copy
import functools
import hashlib
import inspect
import re
import subprocess
import time
import zlib
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

import httpx
import numpy as np
import pymupdf
import pytest

from perfact import papers, prompts
from perfact.config import EMBED_DIM, Paths
from perfact.core import Perfact, build
from perfact.db import DB
from perfact.llm import Claude, Reply
from perfact.papers import PaperMeta
from perfact.sources import Fetcher

# --- cerrojos ---------------------------------------------------------------------------------


class _AsyncioRapido:
    """`asyncio` con un `sleep` que no espera: reintentos y ritmos por servidor, al instante."""

    def __init__(self) -> None:
        self.slept: list[float] = []

    def __getattr__(self, name: str) -> Any:
        return getattr(asyncio, name)

    async def sleep(self, delay: float, result: Any = None) -> Any:
        self.slept.append(delay)
        await asyncio.sleep(0)
        return result


@pytest.fixture(autouse=True)
def sleeps(monkeypatch: pytest.MonkeyPatch) -> _AsyncioRapido:
    """Las esperas de `sources` y `llm` no tardan; el test puede mirar cuánto se pidió esperar."""
    fast = _AsyncioRapido()
    monkeypatch.setattr("perfact.sources.asyncio", fast)
    monkeypatch.setattr("perfact.llm.asyncio", fast)
    return fast


@pytest.fixture(autouse=True)
def sin_mundo_real(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ni proceso `claude`, ni red, ni modelo de embeddings: quien lo intente, falla."""

    class SinProceso:
        def __getattr__(self, name: str) -> Any:
            return getattr(subprocess, name)

        def run(self, *args: Any, **kwargs: Any) -> None:
            raise AssertionError("un test intentó lanzar el comando `claude`")

    async def no_network(self: Any, request: httpx.Request) -> None:
        raise AssertionError(f"un test intentó salir a la red: {request.url}")

    def no_model(self: Any) -> None:
        raise AssertionError("un test intentó cargar el modelo de embeddings")

    monkeypatch.setattr("perfact.llm.subprocess", SinProceso())
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", no_network)
    monkeypatch.setattr("perfact.embed.Embedder._load", no_model)
    monkeypatch.delenv("PERFACT_DATA", raising=False)


# --- embeddings ---------------------------------------------------------------------------------

_VACIAS = set("the a an of and or for to in on with by is are we this that it from as at do does over".split())


class FakeEmbedder:
    """Bolsa de palabras con hash: vectores unitarios de 384, parecidos si comparten palabras."""

    def passages(self, texts: Any) -> np.ndarray:
        if not len(texts):
            return np.zeros((0, EMBED_DIM), dtype=np.float32)
        return np.stack([self.query(t) for t in texts])

    def query(self, text: str) -> np.ndarray:
        v = np.zeros(EMBED_DIM, dtype=np.float32)
        for word in set(re.findall(r"[a-z0-9]+", text.lower())) - _VACIAS:
            v[zlib.crc32(word.encode()) % EMBED_DIM] += 1.0
        if not v.any():
            v[0] = 1.0
        return v / np.linalg.norm(v)


# --- Claude ---------------------------------------------------------------------------------------


@dataclass
class Call:
    """Lo que recibe la función que hace de Claude en un test."""

    purpose: str
    system: str
    prompt: str
    tier: str = "fast"
    effort: str | None = None
    images: list[bytes] = field(default_factory=list)
    model: str | None = None

    @property
    def paper(self) -> str:
        """Título del paper del que trata la llamada."""
        m = re.search(r"^PAPER: (.*?) — ", self.prompt, re.M)
        return m.group(1) if m else ""

    @property
    def fulltext(self) -> bool:
        return "SOURCE: abstract +" in self.prompt


Handler = Callable[[Call], dict[str, Any]]


class FakeClaude:
    """La interfaz de `perfact.llm.Claude` sin proceso: cada propósito tiene su función.

    Guarda en caché como el de verdad (misma entrada, misma salida, sin volver a llamar)
    y cuenta las llamadas nuevas (`calls`) y las reutilizadas (`reused`) por propósito.
    """

    def __init__(self, handlers: dict[str, Handler] | None = None):
        self.handlers: dict[str, Handler] = dict(handlers or {})
        self.calls: Counter[str] = Counter()
        self.reused: Counter[str] = Counter()
        self.log: list[Call] = []
        self._cache: dict[str, dict[str, Any]] = {}

    def on(self, purpose: str, handler: Handler) -> FakeClaude:
        self.handlers[purpose] = handler
        return self

    async def call(self, purpose: str, system: str, prompt: str, schema: dict[str, Any], *,
                   tier: str = "fast", effort: str | None = None, images: list[bytes] | None = None,
                   use_cache: bool = True, timeout: float = 240.0) -> Reply:
        key = repr((purpose, system, prompt, tier, effort, [hashlib.sha256(i).hexdigest() for i in images or []]))
        if use_cache and key in self._cache:
            self.reused[purpose] += 1
            return Reply(copy.deepcopy(self._cache[key]), cached=True)
        handler = self.handlers.get(purpose)
        if handler is None:
            raise AssertionError(f"llamada a Claude que el test no esperaba: {purpose}")
        self.calls[purpose] += 1
        call = Call(purpose, system, prompt, tier, effort, list(images or []))
        self.log.append(call)
        data = handler(call)
        if inspect.isawaitable(data):
            data = await data
        self._cache[key] = copy.deepcopy(data)
        return Reply(copy.deepcopy(data), cached=False)

    def status(self) -> dict[str, Any]:
        return {"calls_last_hour": sum(self.calls.values()), "max_calls_per_hour": 400,
                "calls_last_day": sum(self.calls.values()), "input_tokens_day": 0, "output_tokens_day": 0,
                "cached_answers": len(self._cache), "paused_until": None, "pause_reason": ""}

    def last(self, purpose: str) -> Call:
        return next(c for c in reversed(self.log) if c.purpose == purpose)


_PURPOSES = [
    (prompts.PLAN_SCHEMA, "plan"), (prompts.EVIDENCE_SCHEMA, "read"), (prompts.ANSWER_SCHEMA, "write"),
    (prompts.SUPPORT_SCHEMA, "check"), (prompts.EXTRACT_SCHEMA, "extract"), (prompts.CHAT_SCHEMA, "chat"),
    (prompts.EQUATION_SCHEMA, "equation"),
]


def script_spawn(claude: Claude, handlers: dict[str, Handler]) -> Counter[str]:
    """Sustituye `_spawn` del Claude de verdad: caché, cola y límites reales, sin proceso.

    Devuelve el contador de procesos «lanzados» por propósito.
    """
    spawned: Counter[str] = Counter()

    def spawn(model: str, effort: str, system: str, prompt: str, schema: dict[str, Any],
              images: list[bytes] | None, timeout: float) -> tuple[dict[str, Any], dict[str, int]]:
        purpose = next(name for known, name in _PURPOSES if known == schema)
        spawned[purpose] += 1
        data = handlers[purpose](Call(purpose, system, prompt, effort=effort, images=list(images or []), model=model))
        return copy.deepcopy(data), {"input_tokens": 100, "output_tokens": 20}

    claude._spawn = spawn  # type: ignore[method-assign]
    return spawned


# --- OpenAlex y arXiv -----------------------------------------------------------------------------


def inverted(text: str | None) -> dict[str, list[int]] | None:
    """Un abstract tal como lo da OpenAlex: {palabra: [posiciones]}."""
    if not text:
        return None
    index: dict[str, list[int]] = {}
    for i, word in enumerate(text.split()):
        index.setdefault(word, []).append(i)
    return index


def oa_work(wid: str, title: str, abstract: str | None = None, *, year: int = 2023, date: str | None = None,
            authors: tuple[str, ...] = ("Ana Pérez",), venue: str | None = None, venue_type: str = "journal",
            doi: str | None = None, arxiv: str | None = None, cited: int = 0, refs: tuple[str, ...] = (),
            oa_pdf: str | None = None, kind: str = "article") -> dict[str, Any]:
    """Una ficha de OpenAlex con lo que PERFACT lee de ella."""
    landing = f"https://arxiv.org/abs/{arxiv}" if arxiv else (f"https://doi.org/{doi}" if doi else None)
    primary = {"landing_page_url": landing, "pdf_url": None,
               "source": {"display_name": venue, "type": venue_type} if venue else None}
    return {
        "id": f"https://openalex.org/{wid}", "doi": f"https://doi.org/{doi}" if doi else None,
        "display_name": title, "publication_year": year, "publication_date": date or f"{year}-06-01",
        "authorships": [{"author": {"display_name": a}} for a in authors],
        "primary_location": primary,
        "best_oa_location": {"pdf_url": oa_pdf, "landing_page_url": landing} if oa_pdf else None,
        "open_access": {"is_oa": bool(oa_pdf), "oa_url": oa_pdf},
        "cited_by_count": cited, "referenced_works_count": len(refs),
        "abstract_inverted_index": inverted(abstract), "type": kind, "locations": [primary],
        "referenced_works": [f"https://openalex.org/{r}" for r in refs],
    }


def arxiv_atom(entries: list[dict[str, Any]]) -> str:
    """Respuesta Atom de la API de arXiv."""
    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">']
    for e in entries:
        out.append("<entry>")
        out.append(f"<id>{escape(e.get('url') or 'http://arxiv.org/abs/' + e['id'])}</id>")
        out.append(f"<published>{e.get('published', '2023-03-07')}T17:00:00Z</published>")
        out.append(f"<title>{escape(e['title'])}</title>")
        out.append(f"<summary>{escape(e.get('summary', ''))}</summary>")
        out += [f"<author><name>{escape(a)}</name></author>" for a in e.get("authors", [])]
        if e.get("doi"):
            out.append(f"<arxiv:doi>{escape(e['doi'])}</arxiv:doi>")
        if e.get("journal"):
            out.append(f"<arxiv:journal_ref>{escape(e['journal'])}</arxiv:journal_ref>")
        out.append("</entry>")
    out.append("</feed>")
    return "\n".join(out)


class FakeWeb:
    """OpenAlex, arXiv y Crossref de mentira detrás de un `httpx.MockTransport`."""

    def __init__(self) -> None:
        self.works: list[dict[str, Any]] = []  # lo que devuelve cualquier búsqueda de OpenAlex
        self.known: dict[str, dict[str, Any]] = {}  # fichas por id (W…), aunque no salgan al buscar
        self.refs: dict[str, list[dict[str, Any]]] = {}  # id → lo que cita
        self.citing: dict[str, list[dict[str, Any]]] = {}  # id → quién lo cita
        self.arxiv: list[dict[str, Any]] = []
        self.crossref: list[dict[str, Any]] = []  # lo que devuelve cualquier búsqueda de Crossref
        self.requests: list[httpx.Request] = []
        self.fail: dict[str, httpx.Response] = {}  # host → respuesta de error fija
        self.files: dict[str, bytes] = {}  # URL → contenido (descargas de PDF)
        self.json: dict[str, Any] = {}  # ruta → respuesta JSON de cualquier otra API (DBnomics…)
        self.text: dict[str, str] = {}  # ruta → respuesta de texto (el CSV de Eurostat…)

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self.handler))

    def hits(self, host: str) -> int:
        return sum(1 for r in self.requests if r.url.host == host)

    def _all(self) -> dict[str, dict[str, Any]]:
        return {w["id"].rsplit("/", 1)[-1]: w for w in self.works} | self.known

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        host = request.url.host
        if host in self.fail:
            return self.fail[host]
        if str(request.url) in self.files:
            return httpx.Response(200, content=self.files[str(request.url)])
        if request.url.path in self.text:
            return httpx.Response(200, text=self.text[request.url.path])
        if request.url.path in self.json:
            return httpx.Response(200, json=self.json[request.url.path])
        if host == "api.openalex.org":
            return httpx.Response(200, json={"results": self._openalex(request)},
                                  headers={"X-RateLimit-Remaining-USD": "0.08", "X-RateLimit-Limit-USD": "0.1"})
        if host == "api.crossref.org":
            return httpx.Response(200, json={"message": {"items": self.crossref}})
        if host == "export.arxiv.org":
            ident = request.url.params.get("id_list")
            found = [e for e in self.arxiv if ident is None or e["id"] == ident]
            return httpx.Response(200, text=arxiv_atom(found))
        return httpx.Response(404, text="no existe")

    def _openalex(self, request: httpx.Request) -> list[dict[str, Any]]:
        params = request.url.params
        flt = params.get("filter", "")
        if "search" in params or "search.semantic" in params:
            since = flt.removeprefix("from_publication_date:") if flt.startswith("from_publication_date:") else ""
            return [w for w in self.works if w["publication_date"] >= since]
        kind, _, value = flt.partition(":")
        if kind == "openalex":
            return [w for wid, w in self._all().items() if wid in value.split("|")]
        if kind == "cited_by":
            return self.refs.get(value, [])
        if kind == "cites":
            return self.citing.get(value, [])
        if kind == "doi":
            value = value.lower()
            if value.startswith("10.48550/arxiv."):
                ident = value.removeprefix("10.48550/arxiv.")
                return [w for w in self._all().values() if ident in str(w["primary_location"]["landing_page_url"])]
            return [w for w in self._all().values() if (w.get("doi") or "").lower().endswith("/" + value)]
        if kind == "title.search":
            key = papers.title_key(value)
            return [w for w in self._all().values() if papers.title_key(w["display_name"]) == key]
        return []


# --- PDFs de prueba -------------------------------------------------------------------------------


class PdfBuilder:
    """Escribe un PDF línea a línea: el test decide dónde se corta cada línea y cada página."""

    def __init__(self) -> None:
        self.doc = pymupdf.open()
        self.page: pymupdf.Page
        self.y = 0.0
        self.new_page()

    def new_page(self) -> PdfBuilder:
        self.page = self.doc.new_page()
        self.y = 80.0
        return self

    def line(self, text: str, size: float = 10, gap: float = 0, x: float = 72) -> PdfBuilder:
        self.y += gap
        self.page.insert_text((x, self.y), text, fontsize=size)
        self.y += size * 1.4
        return self

    def lines(self, *texts: str) -> PdfBuilder:
        for text in texts:
            self.line(text)
        return self

    def heading(self, text: str) -> PdfBuilder:
        return self.line(text, size=11, gap=14)

    def stamp(self, text: str) -> PdfBuilder:
        """Texto suelto al pie (el sello de arXiv), sin mover el cursor."""
        self.page.insert_text((72, 800), text, fontsize=8)
        return self

    def build(self) -> bytes:
        return self.doc.tobytes()


TITLE_A = "Diffusion Policy for Visuomotor Robot Manipulation"
ABSTRACT_A = ("We present a diffusion policy for visuomotor robot manipulation that models actions with a conditional "
              "denoising process. Across twelve manipulation tasks the diffusion policy improves the average success "
              "rate by 46.9% over behavior cloning baselines. Experiments on a real robot arm confirm the improvement.")
UR5_SENTENCE = ("On the real UR5 robot the diffusion policy reached a success rate of 95% over 20 trials per task, "
                "compared with 55% for the LSTM-GMM baseline.")


@functools.cache
def sample_pdf() -> bytes:
    """El paper A en dos páginas: título grande, sello de arXiv, Abstract, 1, 3, 4 y References.

    Hay una palabra partida con guion a final de línea («manipu-/lation») y una frase que
    empieza al final de la página 1 y termina en la 2.
    """
    b = PdfBuilder()
    b.stamp("arXiv:2303.04137v5 [cs.RO] 14 Mar 2024")
    b.line(TITLE_A, size=18)
    b.line("Cheng Chi, Siyuan Feng, Yilun Du", gap=6)
    b.heading("Abstract")
    b.lines("We present a diffusion policy for visuomotor robot manipu-",
            "lation that models actions with a conditional denoising process.",
            "Across twelve manipulation tasks the diffusion policy improves",
            "the average success rate by 46.9% over behavior cloning baselines.",
            "Experiments on a real robot arm confirm the improvement.")
    b.heading("1 Introduction")
    b.lines("Behavior cloning is the standard way to learn manipulation skills",
            "from human demonstrations, but it struggles with multimodal actions.",
            "A diffusion policy instead refines noise into an action sequence,",
            "which keeps several modes alive. The policy was evaluated on")
    b.new_page()
    b.line("twelve manipulation tasks with a real robot arm and in simulation.")
    b.heading("3 Visuomotor Policy Learning")
    b.lines("The policy observes two camera images and the robot state, and it",
            "predicts a sequence of sixteen future end-effector actions.")
    b.heading("4 Experiments")
    b.lines("On the real UR5 robot the diffusion policy reached a success rate",
            "of 95% over 20 trials per task, compared with 55% for the LSTM-GMM",
            "baseline. In simulation the gap was smaller but consistent across",
            "all twelve tasks. Each simulated task was run with three seeds.")
    b.heading("References")
    b.line("[1] P. Florence and C. Lynch. Implicit behavioral cloning. In")
    b.line("12. Robotics and Automation Letters", gap=12)
    b.line("[2] J. Ho, A. Jain and P. Abbeel. Denoising diffusion models. 2020.", gap=12)
    return b.build()


def plain_pdf(title: str, body: str, *, banner: str | None = None, title_size: float = 18) -> bytes:
    """Un PDF de una página sin DOI ni arXiv: título, y el cuerpo repartido en líneas de 10 palabras."""
    b = PdfBuilder()
    if banner:
        b.line(banner, size=24)
    b.line(title, size=title_size, gap=6)
    words = body.split()
    for i in range(0, len(words), 10):
        b.line(" ".join(words[i:i + 10]), gap=14 if i == 0 else 0)
    return b.build()


FILLER = ("Legged robots must keep their balance while walking over stairs, gravel and wet grass, where contact "
          "forces change quickly and perception is unreliable. This document describes a controller that was "
          "trained entirely in simulation with randomized terrain and transferred to hardware without any "
          "additional tuning. The controller receives joint positions, joint velocities and the orientation of "
          "the base, and it outputs target positions for the twelve actuated joints at fifty hertz. During two "
          "hours of outdoor trials the robot recovered from every push that was applied by the operators.")


# --- el escenario común: una pregunta de sí o no y cuatro papers ------------------------------------

QUESTION = "¿Mejora la diffusion policy la manipulación robótica frente a behavior cloning?"
ENGLISH = "Does diffusion policy improve robot manipulation over behavior cloning?"
PLAN = {"language": "es", "english_question": ENGLISH, "yes_no": True,
        "queries": ["diffusion policy robot manipulation", "denoising diffusion visuomotor imitation",
                    "behavior cloning manipulation comparison"]}

TITLE_B = "Behavior Cloning Baselines Remain Competitive for Robot Manipulation"
ABSTRACT_B = ("We revisit behavior cloning for robot manipulation and compare it with a diffusion policy under an equal "
              "tuning budget. With careful tuning, behavior cloning matches the diffusion policy on 7 of 9 simulated "
              "manipulation tasks. We find no significant improvement from diffusion in these tasks.")
TITLE_C = "A Survey of Diffusion Policy Methods for Robot Manipulation"
ABSTRACT_C = ("This survey reviews diffusion policy methods for robot manipulation and behavior cloning. Most surveyed "
              "works report that diffusion policy improves manipulation success over behavior cloning, although "
              "evaluation protocols differ widely.")
TITLE_D = "Legged Locomotion over Rough Terrain with Reinforcement Learning"
ABSTRACT_D = ("A quadruped learns to walk over stairs and gravel with reinforcement learning in simulation and "
              "transfers to hardware without further tuning.")


def scenario_works() -> list[dict[str, Any]]:
    return [
        oa_work("W101", TITLE_A, ABSTRACT_A, year=2023, authors=("Cheng Chi", "Siyuan Feng", "Yilun Du"),
                venue="arXiv (Cornell University)", venue_type="repository", arxiv="2303.04137", cited=900,
                refs=("W10", "W11", "W12", "W13")),
        oa_work("W102", TITLE_B, ABSTRACT_B, year=2022, authors=("Pete Florence", "Corey Lynch"),
                venue="Conference on Robot Learning", venue_type="conference", doi="10.5555/corl.2022.17", cited=300),
        oa_work("W103", TITLE_C, ABSTRACT_C, year=2024, authors=("Ana Wolf",),
                venue="IEEE Transactions on Robotics", doi="10.1109/TRO.2024.3350001", cited=50, kind="review"),
        oa_work("W104", TITLE_D, ABSTRACT_D, year=2021, authors=("Joonho Lee", "Marco Hutter"),
                venue="Science Robotics", doi="10.1126/scirobotics.abc5986", cited=1200),
    ]


CLAIM_A = "La diffusion policy mejora la tasa de éxito media un 46,9 % frente a behavior cloning."
QUOTE_A = "the diffusion policy improves the average success rate by 46.9% over behavior cloning baselines"
CLAIM_A_UR5 = "En el robot UR5 real alcanza un 95 % de éxito en 20 repeticiones por tarea, frente al 55 % de LSTM-GMM."
CLAIM_B = "Con ajuste cuidadoso, behavior cloning iguala a la diffusion policy en 7 de 9 tareas simuladas."
QUOTE_B = "behavior cloning matches the diffusion policy on 7 of 9 simulated manipulation tasks"
CLAIM_C = "La mayoría de los trabajos revisados informa de mejora frente a behavior cloning."
QUOTE_C = "Most surveyed works report that diffusion policy improves manipulation success over behavior cloning"

S1 = "Sí en la mayoría de las pruebas: la tasa de éxito media sube un 46,9 % frente a behavior cloning."
S1_FULL = "Sí: sube un 46,9 % de media y llega al 95 % de éxito en un robot UR5 real, frente al 55 % de LSTM-GMM."
S2 = "Con un ajuste cuidadoso, behavior cloning iguala a la diffusion policy en 7 de 9 tareas simuladas."
S3 = "Todas las revisiones coinciden en que la mejora es general."
S_SIN_PRUEBA = "La diffusion policy necesita menos demostraciones."
S_FALSA = "La mejora se mantiene en cualquier robot comercial."


def _study(kind: str, real: str = "unclear", baselines: str = "unclear", trials: str = "unclear",
           code: str = "unclear", setup: str = "") -> dict[str, str]:
    return {"type": kind, "real_robot": real, "baselines": baselines, "trials_reported": trials,
            "code_available": code, "setup_quote": setup}


def passage_with(prompt: str, fragment: str) -> str:
    """Id del pasaje ([P3]) que contiene `fragment`."""
    for pid, text in re.findall(r"^\[(P\d+)\] \(.*?\)\n(.*)$", prompt, re.M):
        if fragment in text:
            return pid
    return "P1"


def scenario_read(call: Call) -> dict[str, Any]:
    """Lo que «lee» Claude de cada paper del escenario (con una cita inventada en A y otra en C)."""
    if call.paper == TITLE_A and call.fulltext:
        return {
            "relevance": 10,
            "findings": [{"claim": CLAIM_A, "quote": QUOTE_A, "passage": "P1"},
                         {"claim": CLAIM_A_UR5, "quote": UR5_SENTENCE, "passage": passage_with(call.prompt, "UR5")}],
            "stance": "yes", "stance_quote": "On the real UR5 robot the diffusion policy reached a success rate of 95%",
            "stance_passage": passage_with(call.prompt, "UR5"),
            "study": _study("real_robot_experiment", "yes", "yes", "yes",
                            setup="Each simulated task was run with three seeds."),
            "missing": {"importance": 0, "what": ""}}
    if call.paper == TITLE_A:
        return {
            "relevance": 9,
            "findings": [{"claim": CLAIM_A, "quote": QUOTE_A, "passage": "P1"},
                         {"claim": "Reduce a la mitad el tiempo de entrenamiento.",
                          "quote": "training time is reduced by half compared with every baseline", "passage": "P1"}],
            "stance": "yes", "stance_quote": "Experiments on a real robot arm confirm the improvement.",
            "stance_passage": "P1",
            "study": _study("real_robot_experiment", "yes", "yes"),
            "missing": {"importance": 3, "what": "Las cifras por tarea y el número de repeticiones"}}
    if call.paper == TITLE_B:
        return {
            "relevance": 8, "findings": [{"claim": CLAIM_B, "quote": QUOTE_B, "passage": "[P1]"}],
            "stance": "no", "stance_quote": "We find no significant improvement from diffusion in these tasks.",
            "stance_passage": "P1",
            "study": _study("simulation_experiment", baselines="yes", trials="yes", code="yes"),
            "missing": {"importance": 2, "what": "Qué tareas y con qué presupuesto de ajuste."}}
    if call.paper == TITLE_C:
        return {
            "relevance": 6, "findings": [{"claim": CLAIM_C, "quote": QUOTE_C, "passage": "P1"}],
            "stance": "yes", "stance_quote": "Every surveyed work agrees that diffusion is strictly better.",
            "stance_passage": "P1", "study": _study("survey_or_review"),
            "missing": {"importance": 1, "what": "Qué trabajos compara"}}
    return {"relevance": 1, "findings": [], "stance": "not_addressed", "stance_quote": "", "stance_passage": "",
            "study": _study("other"), "missing": {"importance": 0, "what": ""}}


def evidence_items(prompt: str) -> list[dict[str, str]]:
    """Las evidencias [E1]… que recibe el paso de escribir."""
    return [{"id": i, "tag": tag, "claim": claim, "quote": quote} for i, tag, claim, quote in
            re.findall(r'^\[(E\d+)\] \((.*?)\)\n  claim: (.*)\n  quote: "(.*)"$', prompt, re.M)]


def scenario_write(call: Call) -> dict[str, Any]:
    """Cinco frases: tres buenas, una con una evidencia que no existe y una que las citas no sostienen."""
    items = evidence_items(call.prompt)

    def ids(*fragments: str) -> list[str]:
        return [e["id"] for f in fragments for e in items if f in e["claim"]]

    return {"short": "Sí, con matices", "sentences": [
        {"text": S1_FULL if ids("UR5") else S1, "evidence": ids("46,9", "UR5")},
        {"text": S2, "evidence": ids("7 de 9")},
        {"text": S3, "evidence": ids("trabajos revisados")},
        {"text": S_SIN_PRUEBA, "evidence": ["E99"]},
        {"text": S_FALSA, "evidence": ids("46,9")},
    ]}


def sentences_to_check(prompt: str) -> list[tuple[int, str]]:
    return [(int(n), text) for n, text in re.findall(r"^(\d+)\. SENTENCE: (.*)$", prompt, re.M)]


def scenario_check(call: Call) -> dict[str, Any]:
    verdicts = []
    for n, text in sentences_to_check(call.prompt):
        if text == S_FALSA:
            verdicts.append({"n": n, "verdict": "unsupported", "reason": "La cita no habla de robots comerciales."})
        elif text == S3:
            verdicts.append({"n": n, "verdict": "partial", "reason": "La cita dice «la mayoría», no «todas»."})
        else:
            verdicts.append({"n": n, "verdict": "supported", "reason": ""})
    return {"verdicts": verdicts}


def scenario_handlers() -> dict[str, Handler]:
    return {"plan": lambda call: copy.deepcopy(PLAN), "read": scenario_read, "write": scenario_write,
            "check": scenario_check}


# --- montaje --------------------------------------------------------------------------------------


@pytest.fixture
def paths(tmp_path: Path) -> Paths:
    return Paths(tmp_path / "data")


@pytest.fixture
def db(paths: Paths) -> DB:
    return DB(paths.db)


@pytest.fixture
def embedder() -> FakeEmbedder:
    return FakeEmbedder()


@pytest.fixture
def web() -> FakeWeb:
    return FakeWeb()


@pytest.fixture
def claude() -> FakeClaude:
    return FakeClaude()


@pytest.fixture
def perfact(paths: Paths, db: DB, web: FakeWeb, claude: FakeClaude) -> Perfact:
    """PERFACT entero con Claude, embeddings y red de mentira, en una carpeta de datos temporal."""
    a = build(paths, claude=claude, embedder=FakeEmbedder(), fetcher=Fetcher(db, web.client()))  # type: ignore[arg-type]
    a.fetcher.db = a.db
    a.library.find_pdfs = None  # sin Unpaywall ni Semantic Scholar de verdad; cada test pone el suyo
    return a


def build_with_real_claude(paths: Paths, web: FakeWeb, handlers: dict[str, Handler]) -> tuple[Perfact, Counter[str]]:
    """PERFACT con el `Claude` de verdad (caché y límites reales) y solo `_spawn` sustituido."""
    db = DB(paths.db)
    real = Claude(db, paths)
    spawned = script_spawn(real, handlers)
    a = build(paths, claude=real, embedder=FakeEmbedder(), fetcher=Fetcher(db, web.client()))  # type: ignore[arg-type]
    real.db = a.fetcher.db = a.db
    return a, spawned


def add_paper(db: DB, title: str, abstract: str | None = None, **fields: Any) -> int:
    return papers.upsert(db, PaperMeta(title=title, abstract=abstract, **fields))


async def wait_run(db: DB, run_id: int, timeout: float = 20.0) -> dict[str, Any]:
    """Espera a que termine un análisis (corre como tarea de asyncio) y devuelve su fila."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        row = db.one("SELECT * FROM runs WHERE id=?", (run_id,))
        if row["status"] != "running":
            return dict(row)
        await asyncio.sleep(0.01)
    raise AssertionError(f"el análisis {run_id} no terminó en {timeout} s")
