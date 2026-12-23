"""Datos oficiales para las afirmaciones con cifras, vía DBnomics.

DBnomics (https://db.nomics.world) junta en una sola API, gratis y sin clave, las series de
Eurostat, INE, OCDE, FMI, Banco Mundial, BCE, OIT y decenas de organismos más. Se busca el
conjunto de datos por palabras, luego sus series que nombran el lugar, y Claude elige la serie
y el dato. Como con las citas de los papers, el dato se comprueba en código: la serie y el
valor de ese periodo tienen que existir tal cual; si no, se descarta.

Las series de Eurostat sobre un país de la UE se piden a la API de Eurostat, que va por delante:
en diciembre de 2026 daba el paro juvenil anual de 2025 y DBnomics se quedaba en 2024. Si Eurostat
no contesta, DBnomics hace de respaldo (y al revés: con DBnomics caído, Eurostat sigue).

El INE de España no está en DBnomics: sus tablas se piden a su propia API (Tempus3, sin clave)
cuando Claude sugiere una («INE/65334»). El Banco de España y la AIReF no tienen una API en la
que buscar series por tema; lo del Banco de España que pasa por el BCE sí está en DBnomics («ECB/…»).
"""

from __future__ import annotations

import asyncio
import csv
import io
import itertools
import json
import logging
import re
from datetime import date
from typing import Any

from .sources import Fetcher, SourceError

log = logging.getLogger(__name__)

DBNOMICS = "https://api.db.nomics.world/v22"
WEB = "https://db.nomics.world"
WEEK = 7 * 86400.0
OBS = 12  # últimas observaciones de cada serie que ve Claude
INE = "https://servicios.ine.es/wstempus/js/ES/DATOS_TABLA"
INE_SERIES = 40  # una tabla del INE trae cientos de series (cada cruce de edad, sexo y región)
EUROSTAT_JSON = "https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data"
EUROSTAT_SERIES = 40  # con el país fijo aún quedan todos los cruces de edad, sexo y unidad
EUROSTAT = "https://ec.europa.eu/eurostat/api/dissemination/sdmx/2.1/data"
# Los 27 de la UE con su código de Eurostat (Grecia es EL): nombre en español y en inglés.
EU27 = {"AT": ("Austria", "Austria"), "BE": ("Bélgica", "Belgium"), "BG": ("Bulgaria", "Bulgaria"),
        "CY": ("Chipre", "Cyprus"), "CZ": ("Chequia", "Czechia"), "DE": ("Alemania", "Germany"),
        "DK": ("Dinamarca", "Denmark"), "EE": ("Estonia", "Estonia"), "EL": ("Grecia", "Greece"),
        "ES": ("España", "Spain"), "FI": ("Finlandia", "Finland"), "FR": ("Francia", "France"),
        "HR": ("Croacia", "Croatia"), "HU": ("Hungría", "Hungary"), "IE": ("Irlanda", "Ireland"),
        "IT": ("Italia", "Italy"), "LT": ("Lituania", "Lithuania"), "LU": ("Luxemburgo", "Luxembourg"),
        "LV": ("Letonia", "Latvia"), "MT": ("Malta", "Malta"), "NL": ("Países Bajos", "Netherlands"),
        "PL": ("Polonia", "Poland"), "PT": ("Portugal", "Portugal"), "RO": ("Rumanía", "Romania"),
        "SE": ("Suecia", "Sweden"), "SI": ("Eslovenia", "Slovenia"), "SK": ("Eslovaquia", "Slovakia")}


