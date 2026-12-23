// Las referencias y el texto: cuáles se citan de verdad, dónde está la lista final y cómo queda
// el artículo entero al exportarlo (APA tal cual, IEEE con números por orden de aparición).
import type { PaperCard, Ref } from './research';

export type CiteStyle = 'apa' | 'ieee';

export const cardRef = (c: PaperCard): Ref => ({
  id: c.id,
  label: c.label,
  reference: c.reference,
  ieee: c.ieee,
  cite: c.intext.slice(1, -1),
});

/** Suma referencias sin repetir. Si ya estaba pero se cita de otra forma (en el otro idioma), se recuerda también esa. */
export function addRefs(refs: Ref[], added: Ref[]): Ref[] {
  const out = [...refs];
  for (const a of added) {
    const i = out.findIndex((r) => r.id === a.id || r.reference === a.reference);
    if (i < 0) out.push(a);
    else if (!citesOf(out[i]!).includes(citeOf(a))) out[i] = { ...out[i]!, also: [...(out[i]!.also ?? []), citeOf(a)] };
  }
  return out;
}

/** «Chi et al., 2023». Las guardadas antes de tener `cite` lo sacan de su etiqueta. */
export const citeOf = (r: Ref) => r.cite ?? r.label.replace(/^\((.*)\)$/, '$1').replace(/([^,]) (\d{4})$/, '$1, $2');

const citesOf = (r: Ref) => [citeOf(r), ...(r.also ?? [])];

/** «Chi et al. (2023)»: la cita dentro de la frase. */
const narrative = (cite: string) => cite.replace(/^(.*), ([^,]+)$/, '$1 ($2)');

const HEADING = /^(?:#{1,6}[ \t]+)?(?:\*\*)?(Referencias|References|Bibliografía|Bibliography)(?:\*\*)?[ \t]*$/gim;

/** Dónde está la lista de referencias del texto: desde su título hasta el siguiente título o el final. */
export function refsSection(text: string): { from: number; to: number } | null {
  const last = [...text.matchAll(HEADING)].pop();
  if (!last) return null;
  const after = last.index + last[0].length;
  const next = /^#{1,6}[ \t]+\S/m.exec(text.slice(after));
  return { from: last.index, to: next ? after + next.index : text.length };
}

const without = (text: string, s: { from: number; to: number } | null) => (s ? text.slice(0, s.from) + text.slice(s.to) : text);

/** El texto sin su lista de referencias. */
export const bodyOf = (text: string) => without(text, refsSection(text));

/** Referencias que se citan en el texto, y las que se quedaron sin su cita. */
export function splitByUse(text: string, refs: Ref[]): { used: Ref[]; orphan: Ref[] } {
  const body = bodyOf(text);
  const used: Ref[] = [];
  const orphan: Ref[] = [];
  for (const r of refs) (citesOf(r).some((c) => body.includes(c) || body.includes(narrative(c))) ? used : orphan).push(r);
  return { used, orphan };
}

const byReference = (a: Ref, b: Ref) => a.reference.localeCompare(b.reference, 'es');

/**
 * Cambia las citas autor-año por números: «(Chi et al., 2023; Lee, 2024)» → «[1], [2]» y
 * «Chi et al. (2023)» → «Chi et al. [1]». Con página, «[1, p. 5]». Un paréntesis con algo que no está en la lista se
 * deja igual. Dos fuentes que se citan igual (mismo autor y año) salen las dos: el texto no dice cuál de ellas es.
 */
export function numberCitations(body: string, refs: Ref[]): { body: string; ordered: Ref[] } {
  const ordered: Ref[] = [];
  const num = (r: Ref) => `[${(ordered.includes(r) ? ordered.indexOf(r) : ordered.push(r) - 1) + 1}]`;
  const out = body.replace(/\(([^()\n]+)\)/g, (whole, inner: string, at: number) => {
    const parts = inner.split(';').map((p) => {
      const cite = p.trim().replace(/^(?:pero véase|but see|véase|see|cf\.) /, '');
      const page = /, (?:pp?|párrs?|paras?|cap|ch)\. ?.+$/.exec(cite)?.[0] ?? '';
      const found = refs.filter((r) => citesOf(r).includes(cite.slice(0, cite.length - page.length)));
      return { found, page };
    });
    if (parts.every((p) => p.found.length)) return parts.flatMap((p) => p.found.map((r) => num(r).replace(']', `${p.page}]`))).join(', ');
    const inSentence = refs.filter((r) =>
      citesOf(r).some((c) => narrative(c).endsWith(whole) && body.slice(0, at + whole.length).endsWith(narrative(c))),
    );
    return inSentence.length ? inSentence.map(num).join(', ') : whole;
  });
  // Las que se citan de una forma que no se puede numerar van al final: que ninguna falte en la lista.
  return { body: out, ordered: [...ordered, ...refs.filter((r) => !ordered.includes(r))] };
}

/** Las líneas de la lista de referencias, en su orden y con su formato. Solo lo que se cita en el texto. */
export function referenceLines(text: string, refs: Ref[], style: CiteStyle): string[] {
  const { used } = splitByUse(text, refs);
  if (style === 'apa') return [...used].sort(byReference).map((r) => r.reference);
  const { ordered } = numberCitations(bodyOf(text), used);
  return ordered.map((r, i) => `[${i + 1}] ${r.ieee ?? r.reference}`);
}

/** Una entrada sin marcas de lista, énfasis ni espacios de más, para reconocerla aunque se haya retocado el formato. */
const plain = (line: string) => line.replace(/^\s*(?:[-*+]|\d+[.)]|\\?\[\d+\\?\])\s+/, '').replace(/[*_\\]/g, '').replace(/\s+/g, ' ').trim();
const isOf = (line: string, r: Ref) => [r.reference, r.ieee].some((x) => x && plain(x) === plain(line));

