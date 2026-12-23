// Tus textos, iguales en todos tus navegadores. El editor sigue trabajando con localStorage (va
// al instante y aguanta sin conexión) y esto lo iguala con la base de PERFACT (research/texts.py):
// baja lo que cambió en otro sitio y sube lo que cambió aquí.
//
// Nunca se pierde texto. Si uno cambió en los dos sitios a la vez, se queda el que tienes delante y
// el otro pasa a «Versiones anteriores».
import { toast } from 'sonner';
import { DOCS, docName, isBlank, newDoc, pushVersion, REMOVED, validDocs, validRefs, validVersions, type DocMeta, type Version } from './docs';
import { FLUSH, parseStored } from './lib';
import { addRefs } from './refs';
import type { Ref } from './research';

const STATE = 'perfact.sync';
const PARTS = ['text', 'sources', 'references', 'versions'] as const;
const LISTS = ['dictionary', 'dismissed', 'disabledRules'] as const;
const PULL_EVERY = 15_000;
const PUSH_EVERY = 3_000;

interface Known {
  rev: number;
  /** Huella de lo que había aquí y allí la última vez que eran iguales. */
  hash: string;
}
interface State {
  id: string;
  since: number;
  keys: Record<string, Known>;
}
interface Item {
  key: string;
  value: string | null;
  rev: number;
}

const parse = <T,>(raw: string | null, initial: T, valid?: (v: unknown) => boolean) => (parseStored(raw, initial, valid) ?? { value: initial }).value;
const docsHere = () => parse<DocMeta[]>(localStorage.getItem(DOCS), [], validDocs);

