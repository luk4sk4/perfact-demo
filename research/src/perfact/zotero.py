"""Zotero (el de escritorio o la cuenta de zotero.org) y exportación (RIS, BibTeX).

Con una clave de zotero.org en Ajustes se usa la cuenta, por su API web v3: sirve cuando PERFACT
corre en un equipo sin Zotero. Sin clave, el Zotero de este ordenador, en local:

Zotero abre un servidor en 127.0.0.1:23119 con dos partes (comprobado contra la
documentación y el código de Zotero 10):
- el «connector» (activo por defecto): `/connector/import` importa un RIS en la colección
  que esté seleccionada en la ventana de Zotero. Con eso se envían papers a Zotero.
- la API local (hay que activarla en Ajustes → Avanzado → «Permitir que otras aplicaciones
  de este ordenador se comuniquen con Zotero»): se leen los ítems y la ruta de sus PDFs.
  Con eso se sincronizan los PDFs que ya tienes.
"""

from __future__ import annotations

import asyncio
import re
import secrets
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote, urlparse

import httpx

from .db import DB
from .library import Library
from .names import plain, split_name, surname
from .papers import PaperMeta, upsert

WEB = "https://api.zotero.org"
HEADERS = {"User-Agent": "perfact/0.1", "Zotero-Allowed-Request": "1"}


class ZoteroError(RuntimeError):
    pass


# --- exportar --------------------------------------------------------------------------------


def _is_preprint(p: dict[str, Any]) -> bool:
    return not p.get("venue") or bool(re.search(r"arxiv|preprint|ssrn|biorxiv|medrxiv", p["venue"], re.I))


def comma_name(name: str) -> str:
    """«Apellidos, Nombre»: sin la coma, BibTeX y Zotero toman solo la última palabra como apellido."""
    given, last = split_name(name)
    return f"{last}, {given}" if given else last


def ris(items: list[dict[str, Any]]) -> str:
    out = []
    for p in items:
        preprint = _is_preprint(p)
        lines = ["TY  - " + ("UNPB" if preprint else "JOUR"), f"TI  - {p['title']}"]
        lines += [f"AU  - {comma_name(a)}" for a in p.get("authors") or []]
        if p.get("year"):
            lines.append(f"PY  - {p['year']}")
        if p.get("venue"):
            lines.append(f"JO  - {p['venue']}")
        if p.get("doi"):
            lines.append(f"DO  - {p['doi']}")
        if p.get("url"):
            lines.append(f"UR  - {p['url']}")
        if p.get("abstract"):
            lines.append(f"AB  - {' '.join(p['abstract'].split())}")
        if p.get("arxiv_id"):
            lines.append(f"N1  - arXiv:{p['arxiv_id']}")
        lines.append("ER  - ")
        out.append("\n".join(lines))
    return "\n\n".join(out) + "\n"


def _bib_escape(text: str) -> str:
    return re.sub(r"([&%$#_])", r"\\\1", text.replace("\\", "").replace("{", "").replace("}", ""))


def bibtex(items: list[dict[str, Any]]) -> str:
    out = []
    used: set[str] = set()
    for p in items:
        # Claves en ASCII: BibTeX clásico no admite otra cosa («Báñez» → «banez», no «bez»).
        first = plain(surname((p.get("authors") or ["anon"])[0])).lower()
        word = next((w for w in re.findall(r"[A-Za-z]{4,}", plain(p["title"]))), "paper").lower()
        key = base = re.sub(r"[^a-z0-9]", "", f"{first}{p.get('year') or ''}{word}")
        n = 1
        while key in used:
            n += 1
            key = f"{base}{chr(96 + n)}"
        used.add(key)
        preprint = _is_preprint(p)
        fields = [("title", "{" + _bib_escape(p["title"]) + "}"),
                  ("author", " and ".join(_bib_escape(comma_name(a)) for a in p.get("authors") or []))]
        if p.get("year"):
            fields.append(("year", str(p["year"])))
        if p.get("venue"):
            fields.append(("howpublished" if preprint else "journal", _bib_escape(p["venue"])))
        if p.get("doi"):
            fields.append(("doi", p["doi"]))
        if p.get("arxiv_id"):
            fields += [("eprint", p["arxiv_id"]), ("archivePrefix", "arXiv")]
        if p.get("url"):
            fields.append(("url", p["url"]))
        body = ",\n".join(f"  {k} = {{{v}}}" for k, v in fields if v)
        out.append(f"@{'misc' if preprint else 'article'}{{{key},\n{body}\n}}")
    return "\n\n".join(out) + "\n"