/** Lo que hay en la lista del texto y no puso PERFACT: una bibliografía escrita a mano no se toca. */
function handWritten(text: string, refs: Ref[]): string[] {
  const at = refsSection(text);
  if (!at) return [];
  return text
    .slice(at.from, at.to)
    .replace(/^.*\n?/, '')
    .split(/\n\s*\n/)
    .flatMap((block) => block.split('\n').filter((l) => l.trim() && !refs.some((r) => isOf(l, r))).join('\n') || []);
}

/** Al quitar una referencia, también su línea de la lista del texto (si no, parecería escrita a mano). */
export function dropLine(text: string, r: Ref): { from: number; to: number; insert: string } | null {
  const at = refsSection(text);
  if (!at) return null;
  let from = at.from;
  for (const line of text.slice(at.from, at.to).split(/(?<=\n)/)) {
    if (isOf(line, r)) {
      let to = from + line.length;
      while (text[to] === '\n' && to < at.to) to++;
      return { from, to, insert: '' };
    }
    from += line.length;
  }
  return null;
}

/** La lista final: la de PERFACT y lo escrito a mano, en orden alfabético (en IEEE, lo de a mano va detrás). */
function listEntries(text: string, refs: Ref[], style: CiteStyle): string[] {
  const lines = referenceLines(text, refs, style);
  const own = handWritten(text, refs);
  return style === 'apa' ? [...lines, ...own].sort((a, b) => plain(a).localeCompare(plain(b), 'es')) : [...lines, ...own];
}

const heading = (lang: string) => `## ${lang === 'en' ? 'References' : 'Referencias'}`;

/** El cambio que pone la lista al día en el propio texto (o la añade al final). null si ya lo está. */
export function referencesEdit(text: string, refs: Ref[], lang: string): { from: number; to: number; insert: string } | null {
  const lines = listEntries(text, refs, 'apa');
  const at = refsSection(text);
  const block = `${heading(lang)}\n\n${lines.join('\n\n')}\n`;
  if (at) {
    const tail = at.to < text.length ? '\n' : '';
    return text.slice(at.from, at.to).trimEnd() === block.trimEnd() ? null : { ...at, insert: block + tail };
  }
  const gap = !text || text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  return { from: text.length, to: text.length, insert: gap + block };
}

/** El artículo entero en Markdown: título, texto con sus citas en el formato pedido y lista de referencias. */
export function assemble(text: string, refs: Ref[], { title, style, lang }: { title: string; style: CiteStyle; lang: string }): string {
  const lines = splitByUse(text, refs).used.length ? listEntries(text, refs, style) : [];
  const at = refsSection(text);
  let body = (lines.length ? without(text, at) : text).trim();
  if (style === 'ieee') body = numberCitations(body, splitByUse(text, refs).used).body;
  const head = title.trim() && !/^#\s/.test(body) ? `# ${title.trim()}\n\n` : '';
  // El «[1]» se escapa: suelto, Markdown lo puede leer como un enlace.
  return `${head}${body}${lines.length ? `\n\n${heading(lang)}\n\n${lines.map((l) => l.replace(/^\[(\d+)\]/, '\\[$1\\]')).join('\n\n')}` : ''}\n`;
}

/** Una cita con los espacios que le falten: separada de la palabra de antes y de la de después. */
export const spaced = (cite: string, before = '', after = '') => `${/\S/.test(before) ? ' ' : ''}${cite}${/[\p{L}\p{N}(«"]/u.test(after) ? ' ' : ''}`;
