// Cliente de LanguageTool. Revisa cada párrafo con el idioma correcto, guarda en caché
// los párrafos ya revisados (al editar uno, solo ese se vuelve a pedir), filtra los
// avisos que son ruido y traduce lo que queda a nuestras categorías.

import { batchBySize, mergeIssues, parasToSegments, splitParagraphs, type Para } from '../shared/text';
import type { CheckRequest, CheckResponse, Issue, Lang } from '../shared/types';
import { customMatches } from './custom';
import { topSynonyms } from './thesaurus';
import { classify, insideLiteral, isNoise, KNOWN_WORDS, type LtMatch } from './rules';

const LT_USERNAME = process.env.LT_USERNAME;
const LT_API_KEY = process.env.LT_API_KEY;
const PREMIUM = Boolean(LT_USERNAME && LT_API_KEY);

interface Target {
  url: string;
  local: boolean;
  /** La API pública gratuita limita por IP: 20 peticiones y 75 KB por minuto, 20 KB por petición. */
  limited: boolean;
}
const isLocal = (url: string) => /\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);
const target = (url: string): Target => ({ url, local: isLocal(url), limited: !isLocal(url) && !PREMIUM });

const ENV_TARGET = process.env.LT_URL ? target(process.env.LT_URL.replace(/\/$/, '')) : null;
const PUBLIC_TARGET = target('https://api.languagetool.org/v2');
const LOCAL_TARGET = target(`http://127.0.0.1:${process.env.LT_PORT ?? 8010}/v2`);

let localUp = false;
let probedAt = 0;
/**
 * A qué LanguageTool se pregunta. Si LT_URL lo fija, a ese. Si no, al del equipo
 * (`npm run lt`) cuando está arrancado y, si no, a la API pública. Se vuelve a mirar
 * cada 15 s, así que da igual qué se arranque primero.
 */
export async function ltTarget(): Promise<Target> {
  if (ENV_TARGET) return ENV_TARGET;
  if (Date.now() - probedAt > 15_000) {
    probedAt = Date.now();
    localUp = await fetch(`${LOCAL_TARGET.url}/languages`, { signal: AbortSignal.timeout(500) }).then(
      (r) => r.ok,
      () => false,
    );
  }
  return localUp ? LOCAL_TARGET : PUBLIC_TARGET;
}

export async function ltInfo() {
  const t = await ltTarget();
  return { url: t.url, local: t.local, premium: PREMIUM && !t.local };
}

export class LtError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

// ---------- cuota de la API pública ----------

const WINDOW_MS = 60_000;
const MAX_REQUESTS = 18;
const MAX_BYTES = 70_000;
let spent: { at: number; bytes: number }[] = [];

/** 0 si la petición cabe ahora en la cuota; si no, los ms que faltan para que quepa. */
function quotaWait(t: Target, bytes: number, now = Date.now()): number {
  if (!t.limited) return 0;
  spent = spent.filter((s) => now - s.at < WINDOW_MS);
  let total = spent.reduce((n, s) => n + s.bytes, 0);
  if (spent.length < MAX_REQUESTS && total + bytes <= MAX_BYTES) return 0;
  // Cuándo habrán caducado suficientes peticiones antiguas.
  let wait = 0;
  let count = spent.length;
  for (const s of spent) {
    wait = s.at + WINDOW_MS - now;
    count--;
    total -= s.bytes;
    if (count < MAX_REQUESTS && total + bytes <= MAX_BYTES) break;
  }
  return Math.max(wait, 500);
}

// ---------- petición ----------

