// Banco de pruebas de detección: pasa el corpus por el mismo `check` que usa el servidor
// y mide recall, avisos extra y falsos positivos.
//
//   npx tsx eval/run.ts                 todo el corpus
//   npx tsx eval/run.ts --only=es       solo casos de error en español (en | es | clean)
//   npx tsx eval/run.ts --filter=tilde  solo los casos de ese `kind`
//   npx tsx eval/run.ts --ai            suma la revisión a fondo con IA (gasta cuota de Claude)
//   npx tsx eval/run.ts --picky         con el modo exigente
//   npx tsx eval/run.ts --validate      comprueba el corpus sin llamar a LanguageTool
//
// Es un informe, no un test: el código de salida es siempre 0.

import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countWords } from '../shared/text';
import type { CheckResponse, Issue, Lang } from '../shared/types';
import { corpus, isClean, type Case, type ErrorCase, type ExpectedError } from './corpus';

const here = dirname(fileURLToPath(import.meta.url));
try {
  process.loadEnvFile(resolve(here, '../.env'));
} catch {
  // sin .env: se usa la API pública
}

const WAIT_429_MS = 60_000;

const args = process.argv.slice(2);
const argOf = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const only = argOf('only');
const filter = argOf('filter');
const validateOnly = args.includes('--validate');
const withAi = args.includes('--ai'); // añade la revisión a fondo con IA (gasta cuota de Claude)
const picky = args.includes('--picky'); // modo exigente

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isLetter = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const pct = (a: number, b: number) => (b === 0 ? '  n/a' : `${((100 * a) / b).toFixed(1).padStart(5)}%`);

/** Posición de `bad` en el texto, como palabra completa. -1 si no está. */
function locate(text: string, err: ExpectedError): number {
  const { bad } = err;
  let seen = 0;
  for (let i = text.indexOf(bad); i !== -1; i = text.indexOf(bad, i + 1)) {
    if (isLetter(bad[0]) && isLetter(text[i - 1])) continue;
    if (isLetter(bad[bad.length - 1]) && isLetter(text[i + bad.length])) continue;
    if (seen++ === (err.occurrence ?? 0)) return i;
  }
  return -1;
}

// ───────────────────────────── validar el corpus ─────────────────────────────

function validateCorpus(): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const c of corpus) {
    if (ids.has(c.id)) problems.push(`${c.id}: id repetido`);
    ids.add(c.id);
    if (isClean(c)) {
      const w = countWords(c.text);
      if (w < 60 || w > 200) problems.push(`${c.id}: ${w} palabras (debe tener 60–200)`);
      const lines = c.text.split('\n').filter((l) => l.trim()).length;
      if (c.lineLangs && c.lineLangs.length !== lines) problems.push(`${c.id}: lineLangs no cuadra`);
    } else {
      for (const err of c.errors) {
        if (locate(c.text, err) === -1) problems.push(`${c.id}: no encuentro «${err.bad}» en el texto`);
        if (err.good.includes(err.bad)) problems.push(`${c.id}: «${err.bad}» está en good`);
      }
    }
  }
  return problems;
}

const problems = validateCorpus();
const nErr = (l: Lang) => corpus.filter((c) => !isClean(c) && c.lang === l).length;
console.log(
  `Corpus: ${nErr('es')} casos ES, ${nErr('en')} casos EN, ${corpus.filter(isClean).length} textos limpios.`,
);
if (problems.length) {
  console.log('\nProblemas en el corpus:');
  for (const p of problems) console.log('  - ' + p);
}
if (validateOnly) process.exit(0);

// ───────────────────────────────── ejecutar ─────────────────────────────────

let selected: Case[] = corpus;
if (only === 'clean') selected = selected.filter(isClean);
else if (only === 'en' || only === 'es') selected = selected.filter((c) => !isClean(c) && c.lang === only);
if (filter) selected = selected.filter((c) => !isClean(c) && c.kind === filter);

const { check, LtError, ltInfo } = await import('../server/languagetool');
const info = await ltInfo();
console.log(`LanguageTool: ${info.url}${info.premium ? ' (premium)' : ''}. ${selected.length} casos.${withAi ? ' Con revisión a fondo (IA).' : ''}\n`);

// Todos los casos van en un solo documento (uno por párrafo, agrupados por idioma, como
// en un texto real): así se mide el mismo camino que usa la app (detección de idioma por
// párrafo, lotes, caché, filtro) y bastan unas pocas peticiones.
const order = (c: Case) => (isClean(c) ? 2 : c.lang === 'es' ? 0 : 1);
selected = [...selected].sort((x, y) => order(x) - order(y));
const starts: number[] = [];
let doc = '';
for (const c of selected) {
  starts.push(doc.length);
  doc += c.text + '\n\n';
}