class DBnomics:
    def __init__(self, fetcher: Fetcher):
        self.fetcher = fetcher

    async def candidates(self, query: str, place: str, hints: list[str] | None = None, *,
                         searched: int = 3) -> list[dict[str, Any]]:
        """Series que pueden medir lo que dice una frase, con sus últimas observaciones numéricas.

        `hints`: conjuntos que Claude cree que la tienen ("Eurostat/une_rt_a", "WB/WDI"). Van
        primero porque la búsqueda por palabras de DBnomics premia los desgloses de la OIT.
        """
        error: BaseException | None = None
        try:
            body = await self.fetcher.get(f"{DBNOMICS}/search", {"q": query, "limit": 8}, ttl=WEEK)
            docs = (json.loads(body).get("results") or {}).get("docs") or []
        except SourceError as exc:  # DBnomics caído: las tablas del INE sugeridas se piden igual
            error, docs = exc, []
        found = [f"{d['provider_code']}/{d['code']}" for d in docs[:searched]]
        datasets = list(dict.fromkeys([h.strip().strip("/") for h in hints or [] if h.count("/") == 1] + found))
        geo = _geo(place)
        series = await asyncio.gather(*(self._ine(ds.split("/")[1], place) if ds.startswith("INE/")
                                        else self._eurostat(ds, query, geo, place) if ds.startswith("Eurostat/") and geo
                                        else self._series(ds, query, place, 25 if ds not in found else 10)
                                        for ds in datasets[:6]), return_exceptions=True)
        out: list[dict[str, Any]] = []
        for ds, got in zip(datasets, series, strict=False):
            if isinstance(got, BaseException):
                # Un conjunto sugerido que no existe se salta; un fallo de red se recuerda.
                if not (isinstance(got, SourceError) and "HTTP 404" in str(got)):
                    error = got
                log.info("datos %s: %s", ds, got)
                continue
            out += got
        # Sin nada y con un fallo, sube: así no se guarda en caché un análisis sin datos. Con algo
        # encontrado (el INE con DBnomics caído) se sigue con eso.
        if error is not None and not out:
            raise error
        return out

    async def _series(self, ds: str, query: str, place: str, limit: int) -> list[dict[str, Any]]:
        # Filtro de series de más a menos estrecho: los nombres de Eurostat solo llevan las
        # dimensiones («From 15 to 24 years – Total – Spain»), los del Banco Mundial también el indicador.
        filters = [f"{place} {query}", f"{place} total", place] if place else [query, ""]
        for q in dict.fromkeys(f.strip() for f in filters):
            params: dict[str, Any] = {"observations": 1, "limit": limit}
            if q:
                params["q"] = q
            data = json.loads(await self.fetcher.get(f"{DBNOMICS}/series/{ds}", params, ttl=WEEK))
            docs = (data.get("series") or {}).get("docs") or []
            if docs:
                break
        else:
            return []
        meta = data.get("dataset") or {}
        out = []
        for s in docs:
            obs = [(str(p), float(v)) for p, v in zip(s.get("period") or [], s.get("value") or [], strict=False)
                   if isinstance(v, int | float)][-OBS:]
            if obs:
                out.append({"id": f"{ds}/{s['series_code']}", "provider": meta.get("provider_name") or ds.split("/")[0],
                            "dataset": meta.get("name") or ds, "name": s.get("series_name") or s["series_code"],
                            "observations": obs})
        return out


    async def _eurostat(self, ds: str, query: str, geo: str, place: str) -> list[dict[str, Any]]:
        """Las series de un conjunto de Eurostat para un país, directas de su API (JSON-stat)."""
        code = ds.split("/")[1]
        try:
            if not re.fullmatch(r"\w+", code):  # viene de Claude y va en la URL
                raise SourceError("código de Eurostat no válido: HTTP 404")
            body = await self.fetcher.get(f"{EUROSTAT_JSON}/{code}", {"geo": geo, "lastTimePeriod": OBS, "lang": "en"},
                                          ttl=WEEK)
            out = _jsonstat(ds, json.loads(body), query)
            if out:
                return out
        except (SourceError, ValueError, KeyError, TypeError) as exc:
            log.info("Eurostat directo %s: %s", ds, exc)
        return await self._series(ds, query, place, 25)

    async def _ine(self, table: str, place: str) -> list[dict[str, Any]]:
        """Las series de una tabla del INE que son del lugar de la frase, con sus últimos datos."""
        if not table.isdigit():  # viene de Claude y va en la URL
            return []
        rows = json.loads(await self.fetcher.get(f"{INE}/{table}", {"nult": OBS}, ttl=WEEK))
        # shortcut: el lugar llega en inglés; solo se reconoce España («Total Nacional»). Una región
        # («Andalusia» frente a «Andalucía») se busca tal cual y, si no aparece, van las primeras series.
        key = "nacional" if place.lower() in ("spain", "españa", "") else place.lower()
        mine = [r for r in rows if key in (r.get("Nombre") or "").lower()] or rows
        out = []
        for r in mine[:INE_SERIES]:
            obs = sorted((_ine_period(d), float(d["Valor"])) for d in r.get("Data") or []
                         if isinstance(d.get("Valor"), int | float) and not d.get("Secreto"))
            if obs:
                out.append({"id": f"INE/{table}/{r['COD']}", "provider": "Instituto Nacional de Estadística",
                            "dataset": f"Tabla {table}", "name": " ".join((r.get("Nombre") or r["COD"]).split()),
                            "observations": obs[-OBS:], "url": f"https://www.ine.es/jaxiT3/Tabla.htm?t={table}"})
        return out

    async def eu_rank(self, figure: dict[str, Any], rank: str, lang: str) -> dict[str, Any] | None:
        """«El más alto de la UE»: la misma serie de Eurostat para los 27, en el mismo periodo.

        shortcut: solo Eurostat y solo «el más alto / el más bajo» de la UE; «uno de los más altos» o la
        OCDE no se comprueban. En las claves de Eurostat el país es la última dimensión.
        """
        provider, _, rest = figure["series"].partition("/")
        dataset, _, key = rest.partition("/")
        *dims, geo = key.split(".")
        if provider != "Eurostat" or geo not in EU27 or not dims:
            return None
        period = figure["period"]
        body = await self.fetcher.get(f"{EUROSTAT}/{dataset}/{'.'.join(dims)}.",
                                      {"startPeriod": period, "endPeriod": period, "format": "SDMX-CSV"}, ttl=WEEK)
        values = {}
        for row in csv.DictReader(io.StringIO(body)):
            try:
                if row.get("geo") in EU27 and row.get("TIME_PERIOD") == period:
                    values[row["geo"]] = float(row["OBS_VALUE"])
            except (TypeError, ValueError):
                continue
        if geo not in values or len(values) < 20:  # sin casi todos los países no hay ranking que valga
            return None
        order = sorted(values, key=lambda g: values[g], reverse=rank == "highest")
        position = order.index(geo) + 1
        i = 0 if lang == "es" else 1
        top = ", ".join(f"{EU27[g][i]} " + (f"{values[g]:g}".replace(".", ",") if lang == "es" else f"{values[g]:g}")
                        for g in order[:3])
        word = ("más alto" if rank == "highest" else "más bajo") if lang == "es" else rank
        note = (f"{EU27[geo][i]}: puesto {position} de {len(values)} en la UE en {period} ({word} primero: {top})."
                if lang == "es" else
                f"{EU27[geo][i]}: {position} of {len(values)} EU countries in {period} ({word} first: {top}).")
        return {**{k: figure[k] for k in ("series", "provider", "dataset", "name", "period", "value", "url")},
                "stance": "supports" if position == 1 else "contradicts", "note": note, "checked": True,
                "rank": {"position": position, "of": len(values), "order": rank}}


