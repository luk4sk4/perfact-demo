import { diffWordsWithSpace } from 'diff';
import { useEffect, useRef, useState } from 'react';
import { countWords } from '../../../shared/text';
import type { RewriteEvent, Tone } from '../../../shared/types';
import { describeError, readNdjson, TONES } from './lib';

export interface Target {
  from: number;
  to: number;
  original: string;
  before: string;
  after: string;
}

export interface RewriteCommand {
  /** 'versions': tres versiones a la vez (como el «Paraphrase» de LanguageTool). */
  tone: Tone | 'versions';
  /** Cambia en cada orden, aunque el tono sea el mismo. */
  nonce: number;
}

interface Props {
  /** La selección actual del editor (o todo el texto si no hay selección). */
  getTarget: () => Target;
  selectionWords: number;
  totalChars: number;
  available: boolean | null;
  unavailableReason?: string;
  /** Orden llegada desde fuera (la barra flotante de la selección). */
  command: RewriteCommand | null;
  onReplace: (target: Target, value: string) => boolean;
  onCopied: () => void;
}

const MAX_CHARS = 20_000;

/** Las tres versiones que se piden a la vez, como Standard / Simple / Formal en LanguageTool. */
const VERSIONS: { tone: Tone; label: string }[] = [
  { tone: 'fluent', label: 'Estándar' },
  { tone: 'clearer', label: 'Sencilla' },
  { tone: 'formal', label: 'Formal' },
];

interface Version {
  tone: Tone;
  label: string;
  output: string;
  state: 'streaming' | 'done' | 'error';
  error?: string;
}

/** Pide una reescritura y va entregando el texto según llega. Devuelve el resultado limpio. */
async function requestRewrite(
  tgt: Target,
  tone: Tone,
  opts: { instruction?: string; avoid?: string[]; signal: AbortSignal },
  onText: (text: string) => void,
): Promise<string> {
  const res = await fetch('/api/rewrite', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: tgt.original.trim(),
      tone,
      instruction: opts.instruction,
      before: tgt.before,
      after: tgt.after,
      avoid: opts.avoid ?? [],
    }),
    signal: opts.signal,
  });
  let acc = '';
  await readNdjson<RewriteEvent>(res, (ev) => {
    if (ev.t === 'delta') onText((acc += ev.v));
    else if (ev.t === 'error') throw new Error(ev.msg);
  });
  // Por si el modelo devuelve las etiquetas pese a las instrucciones.
  const clean = acc.replace(/^\s*<text>\s*/, '').replace(/\s*<\/text>\s*$/, '').trim();
  if (!clean) throw new Error('La IA no ha devuelto texto. Prueba otra vez.');
  return clean;
}

/** Los espacios de los bordes del original, que el modelo no recibe. */
const edges = (original: string) => [original.match(/^\s*/)![0], original.match(/\s*$/)![0]] as const;

function Diff({ original, output, show }: { original: string; output: string; show: boolean }) {
  if (!show) return <>{output}</>;
  return (
    <>
      {diffWordsWithSpace(original, output).map((part, i) =>
        part.added ? <ins key={i}>{part.value}</ins> : part.removed ? <del key={i}>{part.value}</del> : part.value,
      )}
    </>
  );
}

