"""Chat con un PDF: preguntas sobre un paper y explicación de una región (ecuación, tabla).

Las respuestas son bloques cortos; cada uno lleva las citas literales del paper que lo
sostienen, comprobadas en código y con su posición para resaltarlas en el visor.
Una ecuación se explica a partir del recorte de la página (imagen) más el texto de esa
página: en un PDF el texto de las fórmulas sale roto, la imagen no.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any

from . import papers, pdf, prompts
from .analysis import build_passages, check_quote, format_passages
from .config import Paths
from .db import DB, dumps, now
from .embed import Embedder
from .llm import Claude
from .quotes import MIN_CHARS_SHORT


class Chat:
    def __init__(self, db: DB, paths: Paths, embedder: Embedder, claude: Claude):
        self.db, self.paths, self.embedder, self.claude = db, paths, embedder, claude

    def history(self, paper_id: int) -> list[dict[str, Any]]:
        return [{"id": r["id"], "role": r["role"], "created_at": r["created_at"], **json.loads(r["content"])}
                for r in self.db.all("SELECT * FROM chat_messages WHERE paper_id=? ORDER BY id", (paper_id,))]

    def clear(self, paper_id: int) -> None:
        self.db.run("DELETE FROM chat_messages WHERE paper_id=?", (paper_id,))

    def _add(self, paper_id: int, role: str, content: dict[str, Any]) -> dict[str, Any]:
        mid = self.db.run("INSERT INTO chat_messages(paper_id, role, content, created_at) VALUES(?,?,?,?)",
                          (paper_id, role, dumps(content), now())).lastrowid
        return {"id": mid, "role": role, "created_at": now(), **content}

    def _lang(self) -> str:
        return prompts.lang_name(str(self.db.setting("language")))

    def _blocks(self, paper: dict[str, Any], passages: list[dict], raw: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Comprueba las citas de cada bloque. Un bloque que dice hablar del paper y se queda
        sin ninguna cita válida se marca: la interfaz avisa de que no está comprobado."""
        blocks = []
        for b in raw or []:
            text = (b.get("text") or "").strip()
            if not text:
                continue
            quotes = []
            for q in b.get("quotes") or []:
                where = check_quote(self.db, paper, passages, q.get("quote", ""), q.get("passage", ""),
                                    min_chars=MIN_CHARS_SHORT)
                if where:
                    quotes.append({"quote": where.pop("text"), **where})
            background = bool(b.get("background"))
            blocks.append({"text": text, "quotes": quotes, "background": background,
                           "unverified": not background and not quotes})
        return blocks

    async def ask(self, paper_id: int, message: str) -> list[dict[str, Any]]:
        paper = papers.get(self.db, paper_id)
        if not paper:
            raise KeyError(paper_id)
        message = message.strip()
        previous = self.history(paper_id)[-6:]
        last_user = next((m["text"] for m in reversed(previous) if m["role"] == "user" and m.get("text")), "")
        user = self._add(paper_id, "user", {"text": message})
        passages = await asyncio.to_thread(build_passages, self.db, self.embedder, paper,
                                           [message, f"{last_user} {message}".strip()], 8)
        convo = "\n".join(
            f"{'STUDENT' if m['role'] == 'user' else 'ASSISTANT'}: "
            + (m.get("text") or " ".join(b["text"] for b in m.get("blocks", [])))[:700]
            for m in previous)
        prompt = (f"PAPER: {paper['title']} — {paper['label']}\n"
                  f"SOURCE: {'abstract + passages of the full text' if paper['fulltext'] else 'abstract only (no PDF yet)'}\n\n"
                  + (f"CONVERSATION SO FAR:\n{convo}\n\n" if convo else "")
                  + f"PASSAGES:\n{format_passages(passages)}\n\nSTUDENT: {message}")
        reply = await self.claude.call("chat", prompts.CHAT_SYSTEM.replace("{lang}", self._lang()), prompt,
                                       prompts.CHAT_SCHEMA, tier="smart", effort="low")
        answer = self._add(paper_id, "assistant", {
            "blocks": self._blocks(paper, passages, reply.data.get("blocks") or []),
            "source": "fulltext" if paper["fulltext"] else "abstract"})
        return [user, answer]

    async def explain_region(self, paper_id: int, page: int, rect: list[float]) -> list[dict[str, Any]]:
        row = self.db.one("SELECT pdf_sha FROM papers WHERE id=? AND fulltext=1", (paper_id,))
        paper = papers.get(self.db, paper_id)
        doc = pdf.document(self.db, paper_id)
        if not row or not paper or doc is None:
            raise KeyError(paper_id)
        png = await asyncio.to_thread(pdf.crop_png, self.paths.pdf(row["pdf_sha"]), page, rect)
        name = hashlib.sha256(png).hexdigest()[:20] + ".png"
        (self.paths.crops / name).write_bytes(png)
        user = self._add(paper_id, "user", {"crop": name, "page": page, "rect": rect})
        # Pasajes: la página del recorte y la anterior (donde suelen definirse los símbolos).
        passages = []
        for p in (page, page - 1):
            text = doc.page_text(p) if p >= 1 else ""
            if text:
                passages.append({"id": f"P{len(passages) + 1}", "kind": "fulltext", "text": text[:9000], "page": p,
                                 "section": None, "chunk_id": None, "w_start": None, "w_end": None})
        prompt = (f"PAPER: {paper['title']} — {paper['label']}\nThe attached image is the region the student "
                  f"cropped from page {page}.\n\nPASSAGES:\n{format_passages(passages)}")
        reply = await self.claude.call("equation", prompts.EQUATION_SYSTEM.replace("{lang}", self._lang()), prompt,
                                       prompts.EQUATION_SCHEMA, tier="smart", effort="low", images=[png])
        answer = self._add(paper_id, "assistant", {
            "kind": reply.data.get("kind") or "equation", "latex": (reply.data.get("latex") or "").strip(),
            "blocks": self._blocks(paper, passages, reply.data.get("blocks") or []), "source": "fulltext"})
        return [user, answer]
