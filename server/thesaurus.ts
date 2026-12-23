// Sinónimos sin conexión con los tesauros de LibreOffice (formato MyThes), como hace
// LanguageTool en su panel «Paraphrase». Se descargan con `npm run thesaurus`.
//
// Formato: primera línea la codificación; luego cada entrada es «palabra|n» seguida de n
// líneas «(categoría)|sinónimo|sinónimo…». Se indexa la posición de cada entrada y solo
// se trocea la que se pide: el de inglés tiene 145 000 entradas.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Lang, SynonymGroup, SynonymsResponse } from '../shared/types';

// THESAURUS_DIR solo para los tests (un tesauro de juguete).
const DIR = process.env.THESAURUS_DIR ?? resolve(import.meta.dirname, '..', '.thesaurus');

interface Thesaurus {
  text: string;
  index: Map<string, number>;
}

const loaded = new Map<Lang, Thesaurus | null>();

function load(lang: Lang): Thesaurus | null {
  if (loaded.has(lang)) return loaded.get(lang)!;
  const file = join(DIR, `${lang}.dat`);
  let th: Thesaurus | null = null;
  if (existsSync(file)) {
    const buf = readFileSync(file);
    const nl = buf.indexOf(10);
    const enc = buf.subarray(0, nl).toString('latin1').trim().toUpperCase();
    const text = new TextDecoder(/8859-?1|LATIN/.test(enc) ? 'latin1' : 'utf-8').decode(buf.subarray(nl + 1));
    const index = new Map<string, number>();
    // Cada entrada empieza en una línea «palabra|n» que no empieza por «(» ni por «-».
    const re = /^([^(\-\n|][^|\n]*)\|\d+$/gm;
    for (let m; (m = re.exec(text)); ) {
      const key = m[1]!.toLowerCase();
      if (!index.has(key)) index.set(key, m.index);
    }
    th = { text, index };
  }
  loaded.set(lang, th);
  return th;
}

export const thesaurusAvailable = (lang: Lang) => load(lang) !== null;

const POS: Record<string, string> = { noun: 'sustantivo', verb: 'verbo', adj: 'adjetivo', adv: 'adverbio' };

function entry(th: Thesaurus, key: string): SynonymGroup[] | null {
  const at = th.index.get(key);
  if (at === undefined) return null;
  const lines = th.text.slice(at, th.text.indexOf('\n', at) + 1 + 20000).split('\n');
  const count = Number(lines[0]!.split('|')[1]);
  const groups: SynonymGroup[] = [];
  for (const line of lines.slice(1, 1 + count)) {
    const [head, ...rest] = line.split('|');
    const pos = /^\((\w+)/.exec(head ?? '')?.[1];
    // En el de WordNet, «(generic term)» es un hiperónimo y «(antonym)» lo contrario: no son sinónimos.
    const words = rest.map((w) => w.trim()).filter((w) => w && !/\((?:generic|antonym|related|similar)/.test(w));
    if (words.length) groups.push({ ...(pos && POS[pos] ? { pos: POS[pos] } : {}), words });
  }
  return groups;
}

interface Form {
  key: string;
  /** Vuelve a poner en los sinónimos la forma de la palabra original (plural, femenino). */
  inflect: (w: string) => string | null;
}

/** La palabra tal cual y, si no está, su forma de diccionario probable. */
function forms(word: string, lang: Lang): Form[] {
  const w = word.toLowerCase();
  const out: Form[] = [{ key: w, inflect: (s) => s }];
  const one = (s: string) => !s.includes(' ');
  if (lang === 'es') {
    // «papelón» → «papelones», «nariz» → «narices»: al añadir «-es» se pierde la tilde aguda en -n/-s.
    const UNACCENT: Record<string, string> = { á: 'a', é: 'e', í: 'i', ó: 'o', ú: 'u' };
    const plural = (s: string) =>
      one(s)
        ? /[aeiouáéó]$/.test(s)
          ? `${s}s`
          : `${s.replace(/z$/, 'c').replace(/([áéíóú])([ns])$/, (_, v: string, c: string) => UNACCENT[v]! + c)}es`
        : null;
    const fem = (s: string) => (one(s) ? (/o$/.test(s) ? s.replace(/o$/, 'a') : /[eln]$|ista$/.test(s) ? s : null) : null);
    if (/as$/.test(w)) out.push({ key: w.replace(/as$/, 'o'), inflect: (s) => { const f = fem(s); return f && plural(f); } });
    if (/a$/.test(w)) out.push({ key: w.replace(/a$/, 'o'), inflect: fem });
    if (/ces$/.test(w)) out.push({ key: w.replace(/ces$/, 'z'), inflect: plural });
    if (/es$/.test(w)) out.push({ key: w.slice(0, -2), inflect: plural });
    if (/s$/.test(w)) out.push({ key: w.slice(0, -1), inflect: plural });
  } else {
    const plural = (s: string) => (one(s) ? (/(s|sh|ch|x|z)$/.test(s) ? `${s}es` : /[^aeiou]y$/.test(s) ? s.replace(/y$/, 'ies') : `${s}s`) : null);
    if (/ies$/.test(w)) out.push({ key: w.replace(/ies$/, 'y'), inflect: plural });
    if (/es$/.test(w)) out.push({ key: w.slice(0, -2), inflect: plural });
    if (/s$/.test(w)) out.push({ key: w.slice(0, -1), inflect: plural });
  }
  return out;
}

const likeCase = (original: string, w: string) =>
  /^\p{Lu}/u.test(original) ? w.charAt(0).toUpperCase() + w.slice(1) : w;

/** Sinónimos de una palabra, agrupados por sentido, con la forma (plural, femenino, mayúscula) de la original. */
export function synonyms(word: string, lang: Lang, maxGroups = 6): SynonymsResponse {
  const th = load(lang);
  const empty: SynonymsResponse = { word, lang, groups: [], available: th !== null };
  if (!th || !/^[\p{L}][\p{L}'’ -]*$/u.test(word.trim())) return empty;
  for (const f of forms(word.trim(), lang)) {
    const groups = entry(th, f.key);
    if (!groups) continue;
    const seen = new Set([word.toLowerCase(), f.key]);
    const out: SynonymGroup[] = [];
    for (const g of groups) {
      const words: string[] = [];
      for (const s of g.words) {
        const inflected = f.inflect(s);
        if (!inflected || seen.has(inflected.toLowerCase())) continue;
        seen.add(inflected.toLowerCase());
        words.push(likeCase(word, inflected));
      }
      if (!words.length) continue;
      // WordNet da un sentido por línea con una o dos palabras: se juntan los de la misma categoría.
      const last = out[out.length - 1];
      if (g.pos && last?.pos === g.pos && last.words.length < 8) last.words.push(...words);
      else if (out.length < maxGroups) out.push({ ...g, words });
    }
    if (out.length) return { word, lang, lemma: f.key, groups: out, available: true };
  }
  return empty;
}

/** Los primeros sinónimos sueltos (para proponerlos en un aviso de repetición). */
export function topSynonyms(word: string, lang: Lang, n = 4): string[] {
  return synonyms(word, lang).groups.flatMap((g) => g.words).slice(0, n);
}