def access_links(paper: dict[str, Any], proxy_template: str) -> dict[str, str | None]:
    """Dónde conseguir el paper: enlace directo, por el proxy de la universidad y PDF abierto."""
    direct = f"https://doi.org/{paper['doi']}" if paper.get("doi") else paper.get("url")
    proxied = None
    template = (proxy_template or "").strip()
    if template and direct:
        proxied = template.replace("{url}", quote(direct, safe="")) if "{url}" in template else template + direct
    # Lo mismo que trae `Library.fetch_open_access`: un paper de arXiv siempre está en abierto,
    # aunque OpenAlex no dé su PDF. Sin `open_pdf`, la web lo trata como cerrado y enseña el DOI.
    arxiv = paper.get("arxiv_id")
    open_pdf = f"https://arxiv.org/pdf/{arxiv}" if arxiv else paper.get("oa_pdf_url")
    return {"direct": direct, "proxy": proxied, "open_pdf": open_pdf}


def web_item(p: dict[str, Any], collection: str = "") -> dict[str, Any]:
    """Un paper como lo pide la API web de Zotero (campos de api.zotero.org/items/new)."""
    preprint = _is_preprint(p)
    creators = []
    for name in p.get("authors") or []:
        given, last = split_name(name)
        creators.append({"creatorType": "author", "firstName": given, "lastName": last})
    item = {"itemType": "preprint" if preprint else "journalArticle", "title": p["title"], "creators": creators,
            "abstractNote": " ".join((p.get("abstract") or "").split()), "date": str(p.get("published") or p.get("year") or ""),
            "DOI": p.get("doi") or "", "url": p.get("url") or "",
            "repository" if preprint else "publicationTitle": p.get("venue") or ("arXiv" if p.get("arxiv_id") else ""),
            "collections": [collection] if collection else []}
    if preprint and p.get("arxiv_id"):
        item["archiveID"] = f"arXiv:{p['arxiv_id']}"
    return item


# --- Zotero en marcha --------------------------------------------------------------------------


