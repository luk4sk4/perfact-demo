"""Llamadas a Claude por la suscripción: `claude -p` (Claude Code headless).

Sin clave de API: `claude` usa la sesión iniciada con `claude auth login`. Cada llamada
es un proceso aislado (sin herramientas, sin MCP, sin CLAUDE.md, sin guardar sesión)
que recibe un mensaje por stdin y devuelve JSON validado contra un esquema.

Tres protecciones para la suscripción:
- caché: la misma entrada no se paga dos veces (tabla `llm_cache`);
- cola: como mucho `concurrency` llamadas a la vez y `max_calls_per_hour` por hora;
- pausa: si Claude responde que se alcanzó el límite, todas las llamadas esperan.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import os
import re
import subprocess
import time
from dataclasses import dataclass
from typing import Any

from .config import Paths, claude_bin
from .db import DB, dumps, now

log = logging.getLogger(__name__)

# Sube este número al cambiar un prompt o un esquema: invalida la caché de ese propósito.
PROMPT_VERSION = 1


class LLMError(RuntimeError):
    pass


class UsageLimit(LLMError):
    """La suscripción (o el tope propio) no deja hacer más llamadas por ahora."""

    def __init__(self, message: str, retry_at: float):
        super().__init__(message)
        self.retry_at = retry_at


@dataclass
class Reply:
    data: dict[str, Any]
    cached: bool


def child_env() -> dict[str, str]:
    env = dict(os.environ)
    # Garantiza que se usa la suscripción y nunca la API de pago.
    env.pop("ANTHROPIC_API_KEY", None)
    env.pop("ANTHROPIC_AUTH_TOKEN", None)
    if not env.get("CLAUDE_CODE_OAUTH_TOKEN"):
        env.pop("CLAUDE_CODE_OAUTH_TOKEN", None)
    return env


_LIMIT = re.compile(r"usage limit|rate limit|limit reached|too many requests|overloaded|429|529", re.I)
_RESET = re.compile(r"resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?", re.I)


def reset_time(message: str, at: float) -> float | None:
    """«Your limit resets at 3pm» → instante en que se puede volver a llamar."""
    m = _RESET.search(message)
    if not m:
        return None
    hour, minute, ampm = int(m.group(1)), int(m.group(2) or 0), (m.group(3) or "").lower()
    if ampm == "pm" and hour < 12:
        hour += 12
    if ampm == "am" and hour == 12:
        hour = 0
    if hour > 23 or minute > 59:
        return None
    t = time.localtime(at)
    target = time.mktime((t.tm_year, t.tm_mon, t.tm_mday, hour, minute, 0, 0, 0, -1))
    return target + 86400 if target <= at else target


class Claude:
    def __init__(self, db: DB, paths: Paths):
        self.db = db
        self.paths = paths
        self._sem: asyncio.Semaphore | None = None
        self._sem_size = 0
        self._inflight: dict[str, asyncio.Future] = {}
        self.paused_until = 0.0
        self.pause_reason = ""
        self._backoff = 60.0

    # --- estado, para la barra de la web -------------------------------------------

    def status(self) -> dict[str, Any]:
        hour_ago = now() - 3600
        calls = self.db.val("SELECT count(*) FROM llm_usage WHERE ts>?", (hour_ago,)) or 0
        day = self.db.one("SELECT count(*) c, coalesce(sum(input_tokens),0) i, coalesce(sum(output_tokens),0) o "
                          "FROM llm_usage WHERE ts>?", (now() - 86400,))
        return {
            "calls_last_hour": calls,
            "max_calls_per_hour": int(self.db.setting("max_calls_per_hour")),
            "calls_last_day": day["c"], "input_tokens_day": day["i"], "output_tokens_day": day["o"],
            "cached_answers": self.db.val("SELECT count(*) FROM llm_cache") or 0,
            "paused_until": self.paused_until if self.paused_until > now() else None,
            "pause_reason": self.pause_reason if self.paused_until > now() else "",
        }

    # --- llamada ------------------------------------------------------------------------

    async def call(self, purpose: str, system: str, prompt: str, schema: dict[str, Any], *,
                   tier: str = "fast", effort: str | None = None, images: list[bytes] | None = None,
                   use_cache: bool = True, timeout: float = 240.0) -> Reply:
        """Pide a Claude un JSON con la forma de `schema`.

        `tier`: fast | smart (qué modelo). `effort`: cuánto razona antes de contestar; por
        defecto poco en las lecturas (copiar citas no lo necesita y tarda la mitad) y medio
        al escribir.
        """
        model = str(self.db.setting("model_smart" if tier == "smart" else "model_fast"))
        effort = effort or ("medium" if tier == "smart" else "low")
        key = hashlib.sha256(dumps([
            PROMPT_VERSION, purpose, model, effort, system, prompt, schema,
            [hashlib.sha256(i).hexdigest() for i in images or []],
        ]).encode()).hexdigest()
        if use_cache:
            row = self.db.one("SELECT response FROM llm_cache WHERE key=?", (key,))
            if row:
                return Reply(json.loads(row["response"]), cached=True)
            # Dos peticiones iguales a la vez: la segunda espera a la primera.
            if key in self._inflight:
                return Reply(await asyncio.shield(self._inflight[key]), cached=True)
        future: asyncio.Future = asyncio.get_running_loop().create_future()
        self._inflight[key] = future
        try:
            data = await self._call_with_limits(purpose, model, effort, system, prompt, schema, images, timeout)
            self.db.run("INSERT OR REPLACE INTO llm_cache(key, purpose, model, response, created_at) "
                        "VALUES(?,?,?,?,?)", (key, purpose, model, dumps(data), now()))
            future.set_result(data)
            return Reply(data, cached=False)
        except BaseException as exc:
            future.set_exception(exc)
            future.exception()  # marcada como vista: nadie más tiene por qué esperarla
            raise
        finally:
            self._inflight.pop(key, None)

    async def _call_with_limits(self, purpose, model, effort, system, prompt, schema, images, timeout) -> dict:
        size = max(1, int(self.db.setting("concurrency")))
        if self._sem is None or self._sem_size != size:
            self._sem, self._sem_size = asyncio.Semaphore(size), size
        async with self._sem:
            for attempt in range(3):
                await self._wait_turn()
                started = now()
                try:
                    data, usage = await asyncio.to_thread(
                        self._spawn, model, effort, system, prompt, schema, images, timeout)
                except UsageLimit as exc:
                    self._log(purpose, model, started, {}, False, str(exc))
                    self.paused_until, self.pause_reason = exc.retry_at, str(exc)
                    self._backoff = min(self._backoff * 2, 1800)
                    if attempt == 2 or exc.retry_at - now() > 300:
                        raise  # no se deja una petición colgada más de cinco minutos
                    continue
                except LLMError as exc:
                    self._log(purpose, model, started, {}, False, str(exc))
                    if attempt == 2:
                        raise
                    await asyncio.sleep(1.5 * (attempt + 1))
                    continue
                self._backoff = 60.0
                self._log(purpose, model, started, usage, True, None)
                return data
        raise LLMError("sin respuesta")  # pragma: no cover

    async def _wait_turn(self) -> None:
        wait = self.paused_until - now()
        if wait > 300:
            raise UsageLimit(self.pause_reason, self.paused_until)
        if wait > 0:
            await asyncio.sleep(wait)
        cap = int(self.db.setting("max_calls_per_hour"))
        rows = self.db.all("SELECT ts FROM llm_usage WHERE ts>? ORDER BY ts", (now() - 3600,))
        if len(rows) >= cap:
            retry = rows[len(rows) - cap]["ts"] + 3600
            raise UsageLimit(f"Tope propio de {cap} llamadas por hora alcanzado (se cambia en Ajustes).", retry)

    def _log(self, purpose: str, model: str, started: float, usage: dict, ok: bool, error: str | None) -> None:
        self.db.run(
            "INSERT INTO llm_usage(ts, purpose, model, input_tokens, output_tokens, duration_ms, ok, error) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (started, purpose, model,
             (usage.get("input_tokens") or 0) + (usage.get("cache_creation_input_tokens") or 0)
             + (usage.get("cache_read_input_tokens") or 0),
             usage.get("output_tokens") or 0, int((now() - started) * 1000), int(ok), error))

    def command(self, model: str, effort: str, system: str, schema: dict[str, Any]) -> list[str]:
        return [
            claude_bin(), "-p",
            "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
            "--model", model,
            "--effort", effort,
            "--system-prompt", system,
            "--json-schema", json.dumps(schema, ensure_ascii=False),
            "--tools", "",  # sin herramientas: solo lee lo que se le pasa
            "--strict-mcp-config",  # sin servidores MCP
            "--setting-sources", "",  # sin CLAUDE.md, hooks ni ajustes del usuario
            "--permission-mode", "dontAsk",
            "--disable-slash-commands",
            "--no-session-persistence",
        ]

    def _spawn(self, model: str, effort: str, system: str, prompt: str, schema: dict, images: list[bytes] | None,
               timeout: float) -> tuple[dict, dict]:
        content: list[dict[str, Any]] = [
            {"type": "image", "source": {"type": "base64", "media_type": "image/png",
                                         "data": base64.b64encode(img).decode()}}
            for img in images or []
        ]
        content.append({"type": "text", "text": prompt})
        message = json.dumps({"type": "user", "message": {"role": "user", "content": content}}) + "\n"
        try:
            proc = subprocess.run(
                self.command(model, effort, system, schema), input=message.encode("utf-8"),
                capture_output=True, cwd=self.paths.work, env=child_env(), timeout=timeout,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except subprocess.TimeoutExpired:
            raise LLMError(f"Claude no respondió en {timeout:.0f} s") from None
        except FileNotFoundError:
            raise LLMError("No encuentro el comando `claude`. Instala Claude Code e inicia sesión "
                           "con `claude auth login`.") from None
        return parse_stream(proc.stdout.decode("utf-8", "replace"),
                            proc.stderr.decode("utf-8", "replace"), proc.returncode, self._backoff)


def parse_stream(stdout: str, stderr: str, returncode: int | None, backoff: float = 60.0) -> tuple[dict, dict]:
    """Saca el resultado de la salida `stream-json`. Devuelve (datos, uso de tokens)."""
    result: dict | None = None
    for line in stdout.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get("type") == "result":
            result = event
    if result is None:
        detail = (stderr.strip() or stdout.strip())[-400:]
        if _LIMIT.search(detail):
            raise UsageLimit(detail, reset_time(detail, now()) or now() + backoff)
        if "login" in detail.lower() or "authenticat" in detail.lower():
            raise LLMError("Claude Code no tiene sesión iniciada: ejecuta `claude auth login`.")
        raise LLMError(f"claude terminó con código {returncode}: {detail}")
    text = str(result.get("result") or "")
    if result.get("is_error") or result.get("subtype") != "success":
        status = result.get("api_error_status")
        if status in (429, 529) or _LIMIT.search(text):
            raise UsageLimit(text or "Límite de uso alcanzado.", reset_time(text, now()) or now() + backoff)
        if status == 401 or "login" in text.lower():
            raise LLMError("Claude Code no tiene sesión iniciada: ejecuta `claude auth login`.")
        raise LLMError(text or f"Claude no pudo terminar ({result.get('subtype')}).")
    data = result.get("structured_output")
    if not isinstance(data, dict):
        start, end = text.find("{"), text.rfind("}")
        try:
            data = json.loads(text[start:end + 1]) if 0 <= start < end else None
        except ValueError:
            data = None
    if not isinstance(data, dict):
        raise LLMError("La respuesta de Claude no trae el JSON pedido.")
    return data, result.get("usage") or {}
