"""
fetch_papers.py - download every paper listed in a document (DOIs or links)
from legal open-access sources: arXiv, Unpaywall, OpenAlex, Semantic Scholar,
Europe PMC and OpenAIRE.

Usage as a script (from the PERFACT folder):
    uv run perfact-papers refs.docx -o papers
    uv run perfact-papers refs.docx -o papers --perfact            # and hand the PDFs to PERFACT
    uv run perfact-papers refs.docx -o papers --perfact --question 3

The email is optional: it is only what the Unpaywall API asks for as contact (no account).
Without it Unpaywall is skipped and the other sources still work. PERFACT uses the same
function (`candidates_for_doi`) whenever it needs a paper's full text.

Usage from Python:
    from perfact.fetch_papers import download_papers
    report = download_papers("refs.docx", "papers", email="you@example.com")

Input can be .txt, .md, .csv, .bib, .docx or .pdf.
Writes a report.csv in the output folder listing what was found and what wasn't.
"""
from __future__ import annotations

import argparse
import csv
import os
import re
import sys
import time
from pathlib import Path
from urllib.parse import unquote

import requests

DOI_RE = re.compile(r'10\.\d{4,9}/[^\s"<>,;\]\)}]+', re.I)
ARXIV_RE = re.compile(r'arxiv\.org/(?:abs|pdf)/([\w.\-/]+?\d)(?:v\d+)?(?:\.pdf)?(?=$|[\s"<>,;\)\]])', re.I)
URL_RE = re.compile(r'https?://[^\s"<>\)\]]+', re.I)

HEADERS = {"User-Agent": "fetch_papers/1.0 (open-access downloader)"}


# ---------- reading the input document ----------

def read_text(path: Path) -> str:
    ext = path.suffix.lower()
    if ext == ".docx":
        import docx  # pip install python-docx
        d = docx.Document(str(path))
        parts = [p.text for p in d.paragraphs]
        # hyperlinks are stored as relationships, not visible text
        parts += [r.target_ref for r in d.part.rels.values() if "hyperlink" in r.reltype]
        return "\n".join(parts)
    if ext == ".pdf":
        import pymupdf  # ya es dependencia de PERFACT
        with pymupdf.open(str(path)) as doc:
            parts = [page.get_text() for page in doc]
            parts += [link["uri"] for page in doc for link in page.get_links() if link.get("uri")]
        return "\n".join(parts)
    return path.read_text(encoding="utf-8", errors="ignore")


def extract_items(text: str) -> list[tuple[str, str]]:
    """Return unique [(kind, id)] where kind is 'doi', 'arxiv' or 'url'."""
    text = unquote(text)
    items: list[tuple[str, str]] = []
    seen: set[str] = set()

    def add(kind: str, ident: str):
        key = f"{kind}:{ident.lower()}"
        if key not in seen:
            seen.add(key)
            items.append((kind, ident))

    covered: list[tuple[int, int]] = []
    for m in ARXIV_RE.finditer(text):
        add("arxiv", m.group(1))
        covered.append(m.span())
    for m in DOI_RE.finditer(text):
        doi = m.group(0).rstrip(".")
        if doi.lower().endswith(".pdf"):
            doi = doi[:-4]
        if doi.lower().startswith("10.48550/arxiv."):  # arXiv DOI
            add("arxiv", doi[len("10.48550/arxiv."):])
        else:
            add("doi", doi)
        covered.append(m.span())
    # plain links with no DOI/arXiv id: keep only if they point straight at a PDF
    for m in URL_RE.finditer(text):
        s, e = m.span()
        if any(cs < e and s < ce for cs, ce in covered):
            continue
        url = m.group(0).rstrip(".")
        if url.lower().endswith(".pdf"):
            add("url", url)
    return items


# ---------- finding an open-access PDF ----------