class Zotero:
    def __init__(self, db: DB, library: Library, client: httpx.AsyncClient | None = None):
        self.db, self.library = db, library
        self.client = client or httpx.AsyncClient(timeout=20.0, headers=HEADERS)

    @property
    def base(self) -> str:
        return str(self.db.setting("zotero_url")).rstrip("/")

    @property
    def key(self) -> str:
        return str(self.db.setting("zotero_api_key") or "").strip()

    async def _web(self, method: str, path: str, **kw: Any) -> httpx.Response:
        """Una llamada a zotero.org. La clave va en `Authorization`: httpx la quita al saltar a otro
        servidor, y los archivos se bajan de uno que no es de Zotero."""
        headers = {"Authorization": f"Bearer {self.key}", "Zotero-API-Version": "3", **kw.pop("headers", {})}
        for attempt in range(3):
            try:
                r = await self.client.request(method, WEB + path, headers=headers, follow_redirects=True, **kw)
            except httpx.HTTPError as exc:
                raise ZoteroError("zotero.org no responde. Inténtalo otra vez en un rato.") from exc
            wait = r.headers.get("Retry-After", "5")
            if r.status_code not in (429, 503) or attempt == 2:
                break
            await asyncio.sleep(min(int(wait) if wait.isdigit() else 5, 30))
        if r.status_code in (401, 403):
            raise ZoteroError("zotero.org no acepta la clave o le falta un permiso. Revísala en Ajustes → Zotero.")
        return r

    async def _account(self) -> dict[str, Any]:
        r = await self._web("GET", "/keys/current")
        if r.status_code != 200:
            raise ZoteroError("zotero.org no reconoce la clave. Revísala en Ajustes → Zotero.")
        return r.json()

    async def _pages(self, path: str, **params: Any) -> list[dict[str, Any]]:
        """Todos los resultados de una lista: la API da cien como mucho cada vez."""
        out: list[dict[str, Any]] = []
        while True:
            r = await self._web("GET", path, params={**params, "limit": 100, "start": len(out)})
            if r.status_code != 200:
                raise ZoteroError(f"zotero.org respondió con el código {r.status_code}.")
            page = r.json()
            out += page
            if not page or len(out) >= int(r.headers.get("Total-Results", 0)):
                return out

    async def collections(self) -> list[dict[str, str]]:
        """Las colecciones de la cuenta, con su ruta («Tesis / Capítulo 2»)."""
        if not self.key:
            return []
        user = (await self._account())["userID"]
        found = {c["key"]: c["data"] for c in await self._pages(f"/users/{user}/collections")}

        def path(key: str) -> str:
            names: list[str] = []
            while key in found and len(names) < 20:
                names.append(found[key]["name"])
                key = found[key].get("parentCollection") or ""
            return " / ".join(reversed(names))

        return sorted(({"key": k, "name": path(k)} for k in found), key=lambda c: c["name"].casefold())

    async def status(self) -> dict[str, Any]:
        """¿Se puede usar Zotero? `running`: enviarle papers; `local_api`: leer sus PDF."""
        if self.key:
            try:
                account = await self._account()
            except ZoteroError as exc:
                return {"running": False, "local_api": False, "account": "", "problem": str(exc)}
            access = (account.get("access") or {}).get("user") or {}
            return {"running": bool(access.get("write")), "local_api": bool(access.get("library") and access.get("files")),
                    "account": account.get("username") or str(account["userID"]), "problem": ""}
        try:
            ping = await self.client.get(f"{self.base}/connector/ping")
        except httpx.HTTPError:
            return {"running": False, "local_api": False}
        if ping.status_code != 200:
            return {"running": False, "local_api": False}
        try:
            api = await self.client.get(f"{self.base}/api/users/0/items", params={"limit": 1})
            return {"running": True, "local_api": api.status_code == 200}
        except httpx.HTTPError:
            return {"running": True, "local_api": False}

    async def send(self, items: list[dict[str, Any]]) -> int:
        """Importa los papers en la colección seleccionada de Zotero. Devuelve cuántos entraron."""
        if not items:
            return 0
        if self.key:
            return await self._send_web(items)
        try:
            r = await self.client.post(f"{self.base}/connector/import", content=ris(items).encode("utf-8"),
                                       headers={"Content-Type": "application/x-research-info-systems"})
        except httpx.HTTPError as exc:
            raise ZoteroError("Zotero no responde. Ábrelo y vuelve a intentarlo, o descarga el archivo RIS.") from exc
        if r.status_code != 201:
            raise ZoteroError(f"Zotero no aceptó la importación (código {r.status_code}). "
                              "Puedes descargar el archivo RIS e importarlo a mano.")
        try:
            return len(r.json())
        except ValueError:
            return len(items)

    async def _send_web(self, items: list[dict[str, Any]]) -> int:
        user = (await self._account())["userID"]
        collection = str(self.db.setting("zotero_collection") or "")
        sent = 0
        for i in range(0, len(items), 50):  # tope de la API por petición
            # Con el token, si la respuesta se pierde y se reintenta no entran dos veces.
            r = await self._web("POST", f"/users/{user}/items", json=[web_item(p, collection) for p in items[i:i + 50]],
                                headers={"Zotero-Write-Token": secrets.token_hex(16)})
            if r.status_code != 200:
                raise ZoteroError(f"zotero.org no aceptó los papers (código {r.status_code}). Han entrado {sent}.")
            body = r.json()
            sent += len(body.get("successful") or {})
            if failed := body.get("failed"):
                why = next(iter(failed.values())).get("message", "")
                raise ZoteroError(f"zotero.org rechazó {len(failed)} de {len(items)} papers. Han entrado {sent}. Motivo: {why}")
        return sent

    async def _attachments(self) -> list[dict[str, Any]]:
        if self.key:
            return await self._pages(f"/users/{(await self._account())['userID']}/items", itemType="attachment", format="json")
        try:
            r = await self.client.get(f"{self.base}/api/users/0/items",
                                      params={"itemType": "attachment", "format": "json", "limit": 5000})
        except httpx.HTTPError as exc:
            raise ZoteroError("Zotero no responde. Ábrelo y vuelve a intentarlo.") from exc
        if r.status_code == 403:
            raise ZoteroError("La API local de Zotero está desactivada. Actívala en Zotero: Ajustes → Avanzado → "
                              "«Permitir que otras aplicaciones de este ordenador se comuniquen con Zotero».")
        if r.status_code != 200:
            raise ZoteroError(f"Zotero respondió con el código {r.status_code}.")
        return r.json()

    async def sync(self) -> dict[str, Any]:
        """Trae a PERFACT los PDF de Zotero que aún no tiene."""
        items = await self._attachments()
        known = {row["zotero_key"] for row in self.db.all("SELECT zotero_key FROM papers WHERE zotero_key IS NOT NULL")}
        report: dict[str, Any] = {"found": 0, "added": [], "skipped": 0, "errors": []}
        for item in items:
            data = item.get("data") or {}
            if data.get("contentType") != "application/pdf":
                continue
            report["found"] += 1
            key = data.get("key") or item.get("key")
            if key in known:
                report["skipped"] += 1
                continue
            try:
                name, content = await self._file(item, key)
                paper_id = await self._parent_paper(item, data.get("parentItem"))
                result = await self.library.ingest(content, origin="zotero", filename=name,
                                                   paper_id=paper_id, zotero_key=key)
                if result["matched"] == "duplicate":
                    self.db.run("UPDATE papers SET zotero_key=coalesce(zotero_key, ?) WHERE id=?",
                                (key, result["paper_id"]))
                    report["skipped"] += 1
                else:
                    report["added"].append({"paper_id": result["paper_id"], "title": result["paper"]["title"],
                                            "affected": result.get("affected", [])})
            except Exception as exc:  # un PDF roto no para la sincronización
                report["errors"].append(f"{data.get('title') or key}: {exc}")
        return report

    async def _file(self, item: dict[str, Any], key: str) -> tuple[str, bytes]:
        if not self.key:
            path = await self._file_path(key)
            return path.name, path.read_bytes()
        data = item["data"]
        if str(data.get("linkMode", "")).startswith("linked"):
            raise ZoteroError("es un enlace a un archivo de tu ordenador y zotero.org no lo tiene.")
        r = await self._web("GET", f"/users/{item['library']['id']}/items/{key}/file", timeout=120.0)
        if r.status_code == 404:
            raise ZoteroError("el PDF no está subido a zotero.org.")
        if r.status_code != 200:
            raise ZoteroError(f"zotero.org respondió con el código {r.status_code}.")
        return data.get("filename") or f"{key}.pdf", r.content

    async def _file_path(self, key: str) -> Path:
        r = await self.client.get(f"{self.base}/api/users/0/items/{key}/file/view/url")
        if r.status_code != 200 or not r.text.startswith("file:"):
            raise ZoteroError("Zotero no tiene el archivo en este ordenador.")
        parsed = urlparse(r.text.strip())
        raw = unquote(parsed.path)
        if re.match(r"^/[A-Za-z]:", raw):  # file:///C:/Users/... en Windows
            raw = raw[1:]
        path = Path(raw)
        if not path.is_file():
            raise ZoteroError("El archivo que indica Zotero no existe.")
        return path

    async def _parent_paper(self, item: dict[str, Any], parent_key: str | None) -> int | None:
        """La ficha del ítem de Zotero al que pertenece el PDF: con ella el emparejado es seguro."""
        if not parent_key:
            return None
        if self.key:
            r = await self._web("GET", f"/users/{item['library']['id']}/items/{parent_key}", params={"format": "json"})
        else:
            r = await self.client.get(f"{self.base}/api/users/0/items/{parent_key}", params={"format": "json"})
        if r.status_code != 200:
            return None
        d = (r.json() or {}).get("data") or {}
        if not d.get("title"):
            return None
        year = re.search(r"\d{4}", d.get("date") or "")
        return upsert(self.db, PaperMeta(
            title=d["title"], doi=d.get("DOI"), url=d.get("url"),
            arxiv_id=d.get("url") if "arxiv.org" in (d.get("url") or "") else None,
            authors=[" ".join(x for x in (c.get("firstName"), c.get("lastName")) if x) or c.get("name", "")
                     for c in d.get("creators") or [] if c.get("creatorType", "author") == "author"],
            year=int(year.group()) if year else None,
            venue=d.get("publicationTitle") or d.get("proceedingsTitle") or d.get("conferenceName"),
            abstract=d.get("abstractNote")))