async function checkAll(): Promise<CheckResponse> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await check({ text: doc, mode: 'auto', enVariant: 'en-US', picky });
      if (!res.incomplete) return res;
      process.stdout.write(`  revisado ${res.incomplete.checked}/${res.incomplete.total} párrafos; espero ${Math.ceil(res.incomplete.retryAfterMs / 1000)} s (cuota)\n`);
      await sleep(res.incomplete.retryAfterMs + 500);
    } catch (err) {
      if (!(err instanceof LtError) || attempt > 8) throw err;
      process.stdout.write(`  ${err.message} Espero ${Math.ceil((err.retryAfterMs ?? WAIT_429_MS) / 1000)} s\n`);
      await sleep(err.retryAfterMs ?? WAIT_429_MS);
    }
  }
}

interface ErrorOutcome {
  bad: string;
  good: string[];
  detected: boolean;
  fixed: boolean;
  /** Avisos que solapan con `bad`. */
  hits: { ruleId: string; span: string; replacements: string[] }[];
}
interface LangMiss {
  line: string;
  expected: Lang;
  got: Lang;
}
interface CaseResult {
  id: string;
  lang: Case['lang'];
  kind: string;
  clean: boolean;
  text: string;
  words: number;
  errors: ErrorOutcome[];
  /** En casos de error: avisos que no solapan con ningún `bad`. En limpios: todos (falsos positivos). */
  extra: { ruleId: string; span: string; message: string; replacements: string[]; category: string; lang: Lang }[];
  langMisses: LangMiss[];
  issues: Issue[];
  failed?: string;
}

function langMisses(c: Case, res: CheckResponse): LangMiss[] {
  const out: LangMiss[] = [];
  let pos = 0;
  let n = 0;
  for (const line of c.text.split('\n')) {
    if (line.trim()) {
      const expected: Lang = c.lang === 'mixed' ? c.lineLangs![n]! : c.lang;
      const seg = res.segments.find((s) => pos >= s.offset && pos < s.offset + s.length);
      if (seg && seg.lang !== expected) out.push({ line: line.slice(0, 70), expected, got: seg.lang });
      n++;
    }
    pos += line.length + 1;
  }
  return out;
}

function evaluate(c: Case, res: CheckResponse): CaseResult {
  const { text } = c;
  const spans = isClean(c)
    ? []
    : c.errors.map((err) => {
        const start = locate(text, err);
        return { err, start, end: start + err.bad.length };
      });
  const overlaps = (i: Issue, s: { start: number; end: number }) =>
    s.start !== -1 && i.offset < s.end && i.offset + i.length > s.start;

  const errors: ErrorOutcome[] = spans.map((s) => {
    const hits = res.issues.filter((i) => overlaps(i, s));
    const expected = s.err.good.map((g) => norm(text.slice(0, s.start) + g + text.slice(s.end)));
    const goodLower = s.err.good.map((g) => g.toLowerCase());
    const fixed = hits.some((i) =>
      i.replacements.some(
        (r) =>
          goodLower.includes(r.toLowerCase()) ||
          expected.includes(norm(text.slice(0, i.offset) + r + text.slice(i.offset + i.length))),
      ),
    );
    return {
      bad: s.err.bad,
      good: s.err.good,
      detected: hits.length > 0,
      fixed,
      hits: hits.map((i) => ({
        ruleId: i.ruleId,
        span: text.slice(i.offset, i.offset + i.length),
        replacements: i.replacements,
      })),
    };
  });

  const extra = res.issues
    .filter((i) => !spans.some((s) => overlaps(i, s)))
    .map((i) => ({
      ruleId: i.ruleId,
      span: text.slice(i.offset, i.offset + i.length),
      message: i.message,
      replacements: i.replacements,
      category: i.category,
      lang: i.lang,
    }));

  return {
    id: c.id,
    lang: c.lang,
    kind: isClean(c) ? 'clean' : c.kind,
    clean: isClean(c),
    text,
    words: countWords(text),
    errors,
    extra,
    langMisses: langMisses(c, res),
    issues: res.issues,
  };
}