async function ltRequest(t: Target, text: string, ltLang: string, picky: boolean): Promise<LtMatch[]> {
  const body = new URLSearchParams({ text, language: ltLang, level: picky ? 'picky' : 'default' });
  // Quien escribe es hispanohablante: en inglés, LanguageTool avisa de los falsos amigos.
  if (ltLang.startsWith('en')) body.set('motherTongue', 'es');
  if (PREMIUM && !t.local) {
    body.set('username', LT_USERNAME!);
    body.set('apiKey', LT_API_KEY!);
  }
  spent.push({ at: Date.now(), bytes: Buffer.byteLength(text) });
  let res: Response;
  try {
    res = await fetch(`${t.url}/check`, { method: 'POST', body, signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new LtError(
      t.local
        ? `No hay respuesta de tu servidor de LanguageTool (${t.url}). ¿Está arrancado? (npm run lt)`
        : 'No se pudo contactar con LanguageTool. Comprueba tu conexión.',
      502,
    );
  }
  if (res.status === 429 || res.status === 413 || /limit/i.test(res.statusText)) {
    // Nos hemos quedado sin cuota aunque nuestras cuentas dijeran que no (otra app en la misma IP).
    spent.push(...Array.from({ length: MAX_REQUESTS }, () => ({ at: Date.now(), bytes: 0 })));
    throw new LtError('La API pública de LanguageTool ha llegado a su límite. Reintentando en un momento…', 429, 30_000);
  }
  if (!res.ok) throw new LtError(`LanguageTool respondió ${res.status}: ${(await res.text()).slice(0, 200)}`, 502);
  return ((await res.json()) as { matches: LtMatch[] }).matches;
}

// ---------- caché por párrafo ----------

/** Aviso ya filtrado y clasificado, con la posición relativa a su párrafo. */
type ParaIssue = Omit<Issue, 'id' | 'lang'>;

const CACHE_MAX = 6000; // párrafos (un documento de 100 000 caracteres son unos cientos)
const cache = new Map<string, ParaIssue[]>();
function cacheGet(key: string) {
  const v = cache.get(key);
  if (v) {
    cache.delete(key);
    cache.set(key, v); // LRU: Map conserva el orden de inserción
  }
  return v;
}
function cacheSet(key: string, v: ParaIssue[]) {
  cache.set(key, v);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
}

// Palabras que el diccionario de un idioma no conoce pero el del otro sí (true), para
// no marcar «feedback» en un texto en español ni «tapas» en uno en inglés.
const otherLangWords = new Map<string, boolean>();

const stripAccents = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '');

/**
 * Una palabra desconocida es sospechosa de ser del otro idioma si ninguna sugerencia
 * es ella misma con tildes o mayúsculas distintas («reunion» → «reunión» es un error
 * de verdad aunque «reunion» exista en inglés).
 */
function maybeForeign(word: string, replacements: string[]): boolean {
  if (!/^[\p{L}'’-]{2,}$/u.test(word)) return false;
  const base = stripAccents(word).toLowerCase();
  return !replacements.slice(0, 5).some((r) => stripAccents(r).toLowerCase() === base);
}

/** Pregunta al diccionario del otro idioma por las palabras desconocidas (una petición). */
async function lookupOtherLang(t: Target, words: string[], ltLang: string) {
  const pending = [...new Set(words)].filter((w) => !otherLangWords.has(`${ltLang}|${w}`)).slice(0, 300);
  if (pending.length === 0) return;
  // Una palabra por línea: así cada una se revisa aislada. Solo importan las de ortografía.
  const text = pending.join('\n\n');
  if (quotaWait(t, Buffer.byteLength(text)) > 0) return; // sin cuota: esta vez no se rescatan
  const matches = await ltRequest(t, text, ltLang, false).catch(() => null);
  if (!matches) return;
  let pos = 0;
  for (const w of pending) {
    const bad = matches.some((m) => m.rule.issueType === 'misspelling' && m.offset < pos + w.length && pos < m.offset + m.length);
    otherLangWords.set(`${ltLang}|${w}`, !bad);
    pos += w.length + 2;
  }
  if (otherLangWords.size > 20_000) otherLangWords.clear();
}

async function mapLimit<T>(items: T[], limit: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]!);
  });
  await Promise.all(workers);
}

