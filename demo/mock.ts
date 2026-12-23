// El servidor de la demo, dentro de la página: contesta a /api con lo inventado en data.ts. La web es la de
// siempre; solo se cambia `fetch`. Las reglas de estilo propias (server/custom.ts) son las de verdad y funcionan
// con cualquier texto. Lo que en PERFACT hace Claude está preparado y solo vale para el ejemplo; si no, se dice.
import { toast } from 'sonner';
import { customMatches } from '../server/custom';
import { insideLiteral } from '../server/rules';
import { mergeIssues, parasToSegments, splitParagraphs } from '../shared/text';
import type { CheckRequest, DeepCheckEvent, DeepCheckRequest, Issue, RewriteEvent, RewriteRequest, SynonymsRequest } from '../shared/types';
import type { Alert, ChatMessage, Paper, Question, QuestionSummary, Run, Settings, Table } from '../web/src/lib/api';
import type { Run as WritingRun } from '../web/src/write/research';
import * as d from './data';
import basil from './papers/basil.pdf?url';
import noise from './papers/noise.pdf?url';

const NO_CLAUDE = 'La demo no llama a Claude.';
const ONLY_HERE = 'Esto necesita PERFACT instalado: la demo no se conecta a ningún sitio.';
const PDFS: Record<number, string> = { 1: basil, 2: noise };

class Refuse extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
  }
}
const seconds = () => Date.now() / 1000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- textos: el ejemplo, la primera vez ----------

if (!localStorage.getItem('perfact.docs')) {
  localStorage.setItem('perfact.docs', JSON.stringify([{ id: 'ejemplo', title: d.TITLE, updated: Date.now(), goal: 200 }]));
  localStorage.setItem('perfact.current', JSON.stringify('ejemplo'));
  localStorage.setItem('perfact.doc.ejemplo.text', JSON.stringify(d.TEXT));
}
// La «base» de textos vive lo que la página; lo que se escribe queda en este navegador, como en la aplicación.
const texts = { id: crypto.randomUUID(), rev: 0, rows: new Map<string, { value: string | null; rev: number }>() };

// ---------- estado ----------

const papers = d.papers;
const settings: Settings = {
  model_fast: 'haiku', model_smart: 'sonnet', concurrency: 4, max_calls_per_hour: 200, papers_per_question: 20, writing_papers_per_topic: 20, proxy_template: '', contact_email: '',
  s2_api_key: false, openalex_api_key: false, zotero_url: '', zotero_api_key: false, zotero_collection: '', language: 'es',
};
let calls = 31;
let alerts: Alert[] = [d.alert];
const tables = new Map<number, Table>([[1, d.table]]);
const chats = new Map<number, ChatMessage[]>([[1, d.firstChat]]);

interface Asked {
  id: number;
  text: string;
  created: number;
  collect: boolean;
  /** Cuándo empezó la fase en curso, y si ya se pulsó «Hecho». */
  since: number;
  started: boolean;
  ids: number[];
}
const asked = new Map<number, Asked>([[1, { id: 1, text: d.QUESTION, created: d.askedAt, collect: true, since: 0, started: true, ids: [...d.collectIds] }]]);

