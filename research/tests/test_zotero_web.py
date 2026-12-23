"""La cuenta de zotero.org, con su API de mentira (respuestas con la forma de la documentación v3)."""
from __future__ import annotations

import json
from collections.abc import Callable

import httpx
import pytest
from conftest import add_paper, sample_pdf

from perfact import papers, zotero
from perfact.core import Perfact
from perfact.zotero import ZoteroError

ACCOUNT = {"userID": 42, "username": "ana", "access": {"user": {"library": True, "files": True, "write": True}}}


def attachment(key: str, **data: object) -> dict[str, object]:
    return {"key": key, "library": {"type": "user", "id": 42}, "data": {
        "key": key, "contentType": "application/pdf", "linkMode": "imported_file", "filename": f"{key}.pdf", "title": key, **data}}


def connect(perfact: Perfact, handler: Callable[[httpx.Request], httpx.Response]) -> list[httpx.Request]:
    seen: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=ACCOUNT) if request.url.path == "/keys/current" else handler(request)

    perfact.db.set_settings({"zotero_api_key": "CLAVE", "zotero_collection": "COL1"})
    perfact.zotero.client = httpx.AsyncClient(transport=httpx.MockTransport(answer))
    return seen


async def test_enviar_en_tandas_y_a_la_coleccion(perfact: Perfact) -> None:
    ids = [add_paper(perfact.db, f"Paper número {i} sobre robots", year=2020, venue="Science", authors=["Ana de la Cruz"]) for i in range(60)]
    seen = connect(perfact, lambda r: httpx.Response(200, json={
        "successful": {str(i): {} for i in range(len(json.loads(r.content)))}, "unchanged": {}, "failed": {}}))
    assert await perfact.zotero.send(papers.get_many(perfact.db, ids)) == 60
    posts = [r for r in seen if r.method == "POST"]
    assert [len(json.loads(r.content)) for r in posts] == [50, 10]
    assert posts[0].url.path == "/users/42/items" and posts[0].headers["authorization"] == "Bearer CLAVE"
    item = json.loads(posts[0].content)[0]
    assert item["collections"] == ["COL1"] and item["publicationTitle"] == "Science" and item["date"] == "2020"
    assert item["creators"] == [{"creatorType": "author", "firstName": "Ana", "lastName": "de la Cruz"}]


async def test_sincroniza_paginas_y_dice_que_falta(perfact: Perfact) -> None:
    def handler(r: httpx.Request) -> httpx.Response:
        if r.url.host == "s3.example":
            assert "authorization" not in r.headers  # la clave no sale de zotero.org
            return httpx.Response(200, content=sample_pdf())
        if r.url.path.endswith("/BUENO/file"):
            return httpx.Response(302, headers={"Location": "https://s3.example/x"})
        if r.url.path.endswith("/file"):
            return httpx.Response(404)
        if r.url.path.endswith("/PADRE"):
            return httpx.Response(200, json={"data": {"title": "Título de Zotero", "date": "2023-03", "creators": []}})
        first = [attachment("BUENO", parentItem="PADRE"), attachment("ENLACE", linkMode="linked_file")]
        page = first if r.url.params["start"] == "0" else [attachment("SINSUBIR")]
        return httpx.Response(200, json=page, headers={"Total-Results": "3"})

    connect(perfact, handler)
    report = await perfact.zotero.sync()
    assert report["found"] == 3 and [a["title"] for a in report["added"]] == ["Título de Zotero"]
    assert len(report["errors"]) == 2 and "ENLACE" in report["errors"][0] and "no está subido" in report["errors"][1]
    assert (await perfact.zotero.sync())["skipped"] == 1  # la segunda vez ya lo tiene


async def test_colecciones_con_su_ruta_y_estado(perfact: Perfact) -> None:
    connect(perfact, lambda r: httpx.Response(200, headers={"Total-Results": "2"}, json=[
        {"key": "B", "data": {"name": "Capítulo 2", "parentCollection": "A"}},
        {"key": "A", "data": {"name": "Tesis", "parentCollection": False}}]))
    assert await perfact.zotero.collections() == [{"key": "A", "name": "Tesis"}, {"key": "B", "name": "Tesis / Capítulo 2"}]
    assert await perfact.zotero.status() == {"running": True, "local_api": True, "account": "ana", "problem": ""}


async def test_clave_mala(perfact: Perfact) -> None:
    perfact.db.set_settings({"zotero_api_key": "MALA"})
    perfact.zotero.client = httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(403)))
    assert "no acepta la clave" in (await perfact.zotero.status())["problem"]
    with pytest.raises(ZoteroError):
        await perfact.zotero.sync()


def test_un_preprint_va_como_preprint() -> None:
    item = zotero.web_item({"title": "Difusión", "venue": "arXiv", "arxiv_id": "2303.04137", "authors": ["Chi"]})
    assert item["itemType"] == "preprint" and item["archiveID"] == "arXiv:2303.04137" and item["title"] == "Difusión"
    assert item["creators"][0] == {"creatorType": "author", "firstName": "", "lastName": "Chi"}
