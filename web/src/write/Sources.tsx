import { type Dispatch, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type CitationText,
  citationEdit,
  type Claim,
  type ClaimMark,
  type ClaimStatus,
  type DataEvidence,
  type Evidence,
  isCited,
  locate,
  type PaperCard,
  type Ref,
  type Run,
  research,
  ResearchError,
  type Stance,
} from './research';
import { PencilMark } from '../components/marks';
import { docKey } from './docs';
import { downloadText, usePersistent } from './lib';
import { addRefs, bodyOf, cardRef, type CiteStyle, dropLine, referenceLines, referencesEdit, refsSection, splitByUse } from './refs';
import { Thread } from './Thread';

interface Props {
  docId: string;
  text: string;
  refs: Ref[];
  setRefs: Dispatch<SetStateAction<Ref[]>>;
  citeStyle: CiteStyle;
  onCiteStyle: (style: CiteStyle) => void;
  /** Selecciona un tramo del texto y lo enseña (en móvil cierra la hoja). */
  onReveal: (from: number, to: number) => void;
  /** Cambios en el texto actual, en un solo paso de deshacer. */
  onEdits: (edits: { from: number; to: number; insert: string }[]) => void;
  notify: (msg: string, undo?: boolean) => void;
  /** Dónde está cada afirmación en el texto, para marcarla en el editor. */
  onClaims: (marks: ClaimMark[]) => void;
  /** Afirmación pulsada en el editor: el panel va a ella (`n` cambia en cada clic). */
  focus: { id: string; n: number } | null;
}

interface Saved {
  /** El texto tal como se analizó: si ya no es el actual, el resultado está desfasado. */
  text: string;
  thesis: string | null;
  run: Run;
}

type Conn = 'checking' | 'online' | 'offline';

/** Una búsqueda en marcha. Se guarda: recargar la página no la pierde (el servidor sigue con ella). */
interface Pending {
  id: number;
  text: string;
  thesis: string | null;
}
const validSaved = (v: unknown) => v === null || (Array.isArray((v as Saved).run?.result?.claims) && typeof (v as Saved).text === 'string');
const validPending = (v: unknown) => v === null || typeof (v as Pending).id === 'number';

const STATUS: Record<ClaimStatus, string> = {
  supported: 'Con apoyo',
  contested: 'A favor y en contra',
  against: 'En contra',
  nuanced: 'Con matices',
  none: 'Sin fuente encontrada',
};
const STANCE: Record<Stance, string> = { supports: 'A favor', contradicts: 'En contra', nuances: 'Matiza' };
const MARK = { supports: 'yes', contradicts: 'no', nuances: 'mixed' } as const;
const STATUS_MARKS: Record<ClaimStatus, ('yes' | 'no' | 'mixed')[]> = {
  supported: ['yes'],
  contested: ['yes', 'no'],
  against: ['no'],
  nuanced: ['mixed'],
  none: [],
};
const STANCE_ORDER: Stance[] = ['supports', 'contradicts', 'nuances'];

function ClaimState({ status, label = STATUS[status] }: { status: ClaimStatus; label?: string }) {
  return (
    <span className={`claim-status is-${status}`}>
      {STATUS_MARKS[status].map((k) => (
        <PencilMark key={k} kind={k} />
      ))}
      {label}
    </span>
  );
}

function stageLabel(run: Run) {
  const s = run.stage;
  if (!s || s.stage === 'extract') return 'Leyendo el texto: tesis y afirmaciones…';
  if (s.stage === 'search') return 'Buscando papers por tema…';
  if (s.stage === 'fulltext') return `Descargando los PDF en abierto: ${s.done ?? 0} de ${s.total ?? '?'}…`;
  if (s.stage === 'read') return `Leyendo papers y buscando datos oficiales: ${s.done ?? 0} de ${s.total ?? '?'}…`;
  return 'Comprobando que cada cita dice lo que parece…';
}