function runOf(q: Asked): Run {
  const t = seconds() - q.since;
  const base: Run = { id: q.id, question_id: q.id, parent_id: null, status: 'running', stage: null, error: null, result: null, diff: null, stats: null, created_at: q.created, finished_at: null, collect: null, papers: Object.fromEntries(q.ids.map((id) => [id, papers[id]!])) };
  if (!q.started) {
    if (t < 1.5) return { ...base, stage: { stage: 'plan' } };
    if (t < 3.5) return { ...base, stage: { stage: 'search' } };
    return { ...base, status: 'collecting', collect: { paper_ids: q.ids, scores: d.scores } };
  }
  const read = Math.floor(t / 0.7);
  if (read < q.ids.length) return { ...base, stage: { stage: 'read', done: read, total: q.ids.length } };
  const after = t - q.ids.length * 0.7;
  if (after < 2) return { ...base, stage: { stage: 'write' } };
  if (after < 3.5) return { ...base, stage: { stage: 'check' } };
  // La primera pregunta trae papers «tuyos»; en una nueva no has añadido ninguno.
  return { ...base, papers: { ...papers }, status: 'done', finished_at: seconds(), stats: { calls_new: 9, calls_reused: 0 }, result: { ...d.result, question: q.text, mine: q.id === 1 ? d.result.mine : [] } };
}
const question = (q: Asked): Question => {
  const run = runOf(q);
  return { id: q.id, text: q.text, mode: 'auto', created_at: q.created, collect: !q.collect ? null : q.started ? 'done' : 'waiting', run, runs: [{ id: run.id, status: run.status, created_at: q.created, stats: run.stats }], stale: [] };
};
const summary = (q: Asked): QuestionSummary => {
  const run = runOf(q);
  return { id: q.id, text: q.text, created_at: q.created, status: run.status, short: run.result?.short ?? null, yes_no: true, papers: q.ids.length, runs: 1 };
};
const need = <T,>(v: T | undefined, what = 'Eso no está en la demo.'): T => {
  if (v === undefined) throw new Refuse(what, 404);
  return v;
};

// ---------- escribir ----------

function check({ text, mode, picky }: CheckRequest) {
  const paras = splitParagraphs(text, mode === 'auto' ? null : mode);
  const issues: Issue[] = [];
  for (const p of paras) {
    const own = customMatches(p.text, p.lang, picky);
    const words = [...p.text.matchAll(/\p{L}+/gu)].flatMap((m) => {
      const good = d.TYPOS[m[0].toLowerCase()];
      if (!good) return [];
      const fixed = /^\p{Lu}/u.test(m[0]) ? good[0]!.toUpperCase() + good.slice(1) : good;
      return [{ offset: m.index, length: m[0].length, ruleId: 'DEMO_ORTOGRAFIA', title: 'Ortografía', category: 'correctness' as const, message: 'Posible error ortográfico.', replacements: [fixed], issueType: 'misspelling' }];
    });
    for (const m of [...own, ...words]) {
      if (insideLiteral(p.text, m.offset, m.length)) continue;
      const offset = p.offset + m.offset;
      issues.push({ ...m, offset, id: `${m.ruleId}-${offset}-${m.length}`, lang: p.lang, source: 'lt' });
    }
  }
  return { issues: mergeIssues(issues), segments: parasToSegments(paras) };
}

function lines<E>(run: (send: (e: E) => void) => Promise<void>): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(c) {
      const send = (e: E) => {
        try {
          c.enqueue(enc.encode(`${JSON.stringify(e)}\n`));
        } catch {
          // La vista ya no escucha.
        }
      };
      await run(send);
      try {
        c.close();
      } catch {
        // Cancelado.
      }
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } });
}

const TONE = { shorter: 'short', formal: 'formal' } as Record<string, 'short' | 'formal'>;
const rewrite = (r: RewriteRequest) =>
  lines<RewriteEvent>(async (send) => {
    await wait(500);
    const key = TONE[r.tone] ?? 'plain';
    let out = r.text;
    if (r.tone !== 'custom' && r.tone !== 'translate') for (const [re, to] of d.REWRITES) out = out.replace(re, to[key]);
    if (out === r.text || r.avoid?.includes(out)) return send({ t: 'error', msg: `${NO_CLAUDE} Aquí solo sabe reescribir una vez, y por frases enteras, el texto de ejemplo.` });
    for (const piece of out.match(/\S+\s*/g) ?? []) {
      send({ t: 'delta', v: piece });
      await wait(28);
    }
    send({ t: 'done' });
  });