const results: CaseResult[] = [];
const started = Date.now();
const whole = await checkAll();
if (withAi) {
  // La revisión a fondo, tal cual la lanza la app, y la misma fusión que hace el cliente.
  const { deepCheck } = await import('../server/deepcheck');
  const { mergeIssues } = await import('../shared/text');
  const ai: Issue[] = [];
  for await (const part of deepCheck({ text: doc, mode: 'auto' }, new AbortController().signal)) {
    ai.push(...part.issues);
    process.stdout.write(`  IA: parte ${part.done}/${part.total}\n`);
  }
  whole.issues = mergeIssues([...whole.issues, ...ai]);
}
for (const [n, c] of selected.entries()) {
  const from = starts[n]!;
  const to = from + c.text.length;
  const res: CheckResponse = {
    issues: whole.issues.filter((i) => i.offset >= from && i.offset + i.length <= to).map((i) => ({ ...i, offset: i.offset - from })),
    segments: whole.segments
      .filter((s) => s.offset < to && s.offset + s.length > from)
      .map((s) => ({ ...s, offset: Math.max(0, s.offset - from), length: Math.min(to, s.offset + s.length) - Math.max(from, s.offset) })),
  };
  const r = evaluate(c, res);
  results.push(r);
  const mark = r.clean
    ? `${r.extra.length} avisos`
    : r.errors.map((e) => (e.fixed ? 'OK' : e.detected ? 'detectado' : 'FALLA')).join(', ') +
      (r.extra.length ? ` (+${r.extra.length} extra)` : '');
  console.log(`[${n + 1}/${selected.length}] ${c.id}  ${mark}`);
}

// ───────────────────────────────── informe ─────────────────────────────────

const ok = results.filter((r) => !r.failed);
const errCases = ok.filter((r) => !r.clean);
const cleanCases = ok.filter((r) => r.clean);

interface Tally {
  cases: number;
  casesDetected: number; // algún aviso solapa con algún `bad`
  casesFixed: number; // todos los errores del caso tienen un arreglo correcto
  errors: number;
  detected: number;
  fixed: number;
  extra: number;
}
function tally(rs: CaseResult[]): Tally {
  const all = rs.flatMap((r) => r.errors);
  return {
    cases: rs.length,
    casesDetected: rs.filter((r) => r.errors.some((e) => e.detected)).length,
    casesFixed: rs.filter((r) => r.errors.every((e) => e.fixed)).length,
    errors: all.length,
    detected: all.filter((e) => e.detected).length,
    fixed: all.filter((e) => e.fixed).length,
    extra: rs.reduce((n, r) => n + r.extra.length, 0),
  };
}
function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(it);
  }
  return m;
}
function byRule(rs: CaseResult[]) {
  const rows = [...groupBy(rs.flatMap((r) => r.extra.map((x) => ({ ...x, caseId: r.id }))), (x) => x.ruleId)]
    .map(([ruleId, xs]) => ({
      ruleId,
      count: xs.length,
      examples: xs.slice(0, 3).map((x) => ({ caseId: x.caseId, span: x.span, message: x.message, replacements: x.replacements })),
    }))
    .sort((a, b) => b.count - a.count || a.ruleId.localeCompare(b.ruleId));
  return rows;
}

const summary: Record<string, unknown> = {};
const line = '─'.repeat(78);

for (const lang of ['es', 'en'] as const) {
  const rs = errCases.filter((r) => r.lang === lang);
  if (!rs.length) continue;
  const t = tally(rs);
  const kinds = [...groupBy(rs, (r) => r.kind)]
    .map(([kind, krs]) => ({ kind, ...tally(krs) }))
    .sort((a, b) => a.detected / a.errors - b.detected / b.errors || a.kind.localeCompare(b.kind));
  summary[lang] = { ...t, kinds, extraByRule: byRule(rs) };

  console.log(`\n${line}\n${lang.toUpperCase()}: ${t.cases} casos, ${t.errors} errores esperados\n${line}`);
  console.log(`Recall (casos con algún aviso sobre el error):   ${pct(t.casesDetected, t.cases)}  (${t.casesDetected}/${t.cases})`);
  console.log(`Recall con arreglo correcto (casos):             ${pct(t.casesFixed, t.cases)}  (${t.casesFixed}/${t.cases})`);
  console.log(`Recall por error:                                ${pct(t.detected, t.errors)}  (${t.detected}/${t.errors})`);
  console.log(`Recall por error con arreglo correcto:           ${pct(t.fixed, t.errors)}  (${t.fixed}/${t.errors})`);
  console.log(`Avisos extra (no solapan con ningún error):      ${t.extra}  (${(t.extra / t.cases).toFixed(2)} por caso)`);
  console.log(`\n  ${'kind'.padEnd(22)} errores  detectados  con arreglo  extra`);
  for (const k of kinds)
    console.log(
      `  ${k.kind.padEnd(22)} ${String(k.errors).padStart(5)}    ${pct(k.detected, k.errors)}      ${pct(k.fixed, k.errors)}   ${String(k.extra).padStart(4)}`,
    );

  const missed = rs.filter((r) => r.errors.some((e) => !e.fixed));
  console.log(`\n  Casos fallados (${missed.length}):`);
  for (const r of missed)
    for (const e of r.errors.filter((x) => !x.fixed)) {
      const why = e.detected
        ? `detectado sin arreglo correcto: ${e.hits.map((h) => `${h.ruleId} → [${h.replacements.join(' | ')}]`).join('; ')}`
        : 'NO detectado';
      console.log(`   - ${r.id}  «${e.bad}» → ${e.good[0]}   ${why}\n       ${r.text}`);
    }

  const extras = byRule(rs);
  console.log(`\n  Avisos extra por regla (${t.extra}):`);
  for (const x of extras) {
    const ex = x.examples[0]!;
    console.log(`   ${String(x.count).padStart(3)}  ${x.ruleId}   p. ej. ${ex.caseId} «${ex.span}» → [${ex.replacements.join(' | ')}]  ${ex.message}`);
  }
}

