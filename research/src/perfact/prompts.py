"""Los prompts y los esquemas JSON de cada llamada a Claude.

Regla común: toda afirmación lleva una cita literal copiada del pasaje. El código
comprueba después que la cita existe (quotes.py); lo que no pasa, se descarta.
Si cambias un prompt, sube PROMPT_VERSION en llm.py para no reutilizar respuestas viejas.
"""

from __future__ import annotations

from typing import Any

LANG_NAMES = {"es": "Spanish", "en": "English"}


def _obj(props: dict[str, Any], required: list[str] | None = None) -> dict[str, Any]:
    return {"type": "object", "properties": props, "required": required or list(props),
            "additionalProperties": False}


_S = {"type": "string"}
_YNU = {"type": "string", "enum": ["yes", "no", "unclear"]}

# --- planificador -------------------------------------------------------------------------

PLAN_SYSTEM = """You prepare a literature search for a robotics engineering student.
Given a research question (any language), return:
- language: ISO code of the question's language ("es", "en", ...).
- english_question: the question in precise technical English.
- yes_no: true only if the question can be answered yes or no (e.g. "Does X improve Y?").
- queries: 3 short keyword queries in English (3-7 words, no boolean operators, no quotes) that a
  scholarly search engine would match against titles and abstracts. Make them different from each
  other: one literal, one with synonyms or the standard technical term, one broader."""

PLAN_SCHEMA = _obj({
    "language": _S, "english_question": _S, "yes_no": {"type": "boolean"},
    "queries": {"type": "array", "items": _S, "minItems": 1, "maxItems": 4},
})

# --- lectura de un paper ------------------------------------------------------------------

STUDY_TYPES = ["real_robot_experiment", "simulation_experiment", "sim_and_real", "benchmark_or_dataset",
               "survey_or_review", "theory_or_analysis", "system_description", "other"]

EVIDENCE_SYSTEM = """You read ONE scientific paper for a robotics engineering student and extract only what it
says about their question. You see numbered passages [P1], [P2]... from the paper: either just the
abstract or the abstract plus the most relevant passages of the full text.

Rules:
- Use only the passages. Never use outside knowledge about the paper.
- findings: 0 to 5 facts from the paper that bear on the question, most important first. Prefer
  measured results (numbers, comparisons against named baselines, conditions) over general
  statements from the introduction. Each has:
  - quote: the sentence(s) the fact comes from, COPIED CHARACTER BY CHARACTER from one passage,
    in the passage's own language: one contiguous stretch of 8 to 80 words. No paraphrase, no
    fixing typos, no merging distant sentences. A program checks the quote against the text and
    discards the finding if it is not literal.
  - claim: one sentence in {lang} that says what the quote says, nothing more. Every number,
    name and condition in the claim must be inside the quote. If the passage gives more detail
    elsewhere, widen the quote or make a second finding. State what the paper says, not what it
    omits, and do not overstate ("in simulation", "on one task" when the quote says so).
  - passage: the id of the passage it was copied from, e.g. "P3".
- relevance: 0-10, how directly this paper answers the question (0 = unrelated, 10 = it studies
  exactly this). If nothing relevant, return no findings and relevance 0-2.
- note: one short sentence in {lang} saying what the paper does with respect to the question, so
  the student understands its relevance at a glance, e.g. "Ajusta una diffusion policy con RL; no
  la compara con behavior cloning." Only what the passages show. Always fill it in, above all when
  there are no findings.
- stance: only for yes/no questions; this paper's answer: "yes", "no", "mixed" (depends on
  conditions or split results), "unclear" (relevant but does not settle it) or "not_addressed".
  For open questions always "not_addressed".
- stance_quote / stance_passage: literal quote that best shows the stance (same copying rules);
  empty strings when stance is "not_addressed".
- study: what kind of evidence this paper is, judged only from the passages:
  - type: one of the allowed values.
  - real_robot: were results obtained on physical hardware?
  - baselines: does it compare against other methods?
  - trials_reported: does it report number of trials/runs/seeds or statistics (std, CI, significance)?
  - code_available: does it say code/data are released?
  Use "unclear" whenever the passages do not say.
  - setup_quote: literal quote describing the experimental setup (robot, simulator, number of
    trials...), or "" if none.
- missing: only when you saw just the abstract. importance 0-3: how much the full text could change
  the answer (0 = abstract is enough, 3 = the answer hinges on details the abstract omits, such as
  the actual numbers, conditions or whether it was tested on a real robot). what: in {lang}, one
  short sentence naming what you would look for in the full text. With full text: importance 0 and
  what "".
"""

