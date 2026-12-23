// Los textos del usuario, en este navegador (sync.ts los iguala con la base): una lista con lo básico de cada uno y, aparte, sus piezas
// (texto, fuentes, referencias, versiones), para que guardar una letra no reescriba todo lo demás.
import { fileNameFor } from '../../../shared/text';
import { parseStored } from './lib';
import type { Ref } from './research';
import { addRefs, refsSection } from './refs';

export interface DocMeta {
  id: string;
  title: string;
  updated: number;
  /** Meta de palabras. */
  goal?: number;
}
export interface Version {
  at: number;
  text: string;
}

export const DOCS = 'perfact.docs';
export const CURRENT = 'perfact.current';
/** Textos borrados aquí que la base aún no sabe que lo están. */
export const REMOVED = 'perfact.removed';
const PARTS = ['text', 'sources', 'references', 'versions', 'pending'] as const;
export const docKey = (id: string, part: (typeof PARTS)[number]) => `perfact.doc.${id}.${part}`;

export const validDocs = (v: unknown) =>
  Array.isArray(v) && v.length > 0 && v.every((d) => typeof d?.id === 'string' && typeof d.title === 'string' && typeof d.updated === 'number');
export const validRefs = (v: unknown) => Array.isArray(v) && v.every((r) => typeof r?.reference === 'string' && typeof r.label === 'string');
export const validVersions = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x?.at === 'number' && typeof x.text === 'string');

const read = <T,>(key: string, initial: T, valid?: (v: unknown) => boolean) =>
  (parseStored(localStorage.getItem(key), initial, valid) ?? { value: initial }).value;
const write = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));

export const newDoc = (title = ''): DocMeta => ({ id: crypto.randomUUID().slice(0, 8), title, updated: Date.now() });

/** La lista de textos y el abierto. La primera vez, lo que hubiera del editor de un solo texto pasa a ser el primero. */
export function loadDocs(): { docs: DocMeta[]; current: string } {
  let docs = read<DocMeta[]>(DOCS, [], validDocs);
  // Una lista rota o incompleta no puede esconder un texto: los que falten en ella vuelven.
  for (const k of Object.keys(localStorage)) {
    const id = /^perfact\.doc\.(.+)\.text$/.exec(k)?.[1];
    if (id && !docs.some((d) => d.id === id) && read(k, '').trim()) docs = [...docs, { id, title: '', updated: Date.now() }];
  }
  if (!docs.length) {
    docs = [newDoc()];
    for (const [old, part] of [['perfact.text', 'text'], ['perfact.sources', 'sources'], ['perfact.references', 'references']] as const) {
      const raw = localStorage.getItem(old);
      if (raw !== null) localStorage.setItem(docKey(docs[0]!.id, part), raw);
      localStorage.removeItem(old);
    }
  }
  write(DOCS, docs);
  const wanted = read(CURRENT, '');
  return { docs, current: docs.some((d) => d.id === wanted) ? wanted : [...docs].sort((a, b) => b.updated - a.updated)[0]!.id };
}

export const isBlank = (d: DocMeta) => !d.title.trim() && !read(docKey(d.id, 'text'), '').trim();

export function removeDoc(id: string) {
  write(REMOVED, [...read<string[]>(REMOVED, []), id]);
  for (const part of PARTS) localStorage.removeItem(docKey(id, part));
}

/** Cómo se llama un texto en la lista: su título o, sin él, sus primeras palabras. */
export function docName(d: DocMeta, text = read(docKey(d.id, 'text'), '')) {
  if (d.title.trim()) return d.title.trim();
  const first = text.split('\n').find((l) => l.trim())?.replace(/^\s*(?:#{1,6}|[-*+>]|\d+[.)])\s+/, '').trim() ?? '';
  return first ? (first.length > 48 ? `${first.slice(0, 48).trimEnd()}…` : first) : 'Texto sin título';
}
export const fileFor = (d: DocMeta, text: string, ext: string) => fileNameFor(d.title.trim() || text, ext);

const EVERY = 10 * 60_000;
const MAX_VERSIONS = 30;
const MAX_CHARS = 600_000; // de todas las versiones de un texto: el navegador da unos 5 millones para todo

/** Añade una versión si el texto cambió y (salvo `force`) la última tiene más de diez minutos. */
export function pushVersion(versions: Version[], text: string, now: number, force = false): Version[] {
  const last = versions[0];
  if (!text.trim() || last?.text === text || (!force && last && now - last.at < EVERY)) return versions;
  const out = [{ at: now, text }, ...versions].slice(0, MAX_VERSIONS);
  let chars = 0;
  return out.filter((v, i) => (chars += v.text.length) <= MAX_CHARS || i === 0);
}

/** El navegador se ha quedado sin sitio: se van las versiones más viejas del texto que más guarda. false si no queda ninguna. */
export function freeSpace(): boolean {
  const all = Object.keys(localStorage).filter((k) => /^perfact\.doc\..+\.versions$/.test(k));
  const biggest = all.sort((a, b) => localStorage.getItem(b)!.length - localStorage.getItem(a)!.length)[0];
  const versions = biggest ? read<Version[]>(biggest, [], validVersions) : [];
  if (!versions.length) return false;
  localStorage.removeItem(biggest!);
  try {
    if (versions.length > 1) write(biggest!, versions.slice(0, Math.floor(versions.length / 2)));
  } catch {
    // Ni así caben: el texto va antes que sus versiones.
  }
  return true;
}

/** Lleva algo (una respuesta, una cita) al final del texto abierto, desde otra vista. Devuelve cómo se llama. */
export function appendToCurrent(paragraph: string, refs: Ref[]): string {
  const { docs, current } = loadDocs();
  const doc = docs.find((d) => d.id === current)!;
  const text = read(docKey(current, 'text'), '');
  // Si el texto ya acaba en su lista de referencias, delante de ella: lo de detrás se tomaría por parte de la lista.
  const at = refsSection(text)?.from ?? text.length;
  const before = text.slice(0, at).trimEnd();
  write(docKey(current, 'text'), `${before}${before ? '\n\n' : ''}${paragraph}\n${at < text.length ? `\n${text.slice(at)}` : ''}`);
  write(docKey(current, 'references'), addRefs(read<Ref[]>(docKey(current, 'references'), [], validRefs), refs));
  return docName(doc, text);
}
