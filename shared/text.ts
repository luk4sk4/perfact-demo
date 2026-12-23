// Funciones puras sobre texto: detección de idioma, segmentación, desplazamiento
// de sugerencias al editar y puntuación. Se usan en el servidor y en el cliente.

import type { Category, Issue, Lang, Segment } from './types';

// Palabras muy frecuentes y exclusivas de cada idioma. Quitamos las que existen en
// los dos ("no", "a", "me", "son", "he"…) para no confundir al detector.
const EN_WORDS = new Set(
  `the and is are of to in that it you for was with on this be have not i we they she he my your his her our what would
  will can an at by from or but there their which do does did been has had were should could about please very like just
  also when where who how why if then than because some any all more most other into over after before here these those
  them us him its am get got go going know think want need make made see say said take time work good new first last
  yes thanks thank hello hi dear regards sincerely best yours`.split(/\s+/),
);
const ES_WORDS = new Set(
  `el la los las de que y en un una es por con se su para al lo como más pero sus le ya este esta sí porque muy sin sobre
  también hay yo tengo del está están ser fue han hemos qué cuando donde nos les eso esto tú mi te él ella ellos nosotros
  usted ustedes hola gracias saludos estimado estimada querido querida buenos buenas días tardes noches adiós hasta luego
  desde entre aunque mientras todo todos toda todas otro otra cada mucho mucha muchos muchas poco tan así aquí ahí allí
  ahora hoy ayer mañana siempre nunca quiero puedo vamos voy tiene tienen hacer hace hecho estoy estamos soy somos eres
  resumen equipo`.split(/\s+/),
);