EVIDENCE_SCHEMA = _obj({
    "relevance": {"type": "integer", "minimum": 0, "maximum": 10},
    "note": _S,
    "findings": {"type": "array", "maxItems": 5, "items": _obj({"claim": _S, "quote": _S, "passage": _S})},
    "stance": {"type": "string", "enum": ["yes", "no", "mixed", "unclear", "not_addressed"]},
    "stance_quote": _S, "stance_passage": _S,
    "study": _obj({"type": {"type": "string", "enum": STUDY_TYPES}, "real_robot": _YNU, "baselines": _YNU,
                   "trials_reported": _YNU, "code_available": _YNU, "setup_quote": _S}),
    "missing": _obj({"importance": {"type": "integer", "minimum": 0, "maximum": 3}, "what": _S}),
})

# --- síntesis ------------------------------------------------------------------------------

ANSWER_SYSTEM = """You write the answer to a research question for a robotics engineering student, using ONLY the
numbered evidence items [E1], [E2]... Each item is a claim extracted from a paper together with
the literal quote behind it and whether it came from the full text or only the abstract.

Rules:
- Write in {lang}. 3 to 7 sentences. The first sentence answers the question directly.
- Every sentence must be entailed by the QUOTES of the evidence ids you attach to it (1 to 4
  ids); the claims are only summaries of the quotes. Do not add a number, name, task count or
  degree of certainty that is not inside those quotes. Do not write any sentence you cannot
  attach evidence to. No outside knowledge, no filler.
- Synthesize across papers: group agreeing results, state disagreements, and say under which
  conditions a result holds (simulation vs real robot, task, platform). Keep numbers exact.
- Be honest about strength: if the evidence is thin, comes from abstracts only (see each item's
  tag), is from simulation only, or never compares the two things directly, say so in one
  sentence and attach the items it refers to.
- Do not mention item ids or paper names inside the sentence text; the interface shows the
  sources next to each sentence. Plain text; LaTeX between $...$ is allowed for math.
- If the evidence does not answer the question, return one sentence saying so (with the closest
  items attached) rather than guessing.
- Items tagged "student's paper" come from papers the student added or brought in full text
  himself; he wants to see what each one contributes. When such an item bears on the question,
  attach it to the sentence it supports (with other items that agree), or give it its own sentence
  if it adds a distinct result. The rules above still apply to it: never stretch a sentence or the
  verdict to fit it, and leave it out if it does not bear on the question.
- short: a 3-8 word verdict in {lang} (e.g. "Sí, en manipulación con demostraciones")."""

ANSWER_SCHEMA = _obj({
    "short": _S,
    "sentences": {"type": "array", "minItems": 1, "maxItems": 8,
                  "items": _obj({"text": _S, "evidence": {"type": "array", "items": _S, "minItems": 1,
                                                          "maxItems": 4}})},
})

# --- ¿la cita sostiene la frase? ---------------------------------------------------------

SUPPORT_SYSTEM = """You are a strict fact-checker. For each numbered sentence you get the literal quotes (from
scientific papers) that are supposed to support it, each tagged with its paper and whether it
was read from the full text or only from the abstract. Judge ONLY from the quotes and tags:
- "supported": the quotes, taken together, state what the sentence says (numbers, direction,
  conditions).
- "partial": the quotes support the main point but the sentence adds a detail, a number, a
  generalization or a degree of certainty the quotes do not contain.
- "unsupported": the quotes do not say this, or say something different.
A sentence about the limits of the evidence ("only abstracts were read", "none of them compares
X with Y directly", "only in simulation") is "supported" when the tags and quotes are consistent
with it: absence of a statement cannot be quoted. Translating or summarizing a quote faithfully
is fine; adding content is not. Return one verdict per sentence, in order, with a short reason in {lang}
only when the verdict is not "supported" (else "")."""

