"""Comprobar en código que una cita literal está de verdad en el texto.

Claude devuelve, para cada afirmación, la frase exacta de la que sale. Aquí se busca
esa frase en el texto original. Si no aparece, la afirmación se descarta: nunca llega
a la pantalla.

La comparación ignora lo que un PDF estropea sin cambiar el sentido (espacios, saltos
de línea, guiones de corte, ligaduras, comillas tipográficas, mayúsculas) y exige que
la secuencia de letras y cifras sea idéntica. No hay coincidencia aproximada: una
palabra cambiada es un fallo.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

# Una cita más corta que esto no prueba nada ("the robot").
MIN_CHARS = 18
MIN_CHARS_SHORT = 6  # celdas de tabla: "30 trials", "UR5e"

_ELLIPSIS = re.compile(r"\s*(?:\[\s*(?:\.\.\.|…)\s*\]|\.\.\.+|…)\s*")
_TRANSLATE = str.maketrans({
    "‘": "'", "’": "'", "‚": "'", "“": '"', "”": '"', "„": '"',
    "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "−": "-",
    "­": "", "​": "", "﻿": "",
})


def _fold(ch: str) -> str:
    """Un carácter → su forma comparable (minúscula, sin ligaduras ni acentos combinados)."""
    out = unicodedata.normalize("NFKD", ch.translate(_TRANSLATE))
    return "".join(c for c in out if not unicodedata.combining(c)).lower()


def squash(text: str) -> tuple[str, list[int]]:
    """Deja solo letras y cifras (y el punto o la coma entre cifras, y %).

    Devuelve el texto comprimido y, para cada carácter suyo, su posición en el original.
    """
    out: list[str] = []
    pos: list[int] = []
    n = len(text)
    for i, ch in enumerate(text):
        if ch.isalnum():
            for c in _fold(ch):
                if c.isalnum():
                    out.append(c)
                    pos.append(i)
        elif ch == "%":
            out.append(ch)
            pos.append(i)
        elif ch in ".," and 0 < i < n - 1 and text[i - 1].isdigit() and text[i + 1].isdigit():
            out.append(".")
            pos.append(i)
    return "".join(out), pos


@dataclass(frozen=True)
class Match:
    """Dónde está la cita en el texto original: tramos [inicio, fin) por fragmento."""

    spans: tuple[tuple[int, int], ...]

    @property
    def start(self) -> int:
        return self.spans[0][0]

    @property
    def end(self) -> int:
        return self.spans[-1][1]


class Haystack:
    """Un texto preparado para buscar muchas citas en él."""

    def __init__(self, text: str):
        self.text = text
        self.squashed, self.pos = squash(text)

    def find(self, quote: str, *, min_chars: int = MIN_CHARS, start: int = 0, end: int | None = None,
             max_gap: int = 4000) -> Match | None:
        """Busca la cita. `start`/`end` (posiciones del original) acotan la búsqueda.

        Una cita con puntos suspensivos se parte: cada fragmento tiene que aparecer, en
        orden y a menos de `max_gap` caracteres del anterior.
        """
        parts = [squash(p)[0] for p in _ELLIPSIS.split(quote.strip())]
        parts = [p for p in parts if p]
        if not parts or sum(len(p) for p in parts) < min_chars:
            return None
        lo = self._to_squashed(start)
        hi = self._to_squashed(end) if end is not None else len(self.squashed)
        spans: list[tuple[int, int]] = []
        first = lo
        while True:
            spans.clear()
            cursor = first
            for i, part in enumerate(parts):
                limit = hi if i == 0 else min(hi, cursor + max_gap)
                at = self.squashed.find(part, cursor, limit)
                if at < 0:
                    break
                spans.append((at, at + len(part)))
                cursor = at + len(part)
            else:
                if all(self._whole_numbers(a, b) for a, b in spans):
                    return Match(tuple((self.pos[a], self.pos[b - 1] + 1) for a, b in spans))
            if not spans:  # ni el primer fragmento: no hay más que probar
                return None
            first = spans[0][0] + 1  # el primero estaba, pero no lo que sigue: prueba la siguiente aparición

    def _whole_numbers(self, a: int, b: int) -> bool:
        """Falso si el tramo empieza o acaba a mitad de una cifra: «5%» no está en «95%»."""
        t, i, j = self.text, self.pos[a], self.pos[b - 1]
        if t[i].isdigit() and (t[i - 1:i].isdigit() or (t[i - 1:i] in (".", ",") and t[i - 2:i - 1].isdigit())):
            return False
        if t[j].isdigit() and (t[j + 1:j + 2].isdigit() or (t[j + 1:j + 2] in (".", ",") and t[j + 2:j + 3].isdigit())):
            return False
        return True

    def _to_squashed(self, original: int) -> int:
        """Posición del original → primera posición comprimida que no queda antes."""
        lo, hi = 0, len(self.pos)
        while lo < hi:
            mid = (lo + hi) // 2
            if self.pos[mid] < original:
                lo = mid + 1
            else:
                hi = mid
        return lo


def verify(quote: str, text: str, *, min_chars: int = MIN_CHARS) -> Match | None:
    return Haystack(text).find(quote, min_chars=min_chars)