export function Sources({ docId, text, refs, setRefs, citeStyle, onCiteStyle, onReveal, onEdits, notify, onClaims, focus }: Props) {
  const [saved, setSaved] = usePersistent<Saved | null>(docKey(docId, 'sources'), null, { valid: validSaved });
  const [conn, setConn] = useState<Conn>('checking');
  const [pending, setPending] = usePersistent<Pending | null>(docKey(docId, 'pending'), null, { valid: validPending });
  const [progress, setProgress] = useState<Run | null>(null);
  const [starting, setStarting] = useState(false);
  const resultsRef = useRef<HTMLHeadingElement>(null);
  // La lista de referencias no es texto que contrastar: se analiza (y se compara) lo de antes.
  const body = useMemo(() => bodyOf(text), [text]);
  const [error, setError] = useState<string | null>(null);
  const [thesisDraft, setThesisDraft] = useState<string | null>(null);

  const probe = useCallback(() => {
    setConn('checking');
    research.status().then(
      () => setConn('online'),
      () => setConn('offline'),
    );
  }, []);
  useEffect(probe, [probe]);

  // Mientras busca, se le pregunta cada segundo y poco cómo va.
  useEffect(() => {
    if (!pending) return;
    let stop = false;
    setProgress(null);
    const tick = async () => {
      try {
        const run = await research.run(pending.id);
        if (stop) return;
        if (run.status === 'running') {
          setProgress(run);
          timer = setTimeout(tick, 1200);
          return;
        }
        setPending(null);
        if (run.status === 'error') setError(run.error ?? 'No se ha podido terminar la búsqueda de fuentes.');
        else {
          setSaved({ text: pending.text, thesis: pending.thesis, run });
          setThesisDraft(null);
          // Quien va con teclado o lector de pantalla estaba en un botón que ya no existe.
          requestAnimationFrame(() => {
            if (document.activeElement === document.body) resultsRef.current?.focus({ preventScroll: true }); // se ve antes la tesis, que va encima
          });
        }
      } catch (e) {
        if (stop) return;
        setPending(null);
        setError((e as Error).message);
        if (e instanceof ResearchError && e.offline) setConn('offline');
      }
    };
    let timer = setTimeout(tick, 400);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [pending?.id, setPending, setSaved]);

  async function start(thesis: string | null) {
    if (starting || pending) return;
    setError(null);
    setStarting(true);
    try {
      const { run_id } = await research.analyze(body, thesis ?? undefined);
      setPending({ id: run_id, text: body, thesis });
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof ResearchError && e.offline) setConn('offline');
    } finally {
      setStarting(false);
    }
  }

  const result = saved?.run.result ?? null;
  const claims = useMemo(() => (result ? [...(result.thesis ? [result.thesis] : []), ...result.claims] : []), [result]);
  const lang = result?.language === 'en' ? 'en' : 'es';
  // Poner las citas propuestas no cuenta como cambiar el texto: no hay nada nuevo que buscar.
  const stale = useMemo(() => {
    if (!saved || saved.text === body) return false;
    const cites = claims.flatMap((c) => (c.citation ? [c.citation.both?.text, c.citation.text] : [])).filter((c) => !!c);
    const bare = (t: string) => cites.reduce<string>((x, c) => x.replaceAll(` ${c}`, ''), t).trim();
    return bare(saved.text) !== bare(body);
  }, [saved, body, claims]);

  // Las afirmaciones, marcadas en el editor con su estado.
  useEffect(() => {
    onClaims(
      claims.flatMap((c) => {
        const at = locate(text, c.text, c.start);
        return at ? [{ id: c.id, from: at.from, to: at.to, status: c.status }] : [];
      }),
    );
  }, [claims, text, onClaims]);

  // La afirmación unida a su nota: la última que se ha tocado aquí o en el texto.
  const [thread, setThread] = useState<string | null>(null);
  const threaded = result?.claims.find((c) => c.id === thread)?.id ?? result?.claims[0]?.id ?? null;

  useEffect(() => {
    if (!focus) return;
    setThread(focus.id);
    const el = document.getElementById(`claim-${focus.id}`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    el?.classList.remove('is-flash');
    void el?.offsetWidth; // reinicia la animación si se pulsa dos veces la misma
    el?.classList.add('is-flash');
  }, [focus]);

  /** Papers y datos que hay detrás de una cita, como referencias. */
  function refsOf(claim: Claim, cite: CitationText): Ref[] {
    const series = [...(cite.data ?? []), ...(cite === claim.citation && claim.citation?.series ? [claim.citation.series] : [])];
    const data = series.flatMap((id): Ref[] => {
      // La misma serie puede traer varios años: el que dice la cita, y cada año es una referencia.
      const items = (claim.data ?? []).filter((x) => x.series === id && cite.text.includes(x.intext.slice(1, -1)));
      const d = items.find((x) => !x.rank) ?? items[0];
      return d ? [{ id: `${id} ${d.period.slice(0, 4)}`, label: d.intext, cite: d.intext.slice(1, -1), reference: d.reference, ieee: d.ieee, bibtex: d.bibtex ?? claim.citation?.bibtex }] : [];
    });
    return [...cite.paper_ids.flatMap((id) => (result?.papers[String(id)] ? [cardRef(result.papers[String(id)]!)] : [])), ...data];
  }

  /** La cita que ya lleva la frase, si es una de las propuestas. */
  const citedWith = (c: Claim, at: { from: number; to: number } | null) =>
    at && c.citation ? [c.citation.both, c.citation].find((x) => x && isCited(text, at, x.text)) : undefined;

  function cite(claim: Claim, which: CitationText) {
    const at = locate(text, claim.text, claim.start);
    if (!at) {
      notify('Esa frase ha cambiado desde el análisis: vuelve a buscar fuentes.');
      return;
    }
    const old = citedWith(claim, at);
    if (old) {
      // De una cita solo a favor a la que recoge las dos posturas: se cambia, no se añade otra.
      const from = text.indexOf(old.text, at.from);
      onEdits([{ from, to: from + old.text.length, insert: which.text }]);
    } else {
      const edit = citationEdit(text, at, which.text);
      if (edit) onEdits([edit]);
    }
    setRefs((r) => addRefs(r, refsOf(claim, which)));
    notify('Cita añadida.', true);
  }

  // En bloque solo lo que no se discute: una frase con fuentes en contra pide decidir una a una.
  const citable = claims.filter((c) => {
    if (!c.citation || c.kind === 'thesis' || c.missing || c.status === 'contested' || c.status === 'against') return false;
    const at = locate(text, c.text, c.start);
    return !!at && !citedWith(c, at);
  });
  const disputed = claims.filter((c) => c.kind !== 'thesis' && (c.status === 'contested' || c.status === 'against')).length;

  function citeAll() {
    const edits = citable.flatMap((c) => {
      const at = locate(text, c.text, c.start);
      const e = at && citationEdit(text, at, c.citation!.text);
      return e ? [e] : [];
    });
    if (!edits.length) return;
    onEdits(edits.sort((a, b) => a.from - b.from));
    setRefs((r) => citable.reduce((acc, c) => addRefs(acc, refsOf(c, c.citation!)), r));
    notify(`${edits.length} ${edits.length === 1 ? 'cita añadida' : 'citas añadidas'}.`, true);
  }

  const { used, orphan } = useMemo(() => splitByUse(text, refs), [text, refs]);
  const lines = useMemo(() => referenceLines(text, refs, citeStyle), [text, refs, citeStyle]);
  const refsText = lines.join('\n');
  const listEdit = useMemo(() => (used.length ? referencesEdit(text, refs, lang) : null), [text, refs, used.length, lang]);

  async function exportBib() {
    try {
      const ids = used.flatMap((r) => (typeof r.id === 'number' ? [r.id] : []));
      // Los datos oficiales traen su @misc hecho; los guardados antes de tenerlo se quedan fuera.
      const data = used.flatMap((r) => (r.bibtex ? [r.bibtex] : []));
      if (!ids.length && !data.length) return notify('No hay nada que exportar a BibTeX todavía.');
      const papers = ids.length ? await research.references(ids, 'bibtex', lang) : '';
      downloadText('referencias.bib', [papers.trimEnd(), ...data].filter(Boolean).join('\n\n'), 'application/x-bibtex');
      notify('Descargado referencias.bib.');
    } catch (e) {
      notify((e as Error).message);
    }
  }

  const running = !!pending || starting;
  return (
    <div className="sources">
      <Thread claim={threaded} />
      {conn === 'offline' && (
        <div className="notice" role="status">
          <p>
            La parte de investigación no responde. Cierra PERFACT, vuelve a abrirlo con <code>.\start.ps1</code> y prueba otra vez.
          </p>
          <button type="button" className="btn" onClick={probe}>
            Reintentar
          </button>
        </div>
      )}

      {!result && !running && conn !== 'offline' && (
        <p className="deep-text">
          PERFACT lee tu texto, encuentra la tesis y las afirmaciones que piden una fuente, y busca papers que las apoyen o las
          contradigan (con la frase literal de cada uno) y, para las cifras, el dato oficial de Eurostat, INE, OCDE o el Banco
          Mundial. Las frases quedan marcadas en el texto y puedes insertar la cita con un clic. Tu texto lo lee Claude (Anthropic); a
          OpenAlex, arXiv, Crossref, Semantic Scholar y las oficinas de estadística solo les llegan las búsquedas.
        </p>
      )}

      {running ? (
        <p className="deep-text" role="status">
          <span className="spinner" aria-hidden="true" /> {progress ? stageLabel(progress) : 'Enviando el texto…'}
        </p>
      ) : (
        <button
          type="button"
          className="btn btn-primary btn-block"
          disabled={conn !== 'online' || body.trim().length < 40}
          onClick={() => start(saved?.thesis ?? null)}
          title={body.trim().length < 40 ? 'Escribe al menos un par de frases' : undefined}
        >
          {result ? (stale ? 'Buscar otra vez' : 'Volver a buscar') : 'Buscar fuentes'}
        </button>
      )}
      {stale && !running && <p className="sources-hint">Has cambiado el texto desde la búsqueda. Al buscar otra vez solo se pagan las frases nuevas o cambiadas.</p>}
      {error && (
        <p className="result-error" role="alert">
          {error}
        </p>
      )}

      {result && (
        <>
          {result.thesis && (
            <section className="thesis">
              <div className="claim-top">
                <h3>Tesis</h3>
                <ClaimState status={result.thesis.status} />
              </div>
              <textarea
                className="thesis-input"
                rows={3}
                value={thesisDraft ?? result.thesis.text}
                onChange={(e) => setThesisDraft(e.target.value)}
                aria-label="Tesis del texto"
              />
              {thesisDraft !== null && thesisDraft.trim() && thesisDraft.trim() !== result.thesis.text && (
                <button type="button" className="btn" disabled={running || conn !== 'online'} onClick={() => start(thesisDraft.trim())}>
                  Buscar con esta tesis
                </button>
              )}
              <ClaimEvidence claim={result.thesis} papers={result.papers} />
              <CiteRow
                claim={result.thesis}
                cited={citedWith(result.thesis, locate(text, result.thesis.text, result.thesis.start))}
                canInsert={!!locate(text, result.thesis.text, result.thesis.start)}
                onInsert={(which) => cite(result.thesis!, which)}
                hint="La tesis no está escrita tal cual en el texto: copia la cita donde la defiendas."
              />
            </section>
          )}

          <div className="sources-head">
            <h3 ref={resultsRef} tabIndex={-1}>
              {result.claims.length} {result.claims.length === 1 ? 'afirmación pide fuente' : 'afirmaciones piden fuente'}
            </h3>
            {citable.length > 1 && (
              <button type="button" className="btn" onClick={citeAll}>
                Insertar {citable.length} citas claras
              </button>
            )}
          </div>
          {disputed > 0 && (
            <p className="sources-hint">
              {disputed === 1 ? 'Una tiene fuentes en contra' : `${disputed} tienen fuentes en contra`}: {disputed === 1 ? 'mírala' : 'míralas'} antes de citar.
            </p>
          )}
          {result.claims.length > 0 && <Legend />}
          {result.claims.length === 0 && <p className="empty">No hay frases que necesiten una fuente: todo son opiniones, definiciones o transiciones.</p>}
          <ul className="claims">
            {result.claims.map((c) => {
              const at = locate(text, c.text, c.start);
              return (
                <li key={c.id} id={`claim-${c.id}`} className={`claim${at ? '' : ' is-changed'}`} onMouseEnter={() => setThread(c.id)} onFocus={() => setThread(c.id)}>
                  <div className="claim-top">
                    {at ? <ClaimState status={c.status} /> : <ClaimState status="none" label="Frase cambiada: vuelve a buscar" />}
                  </div>
                  <button
                    type="button"
                    className="claim-text"
                    disabled={!at}
                    title={at ? 'Ver la frase en el texto' : 'Esta frase ya no está tal cual en el texto'}
                    onClick={() => at && onReveal(at.from, at.to)}
                  >
                    {c.text}
                  </button>
                  {c.missing && (
                    <p className="cite-warn">
                      Ninguna de estas fuentes contiene lo concreto de la frase: «{c.missing}». Hablan del tema, pero no lo respaldan.
                    </p>
                  )}
                  <ClaimEvidence claim={c} papers={result.papers} />
                  <CiteRow claim={c} cited={citedWith(c, at)} canInsert={!!at} onInsert={(which) => cite(c, which)} />
                </li>
              );
            })}
          </ul>
          {saved?.run.stats && (
            <p className="rewrite-note">
              {saved.run.stats.calls_new} {saved.run.stats.calls_new === 1 ? 'llamada' : 'llamadas'} a Claude
              {saved.run.stats.seconds !== undefined ? ` en ${Math.round(saved.run.stats.seconds)} s` : ''}
              {saved.run.stats.claims_reused > 0 ? `; ${saved.run.stats.claims_reused} de antes, sin gastar` : ''}. Las citas
              son frases literales que PERFACT ha encontrado en cada paper, y los datos, valores que están tal cual en su serie
              oficial; lo que no encuentra, lo descarta.
            </p>
          )}
        </>
      )}

      {refs.length > 0 && (
        <section className="refs">
          <div className="sources-head refs-head">
            <h3>Referencias ({used.length})</h3>
            <div className="segmented" role="radiogroup" aria-label="Formato de las citas al exportar">
              {(['apa', 'ieee'] as const).map((id) => (
                <button key={id} type="button" role="radio" aria-checked={citeStyle === id} onClick={() => onCiteStyle(id)}>
                  {id.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
          {citeStyle === 'ieee' && <p className="sources-hint">Al exportar, las citas del texto pasan a [1], [2]… por orden de aparición.</p>}
          {lines.length > 0 && (
            <ol className="refs-list">
              {lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ol>
          )}
          {orphan.length > 0 && (
            <div className="orphans">
              <p className="sources-hint">Ya no se citan en el texto, así que no se exportan:</p>
              <ul className="tokens">
                {orphan.map((r) => (
                  <li key={r.id}>
                    {r.label}
                    <button type="button" aria-label={`Quitar ${r.label} de las referencias`} onClick={() => {
                        const line = dropLine(text, r);
                        if (line) onEdits([line]);
                        setRefs((x) => x.filter((y) => y.id !== r.id));
                      }}>
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {used.length > 0 && (
            <div className="result-actions">
              <button
                type="button"
                className="btn"
                onClick={() => navigator.clipboard.writeText(refsText).then(() => notify('Referencias copiadas.'), () => notify('El navegador no deja copiar.'))}
              >
                Copiar
              </button>
              <button type="button" className="btn" onClick={exportBib} disabled={conn !== 'online'}>
                Exportar BibTeX
              </button>
              {listEdit && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    onEdits([listEdit]);
                    notify('Lista de referencias al día en el texto.', true);
                  }}
                >
                  {refsSection(text) ? 'Poner al día la lista del texto' : 'Añadir al final del texto'}
                </button>
              )}
            </div>
          )}
          <p className="sources-hint">Al exportar a Word, PDF o Markdown la lista va incluida, aunque no la pongas en el texto.</p>
        </section>
      )}
    </div>
  );
}

/** Qué significa cada trazo del texto. */
function Legend() {
  return (
    <p className="legend">
      {(['supported', 'contested', 'against', 'none'] as const).map((s) => (
        <span key={s} className={`claim-mark is-${s}`}>
          {s === 'contested' ? 'discutida o con matices' : STATUS[s].toLowerCase()}
        </span>
      ))}
      <span>
        <kbd>F9</kbd> salta a la siguiente
      </span>
    </p>
  );
}

function CiteRow({
  claim,
  cited,
  canInsert,
  onInsert,
  hint,
}: {
  claim: Claim;
  cited: CitationText | undefined;
  canInsert: boolean;
  onInsert: (which: CitationText) => void;
  hint?: string;
}) {
  const { citation, status } = claim;
  const both = citation?.both;
  // El aviso no desaparece al citar solo una parte: la frase sigue discutida.
  const warn = (status === 'contested' || status === 'against') && (!cited || cited !== both);
  if (!citation) return warn ? <p className="cite-warn">Lo que he encontrado va en contra: corrige la frase o explica por qué discrepas.</p> : null;
  return (
    <div className="claim-cite">
      {warn && (
        <p className="cite-warn">
          Ojo: hay fuentes en contra. {both ? 'Cita las dos posturas o matiza la frase.' : 'Esta cita solo recoge las que apoyan: matiza la frase.'}
        </p>
      )}
      {both && canInsert && cited !== both && (
        <div className="cite-option">
          <code>{both.text}</code>
          <button type="button" className="btn btn-primary" onClick={() => onInsert(both)}>
            Citar las dos posturas
          </button>
        </div>
      )}
      <div className="cite-option">
        <code>{(cited ?? citation).text}</code>
        {cited ? (
          <span className="claim-cited">Citada</span>
        ) : canInsert ? (
          <button type="button" className={both ? 'btn' : 'btn btn-primary'} onClick={() => onInsert(citation)}>
            {both ? 'Solo a favor' : 'Insertar cita'}
          </button>
        ) : (
          hint && <span className="sources-hint">{hint}</span>
        )}
      </div>
    </div>
  );
}

const SHOWN = 3;

function ClaimEvidence({ claim, papers }: { claim: Claim; papers: Record<string, PaperCard> }) {
  const [all, setAll] = useState(false);
  const data = claim.data ?? [];
  if (!claim.evidence.length && !data.length)
    return <p className="ev-none">No he encontrado nada que la apoye ni la contradiga. PERFACT no inventa fuentes: si no hay cita literal, no hay cita.</p>;
  // Primero una de cada postura: lo que va en contra no puede quedar escondido en «Ver más».
  const first = STANCE_ORDER.flatMap((s) => claim.evidence.find((e) => e.stance === s) ?? []);
  const sorted = [...first, ...claim.evidence.filter((e) => !first.includes(e))];
  const shown = all ? sorted : sorted.slice(0, SHOWN);
  return (
    <>
      <ul className="evidence">
        {data.map((d) => (
          <DataItem key={`${d.series}-${d.period}`} d={d} />
        ))}
        {shown.map((e, i) => (
          <EvidenceItem key={`${e.paper_id}-${i}`} e={e} paper={papers[String(e.paper_id)]} />
        ))}
      </ul>
      {sorted.length > SHOWN && (
        <button type="button" className="link ev-more" onClick={() => setAll(!all)}>
          {all ? 'Ver menos' : `Ver ${sorted.length - SHOWN} más`}
        </button>
      )}
    </>
  );
}

function EvidenceItem({ e, paper }: { e: Evidence; paper?: PaperCard }) {
  const where = e.source === 'fulltext' ? `Texto completo${e.page ? `, p. ${e.page}` : ''}` : 'Solo el resumen';
  return (
    <li className={`ev ev-${e.stance}`}>
      <PencilMark kind={MARK[e.stance]} className="ev-mark" />
      <div className="ev-head">
        <b>{STANCE[e.stance]}</b>
        {paper && (
          <a href={research.paperUrl(paper.id)} target="_blank" rel="noreferrer" title={`${paper.title} · abrir el paper`}>
            {paper.label}
          </a>
        )}
        <span className="ev-where">{where}</span>
        {!e.checked && <span className="ev-where ev-flag">Sin comprobar</span>}
      </div>
      <blockquote lang="en">{e.quote}</blockquote>
      {e.note && <p className="ev-note">{e.note}</p>}
    </li>
  );
}

function DataItem({ d }: { d: DataEvidence }) {
  return (
    <li className={`ev ev-${d.stance} ev-data`}>
      <PencilMark kind={MARK[d.stance]} className="ev-mark" />
      <div className="ev-head">
        <b>{STANCE[d.stance]}</b>
        <a href={d.url} target="_blank" rel="noreferrer" title={`${d.name} · abrir la serie`}>
          {d.provider}
        </a>
        <span className="ev-where">{d.rank ? 'Comparación en la UE' : 'Dato oficial'}</span>
        {d.outdated && <span className="ev-where ev-flag">Hay uno más reciente</span>}
      </div>
      <p className="ev-figure">
        <span className="ev-value">{d.value.toLocaleString('es')}</span> <span className="ev-period">{d.period}</span>
        {d.rank && (
          <span className="ev-rank">
            puesto {d.rank.position} de {d.rank.of}
          </span>
        )}
        <span className="ev-series">{d.name}</span>
      </p>
      {d.note && <p className="ev-note">{d.note}</p>}
    </li>
  );
}