/** Detecta si un texto está en inglés o en español. null si no hay pistas. */
export function detectLang(text: string): Lang | null {
  let en = 0;
  let es = 0;
  for (const raw of text.toLowerCase().match(/[\p{L}'’]+/gu) ?? []) {
    if (EN_WORDS.has(raw)) en += 2;
    else if (ES_WORDS.has(raw)) es += 2;
    // Pistas de forma, más débiles que una palabra conocida.
    else if (/(?:n['’]t|['’](?:s|re|ve|ll|d|m))$/.test(raw) || /(?:ing|tion|ght|ly|ould|ness|ship)$/.test(raw) || /^(?:th|wh|sh)/.test(raw) || (raw.length > 3 && /[kw]/.test(raw))) en++;
    else if (/(?:ción|sión|mente|dad|ando|iendo|ar|er|ir|os|as|ía|aba|ado|ido)$/.test(raw) || /ll|rr|qu/.test(raw)) es++;
  }
  // Letras y signos propios del español.
  es += 2 * Math.min(4, (text.match(/[ñáéíóúü¿¡]/gi) ?? []).length);
  // Sin ninguna palabra conocida, una sola pista de forma no basta («Daniel Harris»).
  if (en === es || Math.abs(en - es) < 2) return null;
  return en > es ? 'en' : 'es';
}

export interface Para {
  offset: number;
  text: string;
  lang: Lang;
}

/**
 * Parte el texto en párrafos (líneas) y detecta el idioma de cada uno, para que un
 * documento mezclado se revise con el diccionario correcto en cada parte. El párrafo
 * es también la unidad de la caché: al editar uno, solo ese se vuelve a revisar.
 * Una línea más larga que `maxChars` se parte por finales de frase.
 */
export function splitParagraphs(text: string, forced: Lang | null, maxChars = 4000): Para[] {
  const paras: { offset: number; text: string; lang: Lang | null }[] = [];
  let pos = 0;
  for (const line of text.split('\n')) {
    if (line.trim()) {
      for (const piece of splitLong(line, maxChars))
        paras.push({ offset: pos + piece.offset, text: piece.text, lang: forced ?? detectLang(piece.text) });
    }
    pos += line.length + 1;
  }
  if (paras.length === 0) return [];

  // Los párrafos sin pistas (muy cortos) heredan el idioma del vecino; si nadie
  // tiene pistas, se usa el idioma más frecuente del documento o el español.
  // Un título o un saludo («## Instalación», «Hola:») va con lo que viene después.
  const whole = forced ?? detectLang(text) ?? 'es';
  const leadIn = (t: string) => /^\s*#/.test(t) || /[:,]\s*$/.test(t) || t.trim().length < 20;
  const known = paras.map((p) => p.lang);
  for (let i = 0; i < paras.length; i++) {
    if (known[i]) continue;
    let prev: Lang | null = null;
    for (let j = i - 1; j >= 0 && !prev; j--) prev = known[j] ?? null;
    let next: Lang | null = null;
    for (let j = i + 1; j < paras.length && !next; j++) next = known[j] ?? null;
    paras[i]!.lang = (leadIn(paras[i]!.text) ? (next ?? prev) : (prev ?? next)) ?? whole;
  }
  return paras as Para[];
}

function splitLong(line: string, maxChars: number): { offset: number; text: string }[] {
  if (line.length <= maxChars) return [{ offset: 0, text: line }];
  const out: { offset: number; text: string }[] = [];
  let start = 0;
  while (line.length - start > maxChars) {
    const window = line.slice(start, start + maxChars);
    // Último final de frase de la ventana; si no hay, último espacio; si no, corte duro.
    let cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! ')) + 1;
    if (cut < maxChars / 2) cut = window.lastIndexOf(' ');
    if (cut < maxChars / 2) cut = maxChars;
    out.push({ offset: start, text: line.slice(start, start + cut) });
    start += cut;
  }
  if (line.slice(start).trim()) out.push({ offset: start, text: line.slice(start) });
  return out;
}

/** Tramos consecutivos del mismo idioma (para el reparto EN/ES del pie). */
export function parasToSegments(paras: Para[]): Segment[] {
  const out: Segment[] = [];
  for (const p of paras) {
    const cur = out[out.length - 1];
    if (cur && cur.lang === p.lang) cur.length = p.offset + p.text.length - cur.offset;
    else out.push({ offset: p.offset, length: p.text.length, lang: p.lang });
  }
  return out;
}

/**
 * Agrupa elementos consecutivos en lotes de como mucho `maxChars` caracteres (cada
 * elemento cuenta su texto más un separador). Un elemento mayor que el límite va solo.
 */
export function batchBySize<T extends { text: string }>(items: T[], maxChars: number): T[][] {
  const out: T[][] = [];
  let size = 0;
  for (const it of items) {
    const cur = out[out.length - 1];
    if (cur && size + it.text.length + 2 <= maxChars) {
      cur.push(it);
      size += it.text.length + 2;
    } else {
      out.push([it]);
      size = it.text.length;
    }
  }
  return out;
}

const CATEGORY_RANK: Record<Category, number> = { correctness: 0, clarity: 1, engagement: 2, delivery: 3 };

/**
 * Ordena por posición y resuelve solapes: dos subrayados sobre las mismas letras solo
 * confunden. Gana el error de corrección; a igualdad, las reglas frente a la IA y
 * después el tramo más corto (más preciso).
 */
export function mergeIssues(issues: Issue[]): Issue[] {
  const rank = (i: Issue) => CATEGORY_RANK[i.category] * 2 + (i.source === 'ai' ? 1 : 0);
  const sorted = [...issues].sort((x, y) => x.offset - y.offset || x.length - y.length);
  const out: Issue[] = [];
  for (const it of sorted) {
    const last = out[out.length - 1];
    if (!last || it.offset >= last.offset + last.length) out.push(it);
    else if (rank(it) < rank(last) || (rank(it) === rank(last) && it.length < last.length)) out[out.length - 1] = it;
  }
  return out;
}

/**
 * Reduce una corrección «cita → arreglo» a la parte que de verdad cambia, por palabras
 * enteras: de («that everybody read it», «that everybody reads it») sale «read» → «reads».
 * Si el arreglo solo añade o solo quita, se conserva una palabra vecina para que haya
 * algo que subrayar y que sustituir.
 */
export function narrowEdit(quote: string, fix: string): { start: number; end: number; value: string } {
  const a = quote.match(/\s+|[^\s]+/g) ?? [];
  const b = fix.match(/\s+|[^\s]+/g) ?? [];
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const isSpace = (t: string | undefined) => t !== undefined && /^\s/.test(t);
  // Que el tramo no empiece ni acabe en espacio, y que no quede vacío en ningún lado.
  const empty = () => p >= a.length - s || p >= b.length - s;
  while (p > 0 && (isSpace(a[p]) || isSpace(b[p]) || empty())) p--;
  while (s > 0 && (isSpace(a[a.length - 1 - s]) || isSpace(b[b.length - 1 - s]) || empty())) s--;
  const len = (t: string[]) => t.reduce((n, x) => n + x.length, 0);
  return {
    start: len(a.slice(0, p)),
    end: quote.length - len(a.slice(a.length - s)),
    value: b.slice(p, b.length - s).join(''),
  };
}

/** Aplica varias sustituciones a la vez (de la última a la primera para no romper offsets). */
export function applyReplacements(
  text: string,
  edits: { offset: number; length: number; value: string }[],
): string {
  const sorted = [...edits].sort((a, b) => b.offset - a.offset);
  let out = text;
  let floor = Infinity;
  for (const e of sorted) {
    if (e.offset + e.length > floor) continue; // se solapa con una ya aplicada
    out = out.slice(0, e.offset) + e.value + out.slice(e.offset + e.length);
    floor = e.offset;
  }
  return out;
}

export function countWords(text: string): number {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
}

const WEIGHT: Record<Category, number> = {
  correctness: 3,
  clarity: 1,
  engagement: 1,
  delivery: 1,
};

/**
 * Nota de 0 a 100 según los fallos por cada 100 palabras; un error de corrección pesa
 * como tres de estilo. Sin fallos = 100; un error en 100 palabras ≈ 90; ocho, menos de 50.
 * Los textos muy cortos se miden como si tuvieran 30 palabras para no hundirlos por un fallo.
 */
export function scoreText(words: number, issues: Pick<Issue, 'category'>[]): number {
  if (words === 0) return 100;
  const weighted = issues.reduce((sum, i) => sum + WEIGHT[i.category], 0);
  const per100 = (weighted / Math.max(words, 30)) * 100;
  return Math.round(100 * Math.exp(-per100 / 30));
}

/**
 * Nombre de archivo para descargar el texto: las primeras palabras de la primera línea con
 * contenido (sin marcas de markdown), sin tildes ni signos, o `perfact-AAAA-MM-DD` si no hay.
 */
export function fileNameFor(text: string, ext: string, today = new Date()): string {
  const first = text.split('\n').find((l) => l.trim()) ?? '';
  const slug = first
    .replace(/^\s*(?:#{1,6}|[-*+>]|\d+[.)])\s+/, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 6)
    .join('-')
    .slice(0, 50)
    .replace(/-+$/, '');
  return `${slug || `perfact-${today.toISOString().slice(0, 10)}`}.${ext}`;
}

/** La frase que contiene el tramo [from, to): desde el final de la anterior hasta su punto (o el salto de línea). */
export function sentenceAround(text: string, from: number, to: number): { from: number; to: number } {
  let start = from;
  while (start > 0 && !/[.!?…\n]/.test(text[start - 1]!)) start--;
  while (start < from && /\s/.test(text[start]!)) start++;
  let end = to;
  while (end < text.length && !/[.!?…\n]/.test(text[end]!)) end++;
  while (end < text.length && /[.!?…"»”)]/.test(text[end]!)) end++;
  return { from: start, to: end };
}
