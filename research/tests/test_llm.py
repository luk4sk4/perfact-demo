"""llm: caché, cola, tope por hora, pausa por límite y lectura de la salida de `claude -p`.

Se prueba el `Claude` de verdad con `_spawn` sustituido: no hay ningún proceso.
"""

from __future__ import annotations

import asyncio
import base64
import json
import subprocess
import threading
import time
from typing import Any

import pytest

from perfact.config import Paths
from perfact.db import DB, now
from perfact.llm import Claude, LLMError, UsageLimit, child_env, parse_stream, reset_time

SCHEMA = {"type": "object", "properties": {"echo": {"type": "string"}}, "required": ["echo"]}


class Spawns:
    """Hace de `_spawn`: apunta cada lanzamiento y contesta lo que diga `script` (o un eco)."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.script: list[Any] = []  # respuestas o excepciones, en orden; después, eco
        self.delay = 0.0
        self.running = 0
        self.peak = 0
        self._lock = threading.Lock()

    def __call__(self, model, effort, system, prompt, schema, images, timeout):
        with self._lock:
            self.calls.append({"model": model, "effort": effort, "system": system, "prompt": prompt, "images": images})
            step = self.script.pop(0) if self.script else None
            self.running += 1
            self.peak = max(self.peak, self.running)
        try:
            if self.delay:
                time.sleep(self.delay)
            if isinstance(step, BaseException):
                raise step
            return step or {"echo": prompt}, {"input_tokens": 100, "cache_read_input_tokens": 5, "output_tokens": 20}
        finally:
            with self._lock:
                self.running -= 1


@pytest.fixture
def spawns() -> Spawns:
    return Spawns()


@pytest.fixture
def real(db: DB, paths: Paths, spawns: Spawns) -> Claude:
    c = Claude(db, paths)
    c._spawn = spawns  # type: ignore[method-assign]
    return c


# --- caché ----------------------------------------------------------------------------------------


async def test_la_misma_entrada_no_se_paga_dos_veces(real: Claude, spawns: Spawns, db: DB):
    first = await real.call("read", "sys", "hola", SCHEMA)
    second = await real.call("read", "sys", "hola", SCHEMA)
    assert (first.cached, second.cached) == (False, True)
    assert first.data == second.data == {"echo": "hola"}
    assert len(spawns.calls) == 1
    assert db.val("SELECT count(*) FROM llm_cache") == 1
    assert db.val("SELECT count(*) FROM llm_usage") == 1  # la reutilizada no cuenta como llamada


async def test_la_cache_sobrevive_a_reabrir(real: Claude, spawns: Spawns, db: DB, paths: Paths):
    await real.call("read", "sys", "hola", SCHEMA)
    again = Claude(DB(paths.db), paths)
    again._spawn = spawns  # type: ignore[method-assign]
    assert (await again.call("read", "sys", "hola", SCHEMA)).cached is True
    assert len(spawns.calls) == 1


async def test_cualquier_cambio_en_la_entrada_falla_la_cache(real: Claude, spawns: Spawns, db: DB):
    await real.call("read", "sys", "hola", SCHEMA)
    variants = [
        lambda: real.call("read", "sys", "adiós", SCHEMA),  # otro mensaje
        lambda: real.call("read", "otro sistema", "hola", SCHEMA),
        lambda: real.call("write", "sys", "hola", SCHEMA),  # otro propósito
        lambda: real.call("read", "sys", "hola", SCHEMA, effort="high"),
        lambda: real.call("read", "sys", "hola", SCHEMA, tier="smart"),  # otro modelo (y otro esfuerzo)
        lambda: real.call("read", "sys", "hola", {**SCHEMA, "required": []}),
        lambda: real.call("read", "sys", "hola", SCHEMA, images=[b"png-1"]),
        lambda: real.call("read", "sys", "hola", SCHEMA, images=[b"png-2"]),  # otra imagen
    ]
    for n, variant in enumerate(variants, start=2):
        assert (await variant()).cached is False
        assert len(spawns.calls) == n
    # cada variante, repetida, sí sale de la caché
    for variant in variants:
        assert (await variant()).cached is True
    assert len(spawns.calls) == 9
    db.set_settings({"model_fast": "opus"})  # cambiar el modelo en Ajustes también invalida
    assert (await real.call("read", "sys", "hola", SCHEMA)).cached is False
    assert spawns.calls[-1]["model"] == "opus"


async def test_modelo_y_esfuerzo_por_defecto(real: Claude, spawns: Spawns):
    await real.call("read", "sys", "a", SCHEMA)
    await real.call("write", "sys", "b", SCHEMA, tier="smart")
    await real.call("chat", "sys", "c", SCHEMA, tier="smart", effort="low")
    assert [(c["model"], c["effort"]) for c in spawns.calls] == [("haiku", "low"), ("sonnet", "medium"), ("sonnet", "low")]


async def test_use_cache_false_vuelve_a_llamar(real: Claude, spawns: Spawns):
    await real.call("read", "sys", "hola", SCHEMA)
    assert (await real.call("read", "sys", "hola", SCHEMA, use_cache=False)).cached is False
    assert len(spawns.calls) == 2


async def test_dos_peticiones_iguales_a_la_vez_lanzan_un_proceso(real: Claude, spawns: Spawns):
    spawns.delay = 0.05
    replies = await asyncio.gather(*(real.call("read", "sys", "hola", SCHEMA) for _ in range(3)))
    assert len(spawns.calls) == 1
    assert sorted(r.cached for r in replies) == [False, True, True]
    assert all(r.data == {"echo": "hola"} for r in replies)


async def test_la_que_espera_recibe_tambien_el_error(real: Claude, spawns: Spawns):
    spawns.delay = 0.02
    spawns.script = [LLMError("roto"), LLMError("roto"), LLMError("roto")]
    results = await asyncio.gather(*(real.call("read", "sys", "hola", SCHEMA) for _ in range(2)),
                                   return_exceptions=True)
    assert [type(r) for r in results] == [LLMError, LLMError]
    assert len(spawns.calls) == 3  # tres intentos de la primera; la segunda no lanzó nada
    assert (await real.call("read", "sys", "hola", SCHEMA)).cached is False  # un fallo no se guarda


# --- cola y límites -------------------------------------------------------------------------------


async def test_como_mucho_concurrency_llamadas_a_la_vez(real: Claude, spawns: Spawns, db: DB):
    db.set_settings({"concurrency": 2})
    spawns.delay = 0.03
    await asyncio.gather(*(real.call("read", "sys", f"p{i}", SCHEMA) for i in range(7)))
    assert len(spawns.calls) == 7
    assert spawns.peak == 2


async def test_tope_propio_por_hora(real: Claude, spawns: Spawns, db: DB):
    db.set_settings({"max_calls_per_hour": 2})
    before = now()
    await real.call("read", "sys", "uno", SCHEMA)
    await real.call("read", "sys", "dos", SCHEMA)
    with pytest.raises(UsageLimit) as exc:
        await real.call("read", "sys", "tres", SCHEMA)
    assert "2 llamadas por hora" in str(exc.value)
    assert before + 3600 <= exc.value.retry_at <= now() + 3600  # cuando la más antigua cumpla una hora
    assert len(spawns.calls) == 2
    assert (await real.call("read", "sys", "uno", SCHEMA)).cached is True  # lo ya pagado sigue saliendo


async def test_el_tope_solo_mira_la_ultima_hora(real: Claude, spawns: Spawns, db: DB):
    db.set_settings({"max_calls_per_hour": 1})
    db.run("INSERT INTO llm_usage(ts, purpose, model, ok) VALUES(?, 'read', 'haiku', 1)", (now() - 3700,))
    assert (await real.call("read", "sys", "uno", SCHEMA)).cached is False


async def test_limite_de_la_suscripcion_pausa_y_se_ve_en_status(real: Claude, spawns: Spawns, db: DB):
    retry_at = now() + 3600
    spawns.script = [UsageLimit("Claude usage limit reached. Your limit resets at 3pm", retry_at)]
    with pytest.raises(UsageLimit) as exc:
        await real.call("read", "sys", "uno", SCHEMA)
    assert exc.value.retry_at == retry_at
    status = real.status()
    assert status["paused_until"] == retry_at
    assert "usage limit" in status["pause_reason"]
    # mientras dura la pausa no se lanza nada más
    with pytest.raises(UsageLimit):
        await real.call("read", "sys", "dos", SCHEMA)
    assert len(spawns.calls) == 1
    row = db.one("SELECT ok, error FROM llm_usage")
    assert row["ok"] == 0 and "usage limit" in row["error"]
    assert db.val("SELECT count(*) FROM llm_cache") == 0


async def test_pausa_corta_espera_y_reintenta(real: Claude, spawns: Spawns, sleeps):
    spawns.script = [UsageLimit("overloaded", now() + 5)]
    reply = await real.call("read", "sys", "uno", SCHEMA)
    assert reply.data == {"echo": "uno"} and len(spawns.calls) == 2
    assert any(4 < s <= 5 for s in sleeps.slept)


async def test_status_sin_pausa_cuando_ya_paso(real: Claude):
    real.paused_until, real.pause_reason = now() - 1, "antiguo"
    assert real.status()["paused_until"] is None and real.status()["pause_reason"] == ""


async def test_un_fallo_pasajero_se_reintenta(real: Claude, spawns: Spawns, db: DB):
    spawns.script = [LLMError("claude terminó con código 1")]
    assert (await real.call("read", "sys", "uno", SCHEMA)).data == {"echo": "uno"}
    assert [r["ok"] for r in db.all("SELECT ok FROM llm_usage ORDER BY id")] == [0, 1]


async def test_status_cuenta_llamadas_y_tokens(real: Claude, db: DB):
    await real.call("read", "sys", "uno", SCHEMA)
    await real.call("read", "sys", "dos", SCHEMA)
    await real.call("read", "sys", "dos", SCHEMA)
    status = real.status()
    assert status["calls_last_hour"] == status["calls_last_day"] == 2
    assert status["input_tokens_day"] == 210 and status["output_tokens_day"] == 40
    assert status["cached_answers"] == 2
    assert status["max_calls_per_hour"] == 400 and status["paused_until"] is None


# --- la salida de `claude -p` ---------------------------------------------------------------------


def stream(*events: dict[str, Any]) -> str:
    return "\n".join(json.dumps(e) for e in events)


INIT = {"type": "system", "subtype": "init", "tools": []}


def test_parse_stream_con_structured_output():
    out = stream(INIT, {"type": "assistant", "message": {"content": []}},
                 {"type": "result", "subtype": "success", "is_error": False, "result": "listo",
                  "structured_output": {"a": 1}, "usage": {"input_tokens": 7, "output_tokens": 3}})
    assert parse_stream(out, "", 0) == ({"a": 1}, {"input_tokens": 7, "output_tokens": 3})


def test_parse_stream_con_el_json_dentro_del_texto():
    out = "aviso que no es JSON\n" + stream(INIT, {
        "type": "result", "subtype": "success", "is_error": False,
        "result": 'Aquí va:\n```json\n{"a": {"b": [1, 2]}}\n```'})
    assert parse_stream(out, "", 0) == ({"a": {"b": [1, 2]}}, {})


def test_parse_stream_sin_json_en_la_respuesta():
    out = stream({"type": "result", "subtype": "success", "is_error": False, "result": "no tengo datos"})
    with pytest.raises(LLMError, match="JSON"):
        parse_stream(out, "", 0)
    out = stream({"type": "result", "subtype": "success", "is_error": False, "structured_output": [1, 2], "result": "[1, 2]"})
    with pytest.raises(LLMError, match="JSON"):
        parse_stream(out, "", 0)


def test_parse_stream_429_es_limite_de_uso():
    out = stream({"type": "result", "subtype": "success", "is_error": True, "api_error_status": 429,
                  "result": "API Error: Request rejected"})
    before = now()
    with pytest.raises(UsageLimit) as exc:
        parse_stream(out, "", 1, backoff=120.0)
    assert before + 120 <= exc.value.retry_at <= now() + 120


def test_parse_stream_limite_con_hora_de_vuelta():
    out = stream({"type": "result", "subtype": "error_during_execution", "is_error": True,
                  "result": "Claude usage limit reached. Your limit resets at 3pm"})
    with pytest.raises(UsageLimit) as exc:
        parse_stream(out, "", 1)
    back = time.localtime(exc.value.retry_at)
    assert (back.tm_hour, back.tm_min) == (15, 0) and 0 < exc.value.retry_at - now() <= 86400


def test_parse_stream_error_sin_limite():
    out = stream({"type": "result", "subtype": "error_max_turns", "is_error": True, "result": ""})
    with pytest.raises(LLMError, match="error_max_turns") as exc:
        parse_stream(out, "", 1)
    assert not isinstance(exc.value, UsageLimit)
    out = stream({"type": "result", "subtype": "success", "is_error": True, "api_error_status": 401, "result": "Unauthorized"})
    with pytest.raises(LLMError, match="claude auth login"):
        parse_stream(out, "", 1)


def test_parse_stream_sin_resultado_y_sin_sesion():
    with pytest.raises(LLMError, match="claude auth login") as exc:
        parse_stream("", "Invalid API key · Please run /login", 1)
    assert not isinstance(exc.value, UsageLimit)
    with pytest.raises(LLMError, match="claude auth login"):
        parse_stream("", "Error: not authenticated", 1)


def test_parse_stream_sin_resultado_y_limite_en_stderr():
    with pytest.raises(UsageLimit):
        parse_stream("", "Error: 429 Too Many Requests", 1)


def test_parse_stream_basura():
    with pytest.raises(LLMError, match="código 3") as exc:
        parse_stream("{esto no es json\nni esto\n[1, 2, 3]", "se rompió algo", 3)
    assert "se rompió algo" in str(exc.value) and not isinstance(exc.value, UsageLimit)


def at(hour: int, minute: int = 0) -> float:
    return time.mktime((2026, 1, 15, hour, minute, 0, 0, 0, -1))


@pytest.mark.parametrize(("message", "when", "expected"), [
    ("Your limit resets at 3pm", at(10), at(15)),
    ("Your limit resets at 3pm", at(16), at(15) + 86400),  # ya pasó: mañana
    ("limit reached, resets 9:30", at(8), at(9, 30)),
    ("resets at 12am", at(22), at(0) + 86400),
    ("resets at 12pm", at(9), at(12)),
    ("reset at 11:45 PM", at(9), at(23, 45)),
    ("resets at 17:05", at(9), at(17, 5)),
])
def test_reset_time(message: str, when: float, expected: float):
    assert reset_time(message, when) == expected


@pytest.mark.parametrize("message", ["Usage limit reached", "resets at 25", "resets at 10:75", "resets soon"])
def test_reset_time_sin_hora(message: str):
    assert reset_time(message, at(10)) is None


# --- el comando -----------------------------------------------------------------------------------


def test_command_aisla_el_proceso(real: Claude):
    cmd = real.command("haiku", "low", "eres un lector", SCHEMA)
    assert "-p" in cmd

    def value(flag: str) -> str:
        return cmd[cmd.index(flag) + 1]

    assert value("--tools") == ""  # sin herramientas
    assert value("--setting-sources") == ""  # sin CLAUDE.md ni ajustes del usuario
    assert "--strict-mcp-config" in cmd and "--no-session-persistence" in cmd
    assert (value("--model"), value("--effort"), value("--system-prompt")) == ("haiku", "low", "eres un lector")
    assert json.loads(value("--json-schema")) == SCHEMA
    assert (value("--input-format"), value("--output-format")) == ("stream-json", "stream-json")
    joined = " ".join(cmd).lower()
    assert "api-key" not in joined and "api_key" not in joined and "dangerously" not in joined


def test_child_env_nunca_lleva_clave_de_api(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "clave-de-pago")
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "token")
    monkeypatch.setenv("CLAUDE_CODE_OAUTH_TOKEN", "")
    monkeypatch.setenv("PERFACT_TEST_MARK", "1")
    env = child_env()
    assert "ANTHROPIC_API_KEY" not in env and "ANTHROPIC_AUTH_TOKEN" not in env
    assert "CLAUDE_CODE_OAUTH_TOKEN" not in env  # vacío estorbaría a la sesión guardada
    assert env["PERFACT_TEST_MARK"] == "1" and "PATH" in env
    monkeypatch.setenv("CLAUDE_CODE_OAUTH_TOKEN", "oauth-de-la-suscripcion")
    assert child_env()["CLAUDE_CODE_OAUTH_TOKEN"] == "oauth-de-la-suscripcion"


class FakeSubprocess:
    """`subprocess` de mentira para `_spawn`: guarda con qué se llamó a `run`."""

    TimeoutExpired = subprocess.TimeoutExpired

    def __init__(self, stdout: str = "", stderr: str = "", returncode: int = 0, raises: BaseException | None = None):
        self.stdout, self.stderr, self.returncode, self.raises = stdout, stderr, returncode, raises
        self.kwargs: dict[str, Any] = {}
        self.cmd: list[str] = []

    def run(self, cmd: list[str], **kwargs: Any) -> Any:
        self.cmd, self.kwargs = cmd, kwargs
        if self.raises:
            raise self.raises
        return subprocess.CompletedProcess(cmd, self.returncode, self.stdout.encode(), self.stderr.encode())


def test_spawn_pasa_mensaje_imagen_y_entorno_limpio(db: DB, paths: Paths, monkeypatch: pytest.MonkeyPatch):
    fake = FakeSubprocess(stream({"type": "result", "subtype": "success", "is_error": False,
                                  "structured_output": {"ok": True}, "usage": {"output_tokens": 4}}))
    monkeypatch.setattr("perfact.llm.subprocess", fake)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "clave-de-pago")
    c = Claude(db, paths)
    data, usage = c._spawn("sonnet", "low", "sys", "¿qué es esto?", SCHEMA, [b"\x89PNG-falso"], 30.0)
    assert (data, usage) == ({"ok": True}, {"output_tokens": 4})
    assert fake.cmd == c.command("sonnet", "low", "sys", SCHEMA)
    assert "ANTHROPIC_API_KEY" not in fake.kwargs["env"]
    assert fake.kwargs["cwd"] == paths.work and fake.kwargs["timeout"] == 30.0
    lines = fake.kwargs["input"].decode("utf-8").splitlines()
    assert len(lines) == 1  # un mensaje por línea, como pide stream-json
    content = json.loads(lines[0])["message"]["content"]
    assert content[0]["type"] == "image" and base64.b64decode(content[0]["source"]["data"]) == b"\x89PNG-falso"
    assert content[-1] == {"type": "text", "text": "¿qué es esto?"}


def test_spawn_sin_respuesta_o_sin_comando(db: DB, paths: Paths, monkeypatch: pytest.MonkeyPatch):
    c = Claude(db, paths)
    monkeypatch.setattr("perfact.llm.subprocess", FakeSubprocess(raises=subprocess.TimeoutExpired("claude", 30)))
    with pytest.raises(LLMError, match="30 s"):
        c._spawn("haiku", "low", "sys", "hola", SCHEMA, None, 30.0)
    monkeypatch.setattr("perfact.llm.subprocess", FakeSubprocess(raises=FileNotFoundError()))
    with pytest.raises(LLMError, match="claude auth login"):
        c._spawn("haiku", "low", "sys", "hola", SCHEMA, None, 30.0)
    monkeypatch.setattr("perfact.llm.subprocess", FakeSubprocess(stderr="Please run /login", returncode=1))
    with pytest.raises(LLMError, match="claude auth login"):
        c._spawn("haiku", "low", "sys", "hola", SCHEMA, None, 30.0)