export async function check(req: CheckRequest): Promise<CheckResponse> {
  const picky = req.picky === true;
  const t = await ltTarget();
  const paras = splitParagraphs(req.text, req.mode === 'auto' ? null : req.mode);
  const ltLangOf = (l: Lang) => (l === 'en' ? req.enVariant : 'es');
  const keyOf = (p: Para) => `${ltLangOf(p.lang)}|${picky ? 1 : 0}|${p.text}`;

  // 1. Qué párrafos faltan por revisar (sin repetir los idénticos).
  const missing = new Map<string, Para>();
  for (const p of paras) {
    const key = keyOf(p);
    if (!cacheGet(key) && !missing.has(key)) missing.set(key, p);
  }

  // 2. Se piden por lotes del mismo idioma, hasta donde llegue la cuota.
  let retryAfterMs = 0;
  let failure: LtError | null = null;
  const batches = (['es', 'en'] as const).flatMap((lang) =>
    batchBySize([...missing.values()].filter((p) => p.lang === lang), t.limited ? 6000 : 20_000).map((group) => ({ lang, group })),
  );
  await mapLimit(batches, t.limited ? 2 : 4, async ({ lang, group }) => {
    if (retryAfterMs || failure) return;
    const text = group.map((p) => p.text).join('\n\n');
    const wait = quotaWait(t, Buffer.byteLength(text));
    if (wait > 0) {
      retryAfterMs = wait;
      return;
    }
    let matches: LtMatch[];
    try {
      matches = await ltRequest(t, text, ltLangOf(lang), picky);
    } catch (err) {
      if (err instanceof LtError && err.status === 429) retryAfterMs = err.retryAfterMs ?? 30_000;
      else failure = err instanceof LtError ? err : new LtError('Error inesperado al revisar el texto.', 500);
      return;
    }

    // Reparte los avisos del lote entre sus párrafos.
    const perPara: ParaIssue[][] = group.map(() => []);
    const foreign: { word: string; para: number; issue: ParaIssue }[] = [];
    let start = 0;
    const starts = group.map((p) => {
      const s = start;
      start += p.text.length + 2;
      return s;
    });
    for (const m of matches) {
      let pi = starts.length - 1;
      while (pi > 0 && starts[pi]! > m.offset) pi--;
      const p = group[pi]!;
      const offset = m.offset - starts[pi]!;
      if (offset + m.length > p.text.length) continue; // cruza párrafos: no es de ninguno
      const word = p.text.slice(offset, offset + m.length);
      if (isNoise(m, word, p.text, offset, lang)) continue;
      const kind = classify(m, lang);
      const issue: ParaIssue = {
        offset,
        length: m.length,
        message: m.message,
        title: kind.title,
        replacements: m.replacements.slice(0, 5).map((r) => r.value),
        category: kind.category,
        ruleId: m.rule.id,
        issueType: m.rule.issueType,
        source: 'lt',
        url: m.rule.urls?.[0]?.value,
      };
      perPara[pi]!.push(issue);
      if (m.rule.issueType === 'misspelling' && /MORFOLOGIK|SPELLER|HUNSPELL/.test(m.rule.id) && maybeForeign(word, issue.replacements))
        foreign.push({ word, para: pi, issue });
    }

    // Palabras del otro idioma dentro de este párrafo: si su diccionario las conoce, no son faltas.
    if (foreign.length) {
      const other = lang === 'es' ? req.enVariant : 'es';
      const unknown = foreign.filter((f) => !KNOWN_WORDS.has(f.word.toLowerCase()));
      await lookupOtherLang(t, unknown.map((f) => f.word), other);
      for (const f of foreign) {
        if (KNOWN_WORDS.has(f.word.toLowerCase()) || otherLangWords.get(`${other}|${f.word}`))
          perPara[f.para] = perPara[f.para]!.filter((i) => i !== f.issue);
      }
    }
    // Reglas propias del corrector de PERFACT (lo que LanguageTool no ve y un patrón sí).
    group.forEach((p, i) => {
      for (const c of customMatches(p.text, lang, picky)) {
        if (insideLiteral(p.text, c.offset, c.length)) continue;
        // Una regla propia es más precisa que el aviso genérico de LanguageTool sobre lo
        // mismo («preveer» → «prever», no «proveer»): si se pisan, se queda la nuestra.
        perPara[i] = perPara[i]!.filter((x) => x.offset >= c.offset + c.length || x.offset + x.length <= c.offset);
        // Como en las reglas de repetición de LanguageTool: el aviso propone sinónimos.
        if (c.ruleId === 'PERFACT_REPETICION') c.replacements = topSynonyms(p.text.slice(c.offset, c.offset + c.length), lang);
        perPara[i]!.push({ ...c, source: 'lt' });
      }
      cacheSet(keyOf(p), perPara[i]!);
    });
  });

  // 3. Se monta la respuesta con lo que haya en caché (todo, o lo revisado hasta ahora).
  const issues: Issue[] = [];
  let checked = 0;
  for (const p of paras) {
    const hit = cache.get(keyOf(p));
    if (!hit) continue;
    checked++;
    for (const i of hit) {
      const offset = p.offset + i.offset;
      issues.push({ ...i, id: `${i.ruleId}-${offset}-${i.length}`, offset, lang: p.lang });
    }
  }
  // Si no se ha podido revisar nada nuevo por un fallo, es un error; si algo hay, se entrega.
  if (failure && checked === 0) throw failure;
  if (failure && !retryAfterMs) retryAfterMs = 15_000;
  if (retryAfterMs && checked === 0 && paras.length > 0 && !t.limited)
    throw new LtError('LanguageTool está saturado. Reintentando en un momento…', 429, retryAfterMs);

  return {
    issues: mergeIssues(issues),
    segments: parasToSegments(paras),
    ...(checked < paras.length ? { incomplete: { retryAfterMs: retryAfterMs || 5000, checked, total: paras.length } } : {}),
  };
}