def _geo(place: str) -> str | None:
    """El código de Eurostat de un país de la UE (o la UE entera) por su nombre en inglés o en español."""
    p = place.strip().lower()
    if p in ("european union", "eu", "eu27", "eu-27", "unión europea"):
        return "EU27_2020"
    return next((code for code, names in EU27.items() if p in (n.lower() for n in names)), None)


def _jsonstat(ds: str, data: dict[str, Any], query: str) -> list[dict[str, Any]]:
    """JSON-stat → series: los valores vienen en una lista plana, en el orden de las dimensiones."""
    ids, sizes, dims = data["id"], data["size"], data["dimension"]
    if ids[-1] != "time":
        return []
    codes = []
    for d in ids:
        index = dims[d]["category"]["index"]
        codes.append(sorted(index, key=index.get) if isinstance(index, dict) else index)
    values, periods, n = data.get("value") or {}, codes[-1], sizes[-1]
    words = {w[:5] for w in re.findall(r"[a-z]{4,}", query.lower())}
    young = "youth" in query.lower() or "young" in query.lower()
    out = []
    for at, key in enumerate(itertools.product(*codes[:-1])):
        obs = [(p, float(v)) for i, p in enumerate(periods) if (v := values.get(str(at * n + i))) is not None]
        if not obs:
            continue
        name = " – ".join(dims[d]["category"]["label"].get(k, k) for d, k in zip(ids, key, strict=False) if d != "freq")
        low = name.lower()
        score = sum(w in low for w in words) + ("total" in low) + ("percentage" in low) \
            + 2 * (young and ("less than 25" in low or "15 to 24" in low))
        out.append((score, {"id": f"{ds}/{'.'.join(key)}", "provider": "Eurostat", "dataset": data.get("label") or ds,
                            "name": name, "observations": obs[-OBS:],
                            "url": f"https://ec.europa.eu/eurostat/databrowser/view/{ds.split('/')[1]}/default/table"}))
    out.sort(key=lambda s: -s[0])
    return [s for _, s in out[:EUROSTAT_SERIES]]


