// Cliente de la parte de investigación de PERFACT (research/, Python), que llega por el mismo
// origen que la web: el servidor de Node le pasa todo /api que no es de escritura. Le mandamos
// el texto y devuelve la tesis, las afirmaciones que piden fuente y, para cada una, papers a
// favor y en contra con la frase literal ya comprobada.

export type Stance = 'supports' | 'contradicts' | 'nuances';
export type ClaimStatus = 'supported' | 'contested' | 'against' | 'nuanced' | 'none';

export interface Evidence {
  paper_id: number;
  stance: Stance;
  /** Frase literal del paper, ya encontrada en su texto. */
  quote: string;
  source: 'fulltext' | 'abstract';
  page: number | null;
  section: string | null;
  note: string;
  checked: boolean;
  /** Si la cita contiene la cifra o el hallazgo concreto de la frase. */
  specific?: boolean | null;
}

/** Un dato de una serie oficial (Eurostat, INE, OCDE…, vía DBnomics), ya comprobado en código. */
export interface DataEvidence {
  series: string;
  provider: string;
  dataset: string;
  name: string;
  period: string;
  value: number;
  url: string;
  stance: Stance;
  note: string;
  checked: boolean;
  /** «(Eurostat, 2024)» */
  intext: string;
  /** Referencia APA 7 del conjunto de datos. */
  reference: string;
  /** La misma referencia como @misc de BibTeX. */
  bibtex?: string;
  ieee?: string;
  /** Hay otro dato al menos un año más nuevo: este se enseña, pero no decide. */
  outdated?: boolean;
  /** «El más alto de la UE»: el puesto del país entre los 27 con esa misma serie. */
  rank?: { position: number; of: number; order: 'highest' | 'lowest' };
}

/** Una referencia de la lista: un paper (id numérico) o un conjunto de datos (id de la serie). */
export interface Ref {
  id: number | string;
  label: string;
  reference: string;
  /** La misma referencia en formato IEEE, sin número. */
  ieee?: string;
  /** «Chi et al., 2023»: cómo se cita en el texto (falta en las guardadas antes de tenerlo). */
  cite?: string;
  /** Otras formas de citarla que hay en el texto: «Florence & Lynch, 2022» en inglés, «Florence y Lynch, 2022» en español. */
  also?: string[];
  /** Solo los datos oficiales: su @misc. Los papers lo piden al servidor por id. */
  bibtex?: string;
}

/** Dónde está cada afirmación en el texto actual, para marcarla en el editor. */
export interface ClaimMark {
  id: string;
  from: number;
  to: number;
  status: ClaimStatus;
}

export interface CitationText {
  paper_ids: number[];
  text: string;
  /** Series de datos oficiales que cita. */
  data?: string[];
}

export interface Claim {
  id: string;
  kind: 'claim' | 'thesis';
  /** Posición de la frase en el texto que se analizó (null si la tesis no está escrita tal cual). */
  start: number | null;
  end: number | null;
  text: string;
  english: string;
  evidence: Evidence[];
  /** Datos oficiales (falta en resultados guardados antes de que existieran). */
  data?: DataEvidence[];
  status: ClaimStatus;
  /** Con `series`, la cita es un dato oficial y trae su `reference`. */
  citation:
    | (CitationText & {
        series?: string;
        reference?: string;
        bibtex?: string;
        /** Con fuentes en contra: «(Chi et al., 2023; pero véase Lee, 2024)». */
        both?: CitationText;
      })
    | null;
  /** La cifra o el hallazgo de la frase que ninguna fuente encontrada contiene. */
  missing?: string;
  reused: boolean;
}

export interface PaperCard {
  id: number;
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  url: string | null;
  fulltext: boolean;
  label: string;
  /** «(Chi et al., 2023)» */
  intext: string;
  /** Referencia APA 7. */
  reference: string;
  ieee?: string;
}

export interface SourcesResult {
  language: string;
  thesis: Claim | null;
  claims: Claim[];
  sentences: number;
  papers: Record<string, PaperCard>;
}