const deepCheck = (r: DeepCheckRequest) =>
  lines<DeepCheckEvent>(async (send) => {
    await wait(1400);
    const issues = d.DEEP.flatMap((x): Issue[] => {
      const at = r.text.indexOf(x.quote);
      if (at < 0) return [];
      const offset = (r.offset ?? 0) + at + x.quote.indexOf(x.bad);
      return [{ id: `ai-${offset}-${x.bad.length}`, offset, length: x.bad.length, message: x.message, title: x.title, replacements: [x.fix], category: x.category, ruleId: 'AI', issueType: 'ai', lang: 'es', source: 'ai' }];
    });
    if (!issues.length) return send({ t: 'error', msg: `${NO_CLAUDE} La revisión a fondo está preparada solo para el texto de ejemplo.` });
    send({ t: 'issues', issues, done: 1, total: 1 });
    send({ t: 'done' });
  });

let analysis: { text: string; at: number } | null = null;
function analyze(text: string) {
  if (!d.sources.claims.some((c) => text.includes(c.text.slice(0, -1)))) throw new Refuse(`${NO_CLAUDE} Las fuentes están preparadas solo para el texto de ejemplo.`);
  analysis = { text, at: seconds() };
  calls += 14;
  return { run_id: 1, reused: false };
}
function writingRun(): WritingRun {
  if (!analysis) throw new Refuse('Vuelve a pulsar «Buscar fuentes».', 404);
  const t = seconds() - analysis.at;
  const base: WritingRun = { id: 1, status: 'running', stage: null, error: null, result: null, stats: null };
  if (t < 1) return { ...base, stage: { stage: 'extract' } };
  if (t < 2) return { ...base, stage: { stage: 'search' } };
  if (t < 5) return { ...base, stage: { stage: 'read', done: Math.min(8, Math.floor((t - 2) * 3)), total: 8 } };
  if (t < 6) return { ...base, stage: { stage: 'check' } };
  const { text } = analysis;
  // Cada frase, donde esté ahora en el texto; las que ya no están, fuera.
  const place = <C extends { text: string }>(c: C) => {
    const start = text.indexOf(c.text.slice(0, -1));
    return { ...c, start: start < 0 ? null : start, end: start < 0 ? null : start + c.text.length };
  };
  const claims = d.sources.claims.map(place).filter((c) => c.start !== null);
  return { ...base, status: 'done', result: { ...d.sources, thesis: d.sources.thesis && place(d.sources.thesis), claims }, stats: { calls_new: 14, calls_reused: 0, claims_reused: 0, claims_searched: claims.length, papers_read: 8, seconds: 6 } };
}

// ---------- referencias ----------

const key = (p: Paper) => `${(p.authors[0] ?? 'anon').split(' ').at(-1)!.toLowerCase().replace(/[^a-z]/g, '')}${p.year}`;
const bibtex = (list: Paper[]) =>
  list.map((p) => `@article{${key(p)},\n  author = {${p.authors.join(' and ')}},\n  title = {{${p.title}}},\n  journal = {${p.venue}},\n  year = {${p.year}},\n  doi = {${p.doi}}\n}\n`).join('\n');
const ris = (list: Paper[]) =>
  list.map((p) => ['TY  - JOUR', ...p.authors.map((a) => `AU  - ${a}`), `TI  - ${p.title}`, `JO  - ${p.venue}`, `PY  - ${p.year}`, `DO  - ${p.doi}`, 'ER  - ', ''].join('\n')).join('\n');
const file = (body: string, name: string, type = 'text/plain') => new Response(body, { headers: { 'Content-Type': `${type}; charset=utf-8`, 'Content-Disposition': `attachment; filename="${name}"` } });
const pick = (ids: number[]) => ids.flatMap((id) => papers[id] ?? []);

function csv(t: Table) {
  const cellText = (v: string | null) => `"${(v ?? '').replaceAll('"', '""')}"`;
  return [['Paper', ...t.columns.map((c) => c.name)], ...t.rows.map((r) => [r.paper.label, ...t.columns.map((c) => r.cells[c.id]?.value ?? '')])].map((r) => r.map(cellText).join(',')).join('\r\n');
}

// ---------- rutas ----------