def _get_json(url: str, **params):
    for wait in (1, 3, None):
        try:
            r = requests.get(url, params=params, headers=HEADERS, timeout=30)
            if r.status_code == 200:
                return r.json()
        except (requests.RequestException, ValueError):
            return None
        # "Too many requests" is not "no PDF": wait and ask again.
        if r.status_code not in (429, 503) or wait is None:
            return None
        time.sleep(wait)
    return None


def candidates_for_doi(doi: str, email: str | None) -> tuple[str | None, list[str]]:
    """Return (title, [pdf urls in order of preference])."""
    title, urls = None, []

    if email:
        j = _get_json(f"https://api.unpaywall.org/v2/{doi}", email=email)
        if j:
            title = j.get("title")
            for loc in [j.get("best_oa_location")] + (j.get("oa_locations") or []):
                if loc and loc.get("url_for_pdf"):
                    urls.append(loc["url_for_pdf"])

    params = {"mailto": email} if email else {}
    j = _get_json(f"https://api.openalex.org/works/doi:{doi}", **params)
    if j:
        title = title or j.get("title")
        for loc in [j.get("best_oa_location")] + (j.get("locations") or []):
            if loc and loc.get("pdf_url"):
                urls.append(loc["pdf_url"])
        arx = (j.get("ids") or {}).get("arxiv")
        if arx:
            urls.append(f"https://arxiv.org/pdf/{arx.rsplit('/', 1)[-1]}")

    j = _get_json(f"https://api.semanticscholar.org/graph/v1/paper/DOI:{doi}",
                  fields="title,openAccessPdf,externalIds")
    if j:
        title = title or j.get("title")
        pdf = (j.get("openAccessPdf") or {}).get("url")
        if pdf:
            urls.append(pdf)
        arx = (j.get("externalIds") or {}).get("ArXiv")
        if arx:
            urls.append(f"https://arxiv.org/pdf/{arx}")

    # Two more open catalogues, good for medicine and for university repositories.
    j = _get_json("https://www.ebi.ac.uk/europepmc/webservices/rest/search",
                  query=f'DOI:"{doi}"', format="json", resultType="core", pageSize=1)
    for hit in ((j or {}).get("resultList") or {}).get("result") or []:
        for u in (hit.get("fullTextUrlList") or {}).get("fullTextUrl") or []:
            if u.get("documentStyle") == "pdf" and u.get("availability") in ("Open access", "Free") and u.get("url"):
                urls.append(u["url"])

    j = _get_json("https://api.openaire.eu/graph/v2/researchProducts", pid=doi)
    for work in (j or {}).get("results") or []:
        for copy in work.get("instances") or []:
            dois = {str(p.get("value")).lower() for p in copy.get("pids") or [] if str(p.get("scheme")).lower() == "doi"}
            # OpenAIRE merges works: a copy with only other DOIs may be another paper.
            if (copy.get("accessRight") or {}).get("label") == "OPEN" and (not dois or doi.lower() in dois):
                urls += [u for u in copy.get("urls") or [] if re.search(r"pdf|/bitstream|/download", u, re.I)]

    return title, list(dict.fromkeys(urls))  # dedupe, keep order


def download_pdf(url: str, dest: Path) -> bool:
    try:
        with requests.get(url, headers=HEADERS, timeout=60, stream=True, allow_redirects=True) as r:
            if r.status_code != 200:
                return False
            it = r.iter_content(64 * 1024)
            first = next(it, b"")
            if not first.lstrip().startswith(b"%PDF"):  # landing page, not a PDF
                return False
            tmp = dest.with_suffix(".part")
            with open(tmp, "wb") as f:
                f.write(first)
                for chunk in it:
                    f.write(chunk)
            os.replace(tmp, dest)
            return True
    except requests.RequestException:
        return False


def safe_name(s: str, limit: int = 120) -> str:
    s = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", s).strip(" ._")
    return s[:limit] or "paper"


# ---------- handing the PDFs to PERFACT ----------