export interface RunStats {
  calls_new: number;
  calls_reused: number;
  claims_reused: number;
  claims_searched: number;
  papers_read: number;
  seconds?: number;
}

export interface Run {
  id: number;
  status: 'running' | 'done' | 'error';
  stage: { stage: 'extract' | 'search' | 'fulltext' | 'read' | 'check'; done?: number; total?: number } | null;
  error: string | null;
  result: SourcesResult | null;
  stats: RunStats | null;
}

export class ResearchError extends Error {
  /** true si la parte de investigación no responde (no está arrancada). */
  offline: boolean;
  constructor(message: string, offline = false) {
    super(message);
    this.offline = offline;
  }
}

async function call<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: init?.json !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: init?.json !== undefined ? JSON.stringify(init.json) : undefined,
    });
  } catch {
    throw new ResearchError('La parte de investigación no responde. Cierra PERFACT y vuelve a abrirlo.', true);
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { detail?: string };
    throw new ResearchError(data.detail ?? `La investigación respondió ${res.status}.`, res.status === 503);
  }
  const type = res.headers.get('content-type') ?? '';
  return (type.includes('json') ? res.json() : res.text()) as Promise<T>;
}

export const research = {
  status: () => call<{ ok: boolean; max_claims: number; papers_per_topic: number }>('/api/writing/status'),
  analyze: (text: string, thesis?: string) =>
    call<{ run_id: number; reused: boolean }>('/api/writing/analyze', { method: 'POST', json: { text, thesis } }),
  run: (id: number) => call<Run>(`/api/writing/runs/${id}`),
  references: (paperIds: number[], format: 'bibtex' | 'ris' | 'apa', language = 'es') =>
    call<string>('/api/writing/references', { method: 'POST', json: { paper_ids: paperIds, format, language } }),
  /** Fichas para citar papers que ya están en PERFACT (biblioteca, respuestas). */
  cards: (paperIds: number[], language: string) =>
    call<PaperCard[]>('/api/writing/references', { method: 'POST', json: { paper_ids: paperIds, format: 'cards', language } }),
  paperUrl: (id: number) => `${import.meta.env.BASE_URL}paper/${id}`,
};

const TAIL = /[.!?…:;]*["'»”’)\]]*$/;

/**
 * Dónde está ahora la frase que se analizó: en su sitio si no se ha tocado y, si el texto se
 * movió, la aparición más cercana. Si ya lleva una cita, se encuentra sin su punto final.
 * null si la frase ya no está tal cual.
 */
export function locate(text: string, sentence: string, start: number | null): { from: number; to: number } | null {
  if (!sentence) return null;
  const core = sentence.slice(0, sentence.length - TAIL.exec(sentence)![0].length);
  for (const needle of core && core !== sentence ? [sentence, core] : [sentence]) {
    if (start !== null && text.slice(start, start + needle.length) === needle) return { from: start, to: start + needle.length };
    let best = -1;
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1))
      if (best < 0 || Math.abs(at - (start ?? 0)) < Math.abs(best - (start ?? 0))) best = at;
    if (best >= 0) return { from: best, to: best + needle.length };
  }
  return null;
}

/** true si la cita ya está puesta al final de la frase. */
export function isCited(text: string, at: { from: number; to: number }, citation: string) {
  const pos = at.to - TAIL.exec(text.slice(at.from, at.to))![0].length;
  return text.slice(at.from, pos).trimEnd().endsWith(citation) || text.slice(pos).startsWith(` ${citation}`);
}

/**
 * Dónde va la cita de una frase: antes del punto final (y de comillas o paréntesis de cierre),
 * como en APA: «… behavior cloning (Chi et al., 2023).». null si ya está puesta.
 */
export function citationEdit(text: string, at: { from: number; to: number }, citation: string) {
  if (isCited(text, at, citation)) return null;
  const pos = at.to - TAIL.exec(text.slice(at.from, at.to))![0].length;
  const before = text.slice(at.from, pos).trimEnd();
  return { from: at.from + before.length, to: pos, insert: ` ${citation}` };
}