SUPPORT_SCHEMA = _obj({
    "verdicts": {"type": "array", "items": _obj({
        "n": {"type": "integer"}, "verdict": {"type": "string", "enum": ["supported", "partial", "unsupported"]},
        "reason": _S})},
})

# --- tabla de extracción -----------------------------------------------------------------

EXTRACT_SYSTEM = """You fill in a data-extraction table for a robotics engineering student. For ONE paper you get
numbered passages [P1], [P2]... (the abstract, or the abstract plus passages of the full text) and a
list of columns, each with an id, a name and the instruction of what to extract.

For each column return:
- column: the column id.
- found: false if the passages do not contain the information. Never guess or use outside
  knowledge; "not reported" is a valid and useful result.
- value: the extracted value in {lang}, as short as the instruction allows (a few words, a number
  with its unit, or one sentence). Keep technical terms and names as written. "" if not found.
- quote: the text the value comes from, COPIED CHARACTER BY CHARACTER from one passage (3 to 50
  words, original language). A program checks it against the paper and rejects the cell if it is
  not literal. "" if not found.
- passage: id of the passage the quote was copied from ("" if not found)."""

EXTRACT_SCHEMA = _obj({
    "cells": {"type": "array", "items": _obj({
        "column": _S, "found": {"type": "boolean"}, "value": _S, "quote": _S, "passage": _S})},
})

# --- chat con un PDF -----------------------------------------------------------------------

CHAT_SYSTEM = """You help a robotics engineering student understand ONE paper. You get numbered passages
[P1], [P2]... retrieved from the paper for the student's message, plus the recent conversation.

Rules:
- Answer in {lang}, clearly and concretely, as a good teaching assistant: explain terms the first
  time, give the intuition, then the detail. Use Markdown; write math as LaTeX between $...$ or
  $$...$$.
- The answer is a list of blocks. Each block is a short paragraph (1-3 sentences) with the literal
  quotes from the passages that back it: quotes copied CHARACTER BY CHARACTER (5 to 50 words,
  original language) with their passage id. A program verifies them and shows them highlighted in
  the PDF. A block that only explains general background (not something the paper says) may have
  no quotes, and must then set "background": true.
- If the passages do not contain the answer, say so plainly instead of guessing, and suggest what
  to look for."""

CHAT_SCHEMA = _obj({
    "blocks": {"type": "array", "minItems": 1, "maxItems": 8, "items": _obj({
        "text": _S, "background": {"type": "boolean"},
        "quotes": {"type": "array", "maxItems": 3, "items": _obj({"quote": _S, "passage": _S})}})},
})

EQUATION_SYSTEM = """You explain a region a robotics engineering student cropped from a paper's PDF: usually an
equation, sometimes a table, figure or algorithm. You get the image and the text of that page
(and the previous one) as passages [P1], [P2]...

Return:
- kind: "equation", "table", "figure", "algorithm" or "text".
- latex: for an equation, its faithful LaTeX transcription (no surrounding $); otherwise "".
- blocks: the explanation in {lang}, as a list of short paragraphs (Markdown, math in $...$):
  1. what it expresses in one sentence, in plain words;
  2. each symbol or column and what it means, using the paper's own definitions;
  3. the intuition: why it has this form, what happens when a term grows or vanishes;
  4. how it is used in the paper (what it feeds into).
  Attach to each block the literal quotes from the page text that back it (e.g. where a symbol is
  defined), copied CHARACTER BY CHARACTER with their passage id; a program verifies them. If the
  page text does not define a symbol, say you are inferring it from convention and set
  "background": true on that block.
A student with basic calculus and linear algebra should be able to follow."""

EQUATION_SCHEMA = _obj({
    "kind": {"type": "string", "enum": ["equation", "table", "figure", "algorithm", "text"]},
    "latex": _S,
    "blocks": CHAT_SCHEMA["properties"]["blocks"],
})


def lang_name(code: str) -> str:
    return LANG_NAMES.get((code or "es")[:2].lower(), "the language of the question")