def period_end(period: str) -> float:
    """Cuándo acaba un periodo, en años: «2024» → 2025.0, «2026-Q3» → 2026.75, «2025-06» → 2025.5."""
    m = re.match(r"(\d{4})(?:-?(?:Q(\d)|S(\d)|W(\d\d)|(\d\d)))?", period)
    if not m:
        return 0.0
    year, q, s, w, month = int(m[1]), m[2], m[3], m[4], m[5]
    return year + (int(q) / 4 if q else int(s) / 2 if s else int(w) / 52 if w else int(month) / 12 if month else 1)


def _ine_period(d: dict[str, Any]) -> str:
    """El periodo del INE con el formato de DBnomics: «2026-Q3», «2025-12», «2024»."""
    year, code = d.get("Anyo"), d.get("FK_Periodo")
    if isinstance(code, int) and 1 <= code <= 12:
        return f"{year}-{code:02d}"
    if isinstance(code, int) and 19 <= code <= 22:
        return f"{year}-Q{code - 18}"
    if code == 28:
        return str(year)
    return date.fromtimestamp(d["Fecha"] / 1000).isoformat() if d.get("Fecha") else str(year)


def verify(item: dict[str, Any], candidates: dict[str, dict[str, Any]]) -> dict[str, Any] | None:
    """El dato que da Claude, solo si la serie existe y tiene ese valor en ese periodo."""
    series = candidates.get(str(item.get("series") or "").strip())
    if not series:
        return None
    period = str(item.get("period") or "").strip()
    try:
        value = float(item.get("value"))
    except (TypeError, ValueError):
        return None
    if not any(p == period and abs(v - value) <= 1e-9 * max(1.0, abs(v)) for p, v in series["observations"]):
        return None
    return {"series": series["id"], "provider": series["provider"], "dataset": series["dataset"],
            "name": series["name"], "period": period, "value": value,
            "url": series.get("url") or f"{WEB}/{series['id']}"}


def format_candidates(candidates: list[dict[str, Any]]) -> str:
    return "\n\n".join(f"[{c['id']}] {c['provider']} · {c['dataset']}\n   {c['name']}\n   "
                       + ", ".join(f"{p}: {v:.15g}" for p, v in c["observations"]) for c in candidates)


__all__ = ["DBnomics", "SourceError", "format_candidates", "period_end", "verify"]