export function Rewrite({ getTarget, selectionWords, totalChars, available, unavailableReason, command, onReplace, onCopied }: Props) {
  const [tone, setTone] = useState<Tone | null>(null);
  const [custom, setCustom] = useState('');
  const [output, setOutput] = useState('');
  const [state, setState] = useState<'idle' | 'streaming' | 'done' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [showDiff, setShowDiff] = useState(true);
  const abortRef = useRef<AbortController | null>(null);
  const rejected = useRef<string[]>([]);
  const usedInstruction = useRef('');
  const [versions, setVersions] = useState<Version[] | null>(null);

  /** Tres versiones a la vez (Estándar, Sencilla, Formal), cada una con sus cambios marcados. */
  function runVersions(tgt = getTarget()) {
    if (!tgt.original.trim()) return;
    reset();
    if (tgt.original.length > MAX_CHARS) {
      setError(`La IA reescribe hasta ${MAX_CHARS.toLocaleString('es')} caracteres de una vez. Selecciona una parte del texto.`);
      setState('error');
      return;
    }
    const ac = new AbortController();
    abortRef.current = ac;
    setTarget(tgt);
    setVersions(VERSIONS.map((v) => ({ ...v, output: '', state: 'streaming' })));
    const [lead, trail] = edges(tgt.original);
    const patch = (i: number, p: Partial<Version>) =>
      setVersions((vs) => vs && vs.map((v, j) => (j === i ? { ...v, ...p } : v)));
    VERSIONS.forEach((v, i) => {
      requestRewrite(tgt, v.tone, { signal: ac.signal }, (output) => patch(i, { output }))
        .then((clean) => patch(i, { output: lead + clean + trail, state: 'done' }))
        .catch((e) => !ac.signal.aborted && patch(i, { state: 'error', error: describeError(e) }));
    });
  }

  async function run(t: Tone, tgt = getTarget(), again = false) {
    const instruction = t === 'custom' ? (again ? usedInstruction.current : custom.trim()) : undefined;
    if (!tgt.original.trim() || (t === 'custom' && !instruction)) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    if (!again) rejected.current = [];
    usedInstruction.current = instruction ?? '';
    setVersions(null);
    setTone(t);
    setTarget(tgt);
    setOutput('');
    setError(null);
    if (tgt.original.length > MAX_CHARS) {
      setError(`La IA reescribe hasta ${MAX_CHARS.toLocaleString('es')} caracteres de una vez. Selecciona una parte del texto.`);
      setState('error');
      return;
    }
    setState('streaming');
    const [lead, trail] = edges(tgt.original);
    try {
      const clean = await requestRewrite(tgt, t, { instruction, avoid: rejected.current, signal: ac.signal }, setOutput);
      rejected.current = [...rejected.current, clean].slice(-3);
      setOutput(lead + clean + trail);
      setState('done');
    } catch (e) {
      if (ac.signal.aborted) return;
      setError(describeError(e));
      setState('error');
    }
  }

  // Órdenes desde la barra flotante del editor.
  const lastNonce = useRef(0);
  useEffect(() => {
    if (command && command.nonce !== lastNonce.current) {
      lastNonce.current = command.nonce;
      if (command.tone === 'versions') runVersions();
      else void run(command.tone);
    }
  });

  useEffect(() => () => abortRef.current?.abort(), []);

  function reset() {
    abortRef.current?.abort();
    setState('idle');
    setOutput('');
    setTone(null);
    setError(null);
    setVersions(null);
  }

  const unchanged = state === 'done' && target?.original === output;
  const toneLabel = tone === 'custom' ? `«${usedInstruction.current}»` : TONES.find((x) => x.id === tone)?.label;
  const busy = state === 'streaming';
  const tooLong = selectionWords === 0 && totalChars > MAX_CHARS;

  if (available === false) {
    return (
      <div className="rewrite">
        <p className="notice">{unavailableReason ?? 'La IA no está disponible.'}</p>
        <p className="rewrite-note">La revisión de gramática y ortografía funciona igual sin ella.</p>
      </div>
    );
  }

  return (
    <div className="rewrite">
      <p className="rewrite-target">
        {selectionWords > 0 ? (
          <>
            Se reescribirá <strong>la selección</strong> ({selectionWords.toLocaleString('es')}{' '}
            {selectionWords === 1 ? 'palabra' : 'palabras'}).
          </>
        ) : tooLong ? (
          <>El texto es largo: <strong>selecciona un fragmento</strong> para reescribirlo.</>
        ) : (
          <>
            Se reescribirá <strong>todo el texto</strong>. Selecciona un fragmento para cambiar solo esa parte.
          </>
        )}
      </p>

      <form
        className="ask"
        onSubmit={(e) => {
          e.preventDefault();
          void run('custom');
        }}
      >
        <label className="visually-hidden" htmlFor="ask-input">
          Qué quieres cambiar
        </label>
        <input
          id="ask-input"
          className="ask-input"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          placeholder="Pide un cambio: «más directo», «para un profesor»…"
          maxLength={300}
          autoComplete="off"
        />
        <button type="submit" className="btn btn-primary" disabled={busy || !custom.trim() || tooLong}>
          Reescribir
        </button>
      </form>

      <div className="tones">
        {TONES.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`tone${tone === t.id && state !== 'idle' ? ' is-on' : ''}`}
            onMouseDown={(e) => e.preventDefault()} // no robar la selección al editor
            onClick={() => run(t.id)}
            disabled={busy || tooLong}
          >
            <span>{t.label}</span>
            <small>{t.hint}</small>
          </button>
        ))}
      </div>

      <button
        type="button"
        className="btn btn-block versions-btn"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => runVersions()}
        disabled={busy || tooLong || !!versions?.some((v) => v.state === 'streaming')}
        title="Pide a la vez una versión estándar, una sencilla y una formal"
      >
        Ver 3 versiones: estándar, sencilla y formal
      </button>

      {versions && target && (
        <div className="versions" aria-live="polite">
          {versions.map((v) => (
            <div key={v.tone} className="result version" aria-busy={v.state === 'streaming'}>
              <div className="result-head">
                <span className="result-title">{v.label}</span>
                {v.state === 'streaming' && <span className="spinner" role="status" aria-label="Escribiendo" />}
              </div>
              {v.state === 'error' ? (
                <p className="result-error" role="alert">{v.error}</p>
              ) : v.state === 'done' && v.output === target.original ? (
                <p className="result-same">Así ya está bien.</p>
              ) : (
                <p className="result-text">
                  {v.state === 'done' ? <Diff original={target.original} output={v.output} show={showDiff} /> : v.output}
                  {v.state === 'streaming' && <span className="caret" />}
                </p>
              )}
              {v.state === 'done' && v.output !== target.original && (
                <div className="result-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      if (onReplace(target, v.output)) reset();
                      else {
                        setVersions(null);
                        setError('El texto ha cambiado desde que pediste las versiones. Vuelve a generarlas.');
                        setState('error');
                      }
                    }}
                  >
                    Usar esta
                  </button>
                  <button type="button" className="btn" onClick={() => navigator.clipboard.writeText(v.output.trim()).then(onCopied, () => {})}>
                    Copiar
                  </button>
                </div>
              )}
            </div>
          ))}
          <div className="result-actions">
            <button type="button" className="btn btn-ghost" onClick={reset}>
              {versions.some((v) => v.state === 'streaming') ? 'Parar' : 'Descartar'}
            </button>
            <label className="toggle result-toggle">
              <input type="checkbox" checked={showDiff} onChange={(e) => setShowDiff(e.target.checked)} />
              Ver cambios
            </label>
          </div>
        </div>
      )}

      {state !== 'idle' && (
        <div className="result" aria-live="polite" aria-busy={busy}>
          <div className="result-head">
            <span className="result-title">{toneLabel}</span>
            {busy && <span className="spinner" role="status" aria-label="Escribiendo" />}
            {state === 'done' && target && !unchanged && (
              <small>
                {countWords(target.original).toLocaleString('es')} → {countWords(output).toLocaleString('es')} palabras
              </small>
            )}
          </div>
          {error ? (
            <p className="result-error" role="alert">
              {error}
            </p>
          ) : unchanged ? (
            <p className="result-same">No hay nada que cambiar: el texto ya está bien para esta petición.</p>
          ) : (
            <p className="result-text">
              {state === 'done' && target ? <Diff original={target.original} output={output} show={showDiff} /> : output}
              {busy && <span className="caret" />}
            </p>
          )}
          <div className="result-actions">
            {state === 'done' && target && !unchanged && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  if (onReplace(target, output)) reset();
                  else setError('El texto ha cambiado desde que pediste la reescritura. Vuelve a generarla.');
                }}
              >
                Reemplazar
              </button>
            )}
            {state === 'done' && !unchanged && (
              <button
                type="button"
                className="btn"
                onClick={() => navigator.clipboard.writeText(output.trim()).then(onCopied, () => {})}
              >
                Copiar
              </button>
            )}
            {(state === 'done' || state === 'error') && tone && target && (
              <button type="button" className="btn" onClick={() => run(tone, target, true)}>
                {state === 'error' ? 'Reintentar' : 'Otra versión'}
              </button>
            )}
            <button type="button" className="btn btn-ghost" onClick={reset}>
              {busy ? 'Parar' : 'Descartar'}
            </button>
            {state === 'done' && !unchanged && (
              <label className="toggle result-toggle">
                <input type="checkbox" checked={showDiff} onChange={(e) => setShowDiff(e.target.checked)} />
                Ver cambios
              </label>
            )}
          </div>
        </div>
      )}
      <p className="rewrite-note">
        Lo hace Claude con tu suscripción, a través de Claude Code. Solo se envía a Anthropic el fragmento elegido y un poco
        del texto de alrededor como contexto.
      </p>
    </div>
  );
}