/** Huella corta de un texto (cyrb53): para saber si cambió sin guardarlo dos veces. */
export function hash(s: string | null): string {
  if (s === null) return '';
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${s.length}.${(b >>> 0).toString(36)}${(a >>> 0).toString(36)}`;
}

// ---------- lo de aquí, con las claves de allí ----------

/** `doc.<id>.<parte>` → [id, parte]; null si es una lista suelta (el diccionario…). */
function split(key: string): [string, string] | null {
  const m = /^doc\.(.+)\.(\w+)$/.exec(key);
  return m && [m[1]!, m[2]!];
}
const metaJson = (d: DocMeta) => JSON.stringify({ title: d.title, updated: d.updated, goal: d.goal });

function get(key: string): string | null {
  const doc = split(key);
  if (doc?.[1] !== 'meta') return localStorage.getItem(`perfact.${key}`);
  const d = docsHere().find((x) => x.id === doc[0]);
  return d ? metaJson(d) : null;
}

/** Escribe algo que viene de otro sitio y avisa al editor abierto igual que si lo hubiera hecho otra pestaña. */
function set(key: string, value: string | null) {
  const doc = split(key);
  let local = `perfact.${key}`;
  if (doc?.[1] === 'meta') {
    const [id] = doc;
    const meta = parse<Omit<DocMeta, 'id'> | null>(value, null);
    let docs = docsHere();
    if (!meta) docs = docs.filter((d) => d.id !== id);
    else if (docs.some((d) => d.id === id)) docs = docs.map((d) => (d.id === id ? { ...meta, id } : d));
    else docs = [{ ...meta, id }, ...docs];
    local = DOCS;
    value = JSON.stringify(docs.length ? docs : [newDoc()]);
  }
  if (value === null) localStorage.removeItem(local);
  else localStorage.setItem(local, value);
  window.dispatchEvent(new StorageEvent('storage', { key: local, newValue: value }));
}

/** Todo lo que hay aquí. Un texto nuevo y vacío no cuenta: cada navegador empieza con uno. */
function keysHere(state: State): string[] {
  const removed = removedHere();
  const docs = docsHere().filter((d) => !removed.includes(d.id) && (!isBlank(d) || state.keys[`doc.${d.id}.meta`]));
  return [...docs.flatMap((d) => [...PARTS, 'meta'].map((p) => `doc.${d.id}.${p}`)), ...LISTS].filter((k) => get(k) !== null);
}

// ---------- juntar dos cambios ----------

const byKey = <T,>(a: T[], b: T[], id: (x: T) => unknown) => [...a, ...b.filter((x) => !a.some((y) => id(y) === id(x)))];

/** Los dos lados cambiaron: qué se queda aquí (y después se sube). */
export function merge(key: string, here: string, there: string | null): { value: string; replaced?: string } {
  if (there === null) return { value: here }; // borrado allí pero cambiado aquí: vuelve
  const part = split(key)?.[1];
  if (part === 'text') {
    const [mine, other] = [parse(here, ''), parse(there, '')];
    if (!mine.trim()) return { value: there };
    return { value: here, replaced: other.trim() && other !== mine ? other : undefined };
  }
  if (part === 'meta') return { value: parse(here, { updated: 0 }).updated >= parse(there, { updated: 0 }).updated ? here : there };
  if (part === 'versions') {
    const all = byKey(parse<Version[]>(here, [], validVersions), parse<Version[]>(there, [], validVersions), (v) => `${v.at}${v.text}`);
    // De la más vieja a la más nueva, para que pushVersion aplique sus topes.
    return { value: JSON.stringify(all.sort((a, b) => a.at - b.at).reduce<Version[]>((vs, v) => pushVersion(vs, v.text, v.at, true), [])) };
  }
  if (part === 'references') return { value: JSON.stringify(addRefs(parse<Ref[]>(there, [], validRefs), parse<Ref[]>(here, [], validRefs))) };
  if (part) return { value: here };
  return { value: JSON.stringify(byKey(parse<unknown[]>(there, []), parse<unknown[]>(here, []), (x) => JSON.stringify(x))) };
}

// ---------- igualar ----------

const load = () => parse<State>(localStorage.getItem(STATE), { id: '', since: 0, keys: {} }, (v) => typeof (v as State).keys === 'object' && (v as State).keys !== null);
const save = (s: State) => localStorage.setItem(STATE, JSON.stringify(s));
const removedHere = () => parse<string[]>(localStorage.getItem(REMOVED), []);
const forgetRemoved = (id: string) => localStorage.setItem(REMOVED, JSON.stringify(removedHere().filter((x) => x !== id)));

/** Un texto borrado aquí que hay que traer de vuelta entero. */
function revive(state: State, id: string) {
  forgetRemoved(id);
  for (const p of [...PARTS, 'meta']) delete state.keys[`doc.${id}.${p}`];
  state.since = 0;
}

async function call(url: string, init?: RequestInit): Promise<Response> {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  if (r.status === 401) location.reload(); // la sesión ha caducado: al recargar sale la contraseña
  if (!r.ok && r.status !== 409) throw new Error(`Error ${r.status}`);
  return r;
}

async function pull(state: State) {
  let got = (await (await call(`/api/texts?since=${state.since}`)).json()) as { id: string; rev: number; items: Item[] };
  if (got.id !== state.id) {
    // Otra base de datos (la primera vez, o una restaurada): lo de aquí se compara entero con lo de allí.
    if (state.since) got = (await (await call('/api/texts?since=0')).json()) as typeof got;
    Object.assign(state, { id: got.id, since: 0, keys: {} });
  }
  // Desde aquí no se espera a nada: lo que se teclee no puede colarse entre mirar y escribir.
  window.dispatchEvent(new Event(FLUSH));
  const conflicts: string[] = [];
  let again = false;
  // Las versiones antes que los textos: un choque de textos añade una.
  for (const item of got.items.sort((a, b) => Number(a.key.endsWith('.text')) - Number(b.key.endsWith('.text')))) {
    const { key, value, rev } = item;
    const known = state.keys[key];
    if (known?.rev === rev) continue; // lo subí yo
    const doc = split(key);
    if (doc && value !== null && removedHere().includes(doc[0])) {
      revive(state, doc[0]); // lo borré, pero allí se siguió escribiendo
      again = true;
      continue;
    }
    const here = get(key);
    if (here !== value) {
      if (here === null || hash(here) === known?.hash) set(key, value);
      else {
        const merged = merge(key, here, value);
        if (merged.replaced !== undefined && doc) {
          const versions = parse<Version[]>(get(`doc.${doc[0]}.versions`), [], validVersions);
          set(`doc.${doc[0]}.versions`, JSON.stringify(pushVersion(versions, merged.replaced, Date.now(), true)));
          conflicts.push(doc[0]);
        }
        if (merged.value !== here) set(key, merged.value);
      }
    }
    state.keys[key] = { rev, hash: hash(value) };
  }
  state.since = again ? 0 : got.rev;
  save(state);
  if (again) await pull(state);
  for (const id of conflicts) {
    const d = docsHere().find((x) => x.id === id);
    toast.warning(`«${d ? docName(d) : 'Un texto'}» también cambió en otro sitio.`, {
      description: 'Se queda lo que tienes aquí. Lo otro está en Versiones anteriores.',
      duration: 12_000,
    });
  }
}

/** Sube lo cambiado. false si algo chocó con un cambio de otro sitio: hay que bajar antes. */
async function push(state: State): Promise<boolean> {
  let clean = true;
  const put = async (key: string, value: string | null) => {
    const r = await call('/api/texts', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, value, base: state.keys[key]?.rev ?? 0 }),
    });
    if (r.status === 409) return (clean = false);
    state.keys[key] = { rev: ((await r.json()) as { rev: number }).rev, hash: hash(value) };
    save(state);
    return true;
  };
  for (const id of removedHere()) {
    const known = [...PARTS, 'meta'].map((p) => `doc.${id}.${p}`).filter((k) => state.keys[k] && state.keys[k].hash !== '');
    let ok = true;
    for (const key of known) if (!(ok = await put(key, null))) break; // el texto va el primero
    if (ok) forgetRemoved(id);
    else revive(state, id);
  }
  // La lista de textos se guarda con retardo: sin esto, uno recién borrado seguiría en ella y volvería a subir.
  window.dispatchEvent(new Event(FLUSH));
  for (const key of keysHere(state)) {
    const value = get(key);
    if (value !== null && hash(value) !== state.keys[key]?.hash) await put(key, value);
  }
  return clean;
}

export type SyncState = 'synced' | 'offline';
let status: SyncState = 'synced';
const listeners = new Set<() => void>();
export const syncStatus = () => status;
export function onSyncStatus(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

// Sin https (o localhost) el navegador no da `locks`.
const locked = (fn: () => Promise<boolean>): Promise<boolean> => (navigator.locks ? navigator.locks.request('perfact-sync', fn) : fn());

let running: Promise<boolean> | null = null;
let lastPull = 0;

/** Iguala los textos. Devuelve si lo consiguió. Dos pestañas no lo hacen a la vez: comparten la libreta. */
export function syncNow(): Promise<boolean> {
  return (running ??= locked(async () => {
      try {
        const state = load();
        // Se apunta antes de bajar: si mientras tanto se vuelve a la pestaña (lastPull = 0), la siguiente vuelta baja otra vez.
        if (Date.now() - lastPull >= PULL_EVERY || !state.id) {
          lastPull = Date.now();
          await pull(state);
        }
        if (!(await push(state))) {
          await pull(state);
          await push(state);
        }
        return true;
      } catch {
        lastPull = 0;
        return false; // sin servidor o sin sitio: lo de aquí sigue guardado aquí y se reintenta
      }
    }).then((ok) => {
      running = null;
      const next = ok ? 'synced' : 'offline';
      if (next !== status) {
        status = next;
        for (const fn of listeners) fn();
      }
      return ok;
    }));
}

let first: Promise<unknown> | null = null;

/** Antes de abrir un texto: la primera vez baja lo de otros sitios, sin esperar más de cuatro segundos. */
export function firstSync() {
  if (!first) {
    first = Promise.race([syncNow(), new Promise((r) => setTimeout(r, 4_000))]);
    setInterval(() => {
      if (!document.hidden) void syncNow();
    }, PUSH_EVERY);
    // Al irse se sube lo último; al volver se mira enseguida si hay algo nuevo.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) window.dispatchEvent(new Event(FLUSH));
      else lastPull = 0;
      void syncNow();
    });
  }
  return first;
}

/** Quita de este navegador los textos y lo demás de PERFACT. Solo después de haberlos subido. */
export function forgetHere() {
  for (const k of Object.keys(localStorage)) if (k.startsWith('perfact.')) localStorage.removeItem(k);
}
