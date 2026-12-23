import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  Category,
  CheckResponse,
  DeepCheckEvent,
  EnVariant,
  Health,
  Issue,
  LangMode,
  Segment,
  Tone,
} from '../../../shared/types';

export const CATEGORIES: { id: Category; label: string; hint: string }[] = [
  { id: 'correctness', label: 'Corrección', hint: 'Ortografía, gramática y puntuación' },
  { id: 'clarity', label: 'Claridad', hint: 'Frases más directas y fáciles de leer' },
  { id: 'engagement', label: 'Estilo', hint: 'Repeticiones y variedad' },
  { id: 'delivery', label: 'Tono', hint: 'Registro y tipografía' },
];
export const categoryLabel = (c: Category) => CATEGORIES.find((x) => x.id === c)!.label;

export const TONES: { id: Exclude<Tone, 'custom'>; label: string; hint: string }[] = [
  { id: 'improve', label: 'Corregir', hint: 'Solo los errores' },
  { id: 'fluent', label: 'Más natural', hint: 'Como un nativo' },
  { id: 'clearer', label: 'Más claro', hint: 'Frases sencillas' },
  { id: 'shorter', label: 'Más corto', hint: 'Menos palabras' },
  { id: 'formal', label: 'Formal', hint: 'Registro profesional' },
  { id: 'friendly', label: 'Cercano', hint: 'Cálido y conversacional' },
  { id: 'translate', label: 'Traducir', hint: 'Inglés ⇄ español' },
];

/** useState que se guarda en localStorage (con un pequeño retardo, y al salir de la página). */
export type SaveState = 'saved' | 'pending' | 'failed';

/** Lo guardado, solo si tiene la forma de `initial` (lista, texto, número…) y pasa `valid`; si no, null. */
export function parseStored<T>(raw: string | null, initial: T, valid?: (v: unknown) => boolean): { value: T } | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as T;
    const same = initial === null || (v !== null && typeof v === typeof initial && Array.isArray(v) === Array.isArray(initial));
    return same && (valid?.(v) ?? true) ? { value: v } : null;
  } catch {
    return null;
  }
}

interface PersistentOptions<T> {
  /** Comprueba lo leído: algo roto en el navegador no puede dejar la página sin abrir. */
  valid?: (v: unknown) => boolean;
  /** Otra pestaña ha guardado un valor nuevo (ya está puesto en el estado). */
  onRemote?: (value: T) => void;
  /** No cabe: hace sitio y devuelve true para volver a intentarlo. */
  onFull?: () => boolean;
}

/** Quien va a comparar lo guardado con lo de otro sitio (sync.ts) pide antes que se guarde lo que esté a medias. */
export const FLUSH = 'perfact:flush';

// Lo que el navegador no dejó guardar, para no perderlo al cambiar de texto o de vista (al cerrar la pestaña sí se pierde).
const unsaved = new Map<string, unknown>();

export function usePersistent<T>(key: string, initial: T, { valid, onRemote, onFull }: PersistentOptions<T> = {}) {
  const [value, setValue] = useState<T>(() => unsaved.has(key) ? (unsaved.get(key) as T) : (parseStored(localStorage.getItem(key), initial, valid) ?? { value: initial }).value);
  // El último valor que llegó a localStorage (o el leído al abrir): si no es el actual, hay
  // cambios sin guardar. `failed` si el navegador no deja guardar (lleno o bloqueado).
  const [stored, setStored] = useState<{ value: T; failed: boolean }>(() => ({ value, failed: unsaved.has(key) }));
  const latest = useRef(value);
  latest.current = value;
  const onDisk = useRef<T | undefined>(unsaved.has(key) ? undefined : value);
  const live = useRef({ initial, valid, onRemote, onFull });
  live.current = { initial, valid, onRemote, onFull };

  const save = useCallback(() => {
    const current = latest.current;
    if (Object.is(onDisk.current, current)) return;
    for (;;) {
      try {
        localStorage.setItem(key, JSON.stringify(current));
        onDisk.current = current;
        unsaved.delete(key);
        setStored({ value: current, failed: false });
        return;
      } catch {
        if (live.current.onFull?.()) continue;
        // Almacenamiento lleno o bloqueado: el texto sigue en pantalla, solo no se guarda.
        unsaved.set(key, current);
        setStored({ value: current, failed: true });
        return;
      }
    }
  }, [key]);
  useEffect(() => {
    const t = setTimeout(save, 400);
    return () => clearTimeout(t);
  }, [save, value]);
  useEffect(() => {
    // Con el texto abierto en dos pestañas, lo que se guarda en una aparece en la otra: si no,
    // la que se quedó atrás pisaría lo nuevo al escribir en ella.
    const onStorage = (e: StorageEvent) => {
      if (e.key !== key || !Object.is(onDisk.current, latest.current)) return;
      const next = parseStored(e.newValue, live.current.initial, live.current.valid);
      if (!next) return;
      onDisk.current = latest.current = next.value;
      setValue(next.value);
      setStored({ value: next.value, failed: false });
      live.current.onRemote?.(next.value);
    };
    window.addEventListener('storage', onStorage);
    // Si se cierra la pestaña o se cambia de vista antes de que venza el retardo, se guarda igualmente.
    window.addEventListener('pagehide', save);
    window.addEventListener(FLUSH, save);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pagehide', save);
      window.removeEventListener(FLUSH, save);
      save();
    };
  }, [key, save]);
  const saveState: SaveState = stored.failed ? 'failed' : Object.is(stored.value, value) ? 'saved' : 'pending';
  return [value, setValue, saveState] as const;
}