def send_to_perfact(report: list[dict], out_dir: Path, base: str = "http://127.0.0.1:8471",
                  question: int | None = None, verbose: bool = True) -> int:
    """Upload every downloaded PDF to a running PERFACT, which matches each one to its paper.

    With `question` (one that is waiting for its papers), papers that were not in its list join it.
    """
    sent = 0
    for row in report:
        if not row["file"]:
            continue
        path = out_dir / row["file"]
        try:
            with open(path, "rb") as f:
                r = requests.post(f"{base.rstrip('/')}/api/papers/upload",
                                  files={"files": (path.name, f, "application/pdf")},
                                  data={"question_id": question} if question else None, timeout=300)
            ok = r.status_code == 200 and not any(x.get("error") for x in r.json())
        except (requests.RequestException, ValueError):
            sys.exit(f"PERFACT no responde en {base}: arráncalo con .\\start.ps1 y repite con --perfact.")
        sent += ok
        if verbose:
            print(f"  {'en PERFACT' if ok else 'PERFACT no lo aceptó':<20} {row['id']}")
    if verbose:
        print(f"{sent} PDF en PERFACT ({base}).")
    return sent


# ---------- main entry point ----------

def download_papers(doc_path: str | Path, out_dir: str | Path = "papers",
                    email: str | None = None, delay: float = 1.0,
                    verbose: bool = True) -> list[dict]:
    """Download every DOI/link in doc_path into out_dir. Returns one dict per item."""
    doc_path, out_dir = Path(doc_path), Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    email = email or os.environ.get("UNPAYWALL_EMAIL")

    items = extract_items(read_text(doc_path))
    if verbose:
        print(f"Found {len(items)} references in {doc_path.name}")
        if not email:
            print("  (no --email given: skipping Unpaywall, which finds the most PDFs)")

    report = []
    for i, (kind, ident) in enumerate(items, 1):
        title, urls = None, []
        if kind == "doi":
            title, urls = candidates_for_doi(ident, email)
        elif kind == "arxiv":
            urls = [f"https://arxiv.org/pdf/{ident}"]
        else:
            urls = [ident]

        name = safe_name(f"{ident.replace('/', '_')}" + (f" - {title}" if title else ""))
        dest = out_dir / f"{name}.pdf"
        status, source = "not found", ""
        if dest.exists():
            status = "already downloaded"
        else:
            for u in urls:
                if download_pdf(u, dest):
                    status, source = "downloaded", u
                    break
            else:
                if urls:
                    status = "no working PDF link"

        report.append({"type": kind, "id": ident, "title": title or "",
                       "status": status, "source": source,
                       "file": dest.name if dest.exists() else ""})
        if verbose:
            print(f"[{i}/{len(items)}] {status:<20} {ident}")
        time.sleep(delay)

    with open(out_dir / "report.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=report[0].keys() if report else ["id"])
        w.writeheader()
        w.writerows(report)

    if verbose:
        ok = sum(bool(r["file"]) for r in report)
        print(f"\nDone: {ok}/{len(report)} PDFs in {out_dir}. Details in report.csv")
    return report


def main() -> None:
    p = argparse.ArgumentParser(description="Download open-access PDFs for DOIs/links in a document.")
    p.add_argument("document", help=".txt/.md/.bib/.csv/.docx/.pdf with DOIs or links")
    p.add_argument("-o", "--out", default="papers", help="output folder (default: papers)")
    p.add_argument("--email", help="optional: contact email the Unpaywall API asks for (or set UNPAYWALL_EMAIL)")
    p.add_argument("--perfact", nargs="?", const="http://127.0.0.1:8471", metavar="URL",
                   help="upload the PDFs to a running PERFACT (default URL: http://127.0.0.1:8471)")
    p.add_argument("--question", type=int, help="with --perfact: add them to this question while it waits for papers")
    p.add_argument("--delay", type=float, default=1.0, help="seconds between papers")
    a = p.parse_args()
    if not Path(a.document).exists():
        sys.exit(f"No such file: {a.document}")
    report = download_papers(a.document, a.out, a.email, a.delay)
    if a.perfact:
        send_to_perfact(report, Path(a.out), a.perfact, a.question)


if __name__ == "__main__":
    main()