type Handler = (m: string[], body: any, url: URL) => unknown;
const id = (s: string | undefined) => Number(s);
const tableOf = (s: string | undefined) => need(tables.get(id(s)));
const ROUTES: [method: string, path: RegExp, run: Handler][] = [
  ['GET', /^\/api\/health$/, () => ({ ok: true, languagetool: { url: 'reglas de la demo', local: true, premium: false }, ai: { available: true } })],
  ['POST', /^\/api\/check$/, (_, b: CheckRequest) => check(b)],
  ['POST', /^\/api\/rewrite$/, (_, b: RewriteRequest) => rewrite(b)],
  ['POST', /^\/api\/deep-check$/, (_, b: DeepCheckRequest) => deepCheck(b)],
  ['POST', /^\/api\/synonyms$/, (_, b: SynonymsRequest) => ({ word: b.word, lang: b.lang, available: true, groups: (d.SYNONYMS[b.word.toLowerCase()] ?? []).map((words) => ({ words })) })],
  ['GET', /^\/api\/texts$/, (_, _b, url) => ({ id: texts.id, rev: texts.rev, items: [...texts.rows].filter(([, v]) => v.rev > Number(url.searchParams.get('since'))).map(([k, v]) => ({ key: k, ...v })) })],
  ['PUT', /^\/api\/texts$/, (_, b: { key: string; value: string | null; base: number }) => {
    if ((texts.rows.get(b.key)?.rev ?? 0) !== b.base) throw new Refuse('Choque');
    texts.rows.set(b.key, { value: b.value, rev: ++texts.rev });
    return { rev: texts.rev };
  }],

  ['GET', /^\/api\/writing\/status$/, () => ({ ok: true, max_claims: 8, papers_per_topic: 20 })],
  ['POST', /^\/api\/writing\/analyze$/, (_, b: { text: string }) => analyze(b.text)],
  ['GET', /^\/api\/writing\/runs\/\d+$/, () => writingRun()],
  ['POST', /^\/api\/writing\/references$/, (_, b: { paper_ids: number[]; format: string }) => {
    const list = pick(b.paper_ids);
    if (b.format === 'cards') return list.map(d.card);
    return new Response(b.format === 'bibtex' ? bibtex(list) : b.format === 'ris' ? ris(list) : list.map((p) => d.card(p).reference).join('\n'), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }],

  ['GET', /^\/api\/status$/, () => ({
    claude: { calls_last_hour: calls, max_calls_per_hour: settings.max_calls_per_hour, calls_last_day: calls + 58, input_tokens_day: 412_000, output_tokens_day: 38_000, cached_answers: 126, paused_until: null, pause_reason: '' },
    openalex: {}, wanted: d.wanted.length, alerts_unseen: alerts.reduce((n, a) => n + a.unseen, 0), library: Object.values(papers).filter((p) => p.in_library).length, fulltexts: 2,
  })],
  ['GET', /^\/api\/session$/, () => ({ password: false })],
  ['GET', /^\/api\/settings$/, () => settings],
  ['PUT', /^\/api\/settings$/, (_, b: Partial<Settings>) => {
    // Una clave de verdad no pinta nada aquí: se rechaza en vez de guardarla.
    if ([b.s2_api_key, b.openalex_api_key, b.zotero_api_key].some((k) => typeof k === 'string' && k)) throw new Refuse('No pongas claves en la demo: aquí no sirven para nada.');
    return Object.assign(settings, b);
  }],

  ['POST', /^\/api\/search$/, (_, b: { q: string }) => ({
    plan: { ...d.result.plan, english_question: b.q },
    report: { ...d.result.searched!, notes: ['En la demo salen siempre los mismos papers inventados, busques lo que busques.'] },
    results: Object.values(papers).filter((p) => d.scores[p.id]).map((p) => ({ ...p, score: d.scores[p.id]!, similarity: d.scores[p.id]! })).sort((a, b2) => b2.score - a.score),
  })],

  ['GET', /^\/api\/questions$/, () => [...asked.values()].reverse().map(summary)],
  ['POST', /^\/api\/questions$/, (_, b: { text: string; collect: boolean }) => {
    if (!/plant|maceta|voz|habl/i.test(b.text)) throw new Refuse(`${NO_CLAUDE} Solo sabe contestar a preguntas sobre hablar a las plantas. Prueba con «${d.QUESTION}»`);
    const q: Asked = { id: Math.max(...asked.keys(), 1) + 1, text: b.text, created: seconds(), collect: b.collect, since: seconds(), started: !b.collect, ids: [...d.collectIds] };
    asked.set(q.id, q);
    calls += 1;
    return { question_id: q.id, run_id: q.id };
  }],
  ['GET', /^\/api\/questions\/(\d+)$/, ([i]) => question(need(asked.get(id(i)), 'Esa pregunta no está: al recargar, la demo olvida las que haces tú.'))],
  ['DELETE', /^\/api\/questions\/(\d+)$/, ([i]) => ({ ok: asked.delete(id(i)) })],
  ['POST', /^\/api\/questions\/(\d+)\/start$/, ([i]) => {
    const q = need(asked.get(id(i)));
    Object.assign(q, { started: true, since: seconds() });
    calls += 9;
    return { question_id: q.id, run_id: q.id };
  }],
  ['DELETE', /^\/api\/questions\/(\d+)\/papers\/(\d+)$/, ([i, p]) => {
    const q = need(asked.get(id(i)));
    q.ids = q.ids.filter((x) => x !== id(p));
    return { ok: true };
  }],
  ['GET', /^\/api\/questions\/(\d+)\/suggestions$/, () => [8].map((x) => ({ ...papers[x]!, score: 0.8, similarity: 0.8 }))],

  ['GET', /^\/api\/papers$/, (_, _b, url) => Object.values(papers).filter((p) => (url.searchParams.get('scope') === 'fulltext' ? p.fulltext : p.in_library))],
  ['GET', /^\/api\/papers\/(\d+)$/, ([i]) => {
    const p = need(papers[id(i)]);
    return { ...p, page_sizes: d.pageSizes(p.id), questions: d.collectIds.includes(p.id) && asked.has(1) ? [{ id: 1, text: d.QUESTION }] : [] };
  }],
  ['POST', /^\/api\/papers\/(\d+)\/save$/, ([i], b: { saved: boolean }) => Object.assign(need(papers[id(i)]), { in_library: b.saved })],
  ['GET', /^\/api\/papers\/(\d+)\/pdf$/, ([i]) => real(need(PDFS[id(i)]))],
  ['GET', /^\/api\/papers\/(\d+)\/graph$/, ([i]) => {
    if (id(i) !== 1) throw new Refuse('En la demo solo está el grafo de «Daily speech and basil growth».', 404);
    return d.graph;
  }],
  ['GET', /^\/api\/papers\/(\d+)\/chat$/, ([i]) => chats.get(id(i)) ?? []],
  ['DELETE', /^\/api\/papers\/(\d+)\/chat$/, ([i]) => ({ ok: chats.delete(id(i)) })],
  ['POST', /^\/api\/papers\/(\d+)\/chat$/, async ([i], b: { message: string }) => {
    const blocks = d.chatAnswer(id(i), b.message);
    if (!blocks) throw new Refuse(`${NO_CLAUDE} Tiene preparadas las tres preguntas de la lista para los dos papers con PDF: vacía la conversación para verlas.`);
    await wait(1200);
    const log = chats.get(id(i)) ?? [];
    const next: ChatMessage[] = [...log, { id: log.length + 1, role: 'user', created_at: seconds(), text: b.message }, { id: log.length + 2, role: 'assistant', created_at: seconds(), blocks }];
    chats.set(id(i), next);
    return next;
  }],
  ['GET', /^\/api\/wanted$/, () => d.wanted],
  ['GET', /^\/api\/export$/, (_, _b, url) => {
    const list = pick((url.searchParams.get('ids') ?? '').split(',').map(Number));
    return url.searchParams.get('format') === 'ris' ? file(ris(list), 'perfact.ris') : file(bibtex(list), 'perfact.bib');
  }],
  ['GET', /^\/api\/zotero\/status$/, () => ({ running: false, local_api: false })],
  ['GET', /^\/api\/zotero\/collections$/, () => []],

  ['GET', /^\/api\/tables$/, () => [...tables.values()].map((t) => ({ id: t.id, name: t.name, created_at: d.askedAt, papers: t.rows.length, columns: t.columns.length }))],
  ['GET', /^\/api\/tables\/presets$/, () => d.table.columns.map(({ name, instruction }) => ({ name, instruction }))],
  ['GET', /^\/api\/tables\/(\d+)\/csv$/, ([i]) => file(csv(tableOf(i)), 'tabla.csv', 'text/csv')],
  ['GET', /^\/api\/tables\/(\d+)$/, ([i]) => tableOf(i)],
  ['PATCH', /^\/api\/tables\/(\d+)$/, ([i], b: { name: string }) => Object.assign(tableOf(i), { name: b.name })],
  ['DELETE', /^\/api\/tables\/(\d+)$/, ([i]) => ({ ok: tables.delete(id(i)) })],
  ['DELETE', /^\/api\/tables\/(\d+)\/columns\/(\d+)$/, ([i, c]) => {
    const t = tableOf(i);
    return Object.assign(t, { columns: t.columns.filter((x) => x.id !== id(c)) });
  }],
  ['DELETE', /^\/api\/tables\/(\d+)\/papers\/(\d+)$/, ([i, p]) => {
    const t = tableOf(i);
    return Object.assign(t, { rows: t.rows.filter((r) => r.paper.id !== id(p)) });
  }],

  ['GET', /^\/api\/alerts$/, () => alerts],
  ['POST', /^\/api\/alerts\/(\d+)\/seen$/, () => (alerts = alerts.map((a) => ({ ...a, unseen: 0, hits: a.hits.map((h) => ({ ...h, seen: true })) })))],
  ['POST', /^\/api\/alerts\/(\d+)\/check$/, () => ({ new: 0, alerts })],
  ['DELETE', /^\/api\/alerts\/(\d+)$/, ([i]) => (alerts = alerts.filter((a) => a.id !== id(i)))],
];

const real = window.fetch.bind(window);

export async function answer(url: URL, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  await wait(60); // un servidor de verdad no es instantáneo: así se ven los estados de carga
  if (init.signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
  try {
    for (const [verb, path, run] of ROUTES) {
      const m = verb === method ? path.exec(url.pathname) : null;
      if (!m) continue;
      const out = await run(m.slice(1), typeof init.body === 'string' ? JSON.parse(init.body) : undefined, url);
      return out instanceof Response ? out : Response.json(out);
    }
    throw new Refuse(ONLY_HERE, 501);
  } catch (e) {
    if (!(e instanceof Refuse)) throw e;
    return Response.json({ detail: e.message, error: e.message }, { status: e.status });
  }
}

window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return real(input, init);
  return answer(url, init);
};

// Los enlaces de descarga (RIS, BibTeX, CSV) van directos al servidor: aquí se contestan igual que lo demás.
document.addEventListener('click', async (e) => {
  if ((e.target as Element | null)?.closest?.('a[href*="doi.org/10.5555/"]')) {
    e.preventDefault();
    toast('Este paper es inventado: su DOI no lleva a ningún sitio.');
    return;
  }
  const a = (e.target as Element | null)?.closest?.('a[href^="/api/"]') as HTMLAnchorElement | null | undefined;
  if (!a) return;
  e.preventDefault();
  const res = await answer(new URL(a.href));
  const name = /filename="(.+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'perfact.txt';
  const href = URL.createObjectURL(await res.blob());
  Object.assign(document.createElement('a'), { href, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}, true);