export function useHealth() {
  const [health, setHealth] = useState<Health | null>(null);
  useEffect(() => {
    fetch('/api/health')
      .then((r) => (r.ok ? (r.json() as Promise<Health>) : null))
      .then(setHealth)
      .catch(() => {});
  }, []);
  return health;
}

const NO_SERVER = 'PERFACT no responde. Comprueba que sigue abierto y vuelve a intentarlo.';

export type CheckStatus = 'idle' | 'pending' | 'checking' | 'done' | 'error';

interface CheckOptions {
  mode: LangMode;
  enVariant: EnVariant;
  picky: boolean;
}

/**
 * Revisa el texto poco después de la última pulsación. Si el texto cambia mientras la
 * petición está en vuelo, se cancela: nunca se pintan sugerencias de un texto viejo.
 * Si el servidor avisa de que la revisión va por partes (cuota de la API pública) o de
 * que hay que esperar, vuelve a pedir solo cuando toca, sin intervención del usuario.
 */
export function useCheck(text: string, { mode, enVariant, picky }: CheckOptions) {
  const [issues, setIssues] = useState<Issue[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [status, setStatus] = useState<CheckStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ checked: number; total: number } | null>(null);
  const [retry, setRetry] = useState(0);
  const latest = useRef(text);
  latest.current = text;

  useEffect(() => {
    if (!text.trim()) {
      setIssues([]);
      setSegments([]);
      setStatus('idle');
      setError(null);
      setProgress(null);
      return;
    }
    setStatus('pending');
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;

    const run = async () => {
      setStatus('checking');
      try {
        const res = await fetch('/api/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, mode, enVariant, picky }),
          signal: ac.signal,
        });
        const data = (await res.json().catch(() => ({}))) as Partial<CheckResponse> & { error?: string; retryAfterMs?: number };
        if (latest.current !== text) return;
        if (res.status === 429 && attempts++ < 6) {
          // Sin cuota: se conserva lo que hubiera y se reintenta solo.
          setProgress(null);
          setError(data.error ?? null);
          timer = setTimeout(run, data.retryAfterMs ?? 20_000);
          return;
        }
        if (!res.ok) throw new Error(data.error ?? `El servidor respondió ${res.status}`);
        setIssues(data.issues ?? []);
        setSegments(data.segments ?? []);
        setError(null);
        if (data.incomplete && attempts++ < 60) {
          setProgress({ checked: data.incomplete.checked, total: data.incomplete.total });
          timer = setTimeout(run, data.incomplete.retryAfterMs);
          return;
        }
        setProgress(null);
        setStatus('done');
      } catch (e) {
        if (ac.signal.aborted) return;
        setStatus('error');
        setProgress(null);
        setError(e instanceof TypeError ? NO_SERVER : (e as Error).message);
      }
    };
    // Los textos largos esperan un poco más: cada revisión mueve más datos.
    timer = setTimeout(run, text.length > 30_000 ? 900 : 500);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [text, mode, enVariant, picky, retry]);

  return { issues, setIssues, segments, status, error, progress, retry: useCallback(() => setRetry((n) => n + 1), []) };
}

/** Lee una respuesta NDJSON (una línea JSON por evento) y llama a `onEvent` con cada una. */
export async function readNdjson<E>(res: Response, onEvent: (e: E) => void) {
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line) onEvent(JSON.parse(line) as E);
    }
  }
}

export const describeError = (e: unknown) => (e instanceof TypeError ? NO_SERVER : (e as Error).message);

export type DeepState =
  | { phase: 'idle' }
  | { phase: 'running'; done: number; total: number }
  | { phase: 'done'; found: number }
  | { phase: 'error'; msg: string };

/** Revisión a fondo con IA: va añadiendo sugerencias según Claude termina cada trozo. */
export function useDeepCheck(onIssues: (issues: Issue[]) => void) {
  const [state, setState] = useState<DeepState>({ phase: 'idle' });
  const abortRef = useRef<AbortController | null>(null);
  const cb = useRef(onIssues);
  cb.current = onIssues;

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setState((s) => (s.phase === 'running' ? { phase: 'idle' } : s));
  }, []);

  const start = useCallback(async (text: string, offset: number, mode: LangMode) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setState({ phase: 'running', done: 0, total: 0 });
    let found = 0;
    try {
      const res = await fetch('/api/deep-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, offset, mode }),
        signal: ac.signal,
      });
      await readNdjson<DeepCheckEvent>(res, (ev) => {
        if (ev.t === 'error') throw new Error(ev.msg);
        if (ev.t === 'issues') {
          found += ev.issues.length;
          cb.current(ev.issues);
          setState({ phase: 'running', done: ev.done, total: ev.total });
        }
      });
      if (!ac.signal.aborted) setState({ phase: 'done', found });
    } catch (e) {
      if (!ac.signal.aborted) setState({ phase: 'error', msg: describeError(e) });
    }
  }, []);

  useEffect(() => () => abortRef.current?.abort(), []);
  return { state, start, stop, reset: useCallback(() => setState({ phase: 'idle' }), []) };
}

/** true si la pantalla es estrecha (el panel pasa a ser una hoja inferior). */
export function useIsMobile() {
  const query = '(max-width: 1023px)';
  const [mobile, setMobile] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMobile(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return mobile;
}

/** Descarga `text` como archivo sin pasar por el servidor (el texto no sale del navegador). */
export const downloadText = (name: string, text: string, type: string) =>
  downloadBlob(name, new Blob([text], { type: `${type};charset=utf-8` }));

export function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