if (cleanCases.length) {
  const words = cleanCases.reduce((n, r) => n + r.words, 0);
  const fps = cleanCases.reduce((n, r) => n + r.extra.length, 0);
  const perLang = [...groupBy(cleanCases, (r) => r.lang)].map(([lang, rs]) => {
    const w = rs.reduce((n, r) => n + r.words, 0);
    const f = rs.reduce((n, r) => n + r.extra.length, 0);
    return { lang, texts: rs.length, words: w, falsePositives: f, per1000: +((1000 * f) / w).toFixed(1) };
  });
  const rules = byRule(cleanCases);
  summary.clean = {
    texts: cleanCases.length,
    words,
    falsePositives: fps,
    per1000: +((1000 * fps) / words).toFixed(1),
    textsWithFalsePositives: cleanCases.filter((r) => r.extra.length).length,
    perLang,
    byRule: rules,
  };

  console.log(`\n${line}\nTEXTOS LIMPIOS: ${cleanCases.length} textos, ${words} palabras\n${line}`);
  console.log(`Falsos positivos: ${fps}  (${((1000 * fps) / words).toFixed(1)} por 1000 palabras; ${cleanCases.filter((r) => r.extra.length).length}/${cleanCases.length} textos con alguno)`);
  for (const p of perLang)
    console.log(`  ${p.lang.padEnd(6)} ${p.texts} textos, ${p.words} palabras: ${p.falsePositives} FP (${p.per1000} por 1000)`);
  console.log('\n  Por regla:');
  for (const x of rules) console.log(`   ${String(x.count).padStart(3)}  ${x.ruleId}`);
  console.log('\n  Detalle:');
  for (const r of cleanCases)
    for (const x of r.extra)
      console.log(`   - ${r.id} [${x.lang}] ${x.ruleId}  «${x.span}» → [${x.replacements.join(' | ')}]  ${x.message}`);
}

const misses = ok.filter((r) => r.langMisses.length);
summary.langDetection = {
  linesWrong: misses.reduce((n, r) => n + r.langMisses.length, 0),
  cases: misses.map((r) => ({ id: r.id, misses: r.langMisses })),
};
console.log(`\n${line}\nDETECCIÓN DE IDIOMA: ${misses.length} casos con alguna línea mal etiquetada\n${line}`);
for (const r of misses)
  for (const m of r.langMisses) console.log(`   - ${r.id}  esperado ${m.expected}, detectado ${m.got}:  ${m.line}`);

const failed = results.filter((r) => r.failed);
if (failed.length) {
  console.log(`\nCasos que no se pudieron revisar (${failed.length}): ${failed.map((r) => r.id).join(', ')}`);
}

const outFile = resolve(here, 'last-run.json');
writeFileSync(
  outFile,
  JSON.stringify(
    {
      date: new Date().toISOString(),
      args: { only: only ?? null, filter: filter ?? null },
      languageTool: ltInfo,
      seconds: Math.round((Date.now() - started) / 1000),
      corpusProblems: problems,
      summary,
      failed: failed.map((r) => ({ id: r.id, error: r.failed })),
      results,
    },
    null,
    2,
  ),
);
console.log(`\nResultado completo en ${outFile} (${Math.round((Date.now() - started) / 1000)} s).`);
process.exit(0);
