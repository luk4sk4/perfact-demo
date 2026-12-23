// Lo que rodea a la respuesta: progreso, qué cambió, qué textos faltan, los papers leídos
// con su postura y calidad, y propuestas sacadas de las referencias.
import { useMutation } from '@tanstack/react-query'
import { ArrowRight, Check, Download, Send } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { errorText, GetFulltext, PaperMenu, paperMeta } from '../../components/paper'
import { useSource } from '../../components/source'
import { SourceTag, Spinner, STANCE, StanceTag, Tip } from '../../components/ui'
import {
  api,
  type Diff,
  type Evidence,
  type MineOutcome,
  type MineWhy,
  type Paper,
  type PaperSource,
  type Quality,
  type Run,
  type RunResult,
  type SearchResult,
} from '../../lib/api'
import { ConsensusBar } from './Answer'

type Papers = Record<string, Paper>

export function H2({ children, sub, id }: { children: ReactNode; sub?: ReactNode; id?: string }) {
  return (
    <div className="mb-3">
      <h2 id={id} className="text-[1.05rem] font-semibold">
        {children}
      </h2>
      {sub && <p className="hint mt-0.5 max-w-[72ch]">{sub}</p>}
    </div>
  )
}

// --- progreso ------------------------------------------------------------------------------

const STEPS = [
  ['plan', 'Entender la pregunta'],
  ['search', 'Buscar papers'],
  ['collect', 'Reunir los papers contigo'],
  ['read', 'Leer cada paper'],
  ['write', 'Redactar'],
  ['check', 'Comprobar las citas'],
] as const

/** `collect`: la pregunta para a que reúnas los papers. En los reanálisis ese paso ya no aparece. */
export function Progress({ run, collect = false }: { run: Run; collect?: boolean }) {
  const steps = STEPS.filter(([k]) => k !== 'collect' || (collect && !run.parent_id))
  const at = steps.findIndex(([k]) => k === run.stage?.stage)
  const [secs, setSecs] = useState(() => Math.max(0, Math.round(Date.now() / 1000 - run.created_at)))
  useEffect(() => {
    const t = setInterval(() => setSecs(Math.max(0, Math.round(Date.now() / 1000 - run.created_at))), 1000)
    return () => clearInterval(t)
  }, [run.created_at])

  return (
    <div className="rule-t rule-b py-4" role="status" aria-live="polite">
      <ol className="flex flex-wrap gap-x-6 gap-y-2 text-[0.92rem]">
        {steps.map(([key, label], i) => {
          const done = i < at
          const now = i === at
          return (
            <li key={key} className={`flex items-center gap-1.5 ${now ? 'font-semibold text-ink' : done ? 'text-ink-2' : 'text-ink-3'}`}>
              {done ? (
                <Check className="size-3.5" aria-hidden />
              ) : now ? (
                <Spinner className="size-3.5" />
              ) : (
                <span className="w-3.5 text-center text-[0.8rem] tabular-nums">{i + 1}</span>
              )}
              {label}
              {now && key === 'read' && run.stage?.total ? (
                <span className="font-normal text-ink-2 tabular-nums">
                  · {run.stage.done ?? 0} de {run.stage.total}
                </span>
              ) : null}
            </li>
          )
        })}
      </ol>
      <p className="hint mt-2 tabular-nums">
        {secs} s.{' '}
        {run.parent_id
          ? 'Solo releo los papers con texto nuevo; lo demás sale de lo ya analizado.'
          : collect && at < steps.findIndex(([k]) => k === 'collect')
            ? 'En unos segundos te enseño los papers que quiero leer; no leo ninguno hasta que pulses «Hecho».'
            : 'Suele tardar entre uno y tres minutos.'}
      </p>
    </div>
  )
}

// --- qué cambió ----------------------------------------------------------------------------

export function DiffBlock({ run, result, papers }: { run: Run; result: RunResult; papers: Papers }) {
  const open = useSource()
  const d = run.diff as Diff
  const label = (id: number) => papers[String(id)]?.label ?? 'un paper'
  const stats = run.stats
  const reused = stats ? `He vuelto a leer ${stats.calls_new === 1 ? 'una parte' : `${stats.calls_new} partes`}; ${stats.calls_reused} salen de lo ya analizado.` : ''

  if (!d.changed)
    return (
      <section className="border border-rule-strong bg-sheet px-4 py-3.5" aria-label="Qué ha cambiado">
        <p className="font-semibold">Nada cambia con el texto nuevo.</p>
        <p className="hint mt-0.5">He releído lo que faltaba y la respuesta se mantiene. {reused}</p>
      </section>
    )

  const cb = d.consensus_before
  const ca = d.consensus_after
  const consensusMoved = cb && ca && JSON.stringify(cb.counts) !== JSON.stringify(ca.counts)
  const nNew = d.sentences.filter((s) => s.status === 'new').length
  const nChanged = d.sentences.filter((s) => s.status === 'changed').length

  return (
    <section className="border border-rule-strong bg-sheet px-4 py-4 sm:px-5" aria-labelledby="cambios">
      <h2 id="cambios" className="text-[1.05rem] font-semibold">
        Qué ha cambiado
      </h2>
      <p className="hint mt-0.5">{reused}</p>

      <ul className="mt-3 flex flex-col gap-3 text-[0.95rem]">
        {d.upgraded.length > 0 && (
          <li>
            <strong className="font-semibold">Ahora leídos a texto completo:</strong> {d.upgraded.map(label).join(', ')}.
          </li>
        )}
        {d.added_papers.length > 0 && (
          <li>
            <strong className="font-semibold">Papers añadidos:</strong> {d.added_papers.map(label).join(', ')}.
          </li>
        )}
        {d.removed_papers.length > 0 && (
          <li>
            <strong className="font-semibold">Ya no se usan:</strong> {d.removed_papers.map(label).join(', ')}.
          </li>
        )}
        {d.stance_changes.filter((c) => ![c.before, c.after].every((s) => s === 'unclear' || s === 'not_addressed')).map((c) => (
          <li key={c.paper_id} className="flex flex-wrap items-center gap-2">
            <strong className="font-semibold">{label(c.paper_id)}</strong> ahora dice otra cosa:
            <StanceTag stance={c.before} />
            <ArrowRight className="size-3.5 text-ink-3" aria-label="pasa a" />
            <StanceTag stance={c.after} />
          </li>
        ))}
        {consensusMoved && (
          <li className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
            <div>
              <p className="hint mb-1.5">Recuento antes</p>
              <ConsensusBar c={cb} compact />
            </div>
            <div>
              <p className="hint mb-1.5">Recuento ahora</p>
              <ConsensusBar c={ca} compact />
            </div>
          </li>
        )}
        {d.short_before && d.short_after && d.short_before !== d.short_after && (
          <li>
            <p className="hint">La conclusión antes</p>
            <p className="read text-ink-3 line-through decoration-rule-strong">{d.short_before}</p>
          </li>
        )}
        {(nNew > 0 || nChanged > 0 || d.sentences_removed.length > 0) && (
          <li>
            <strong className="font-semibold">En la respuesta:</strong>{' '}
            {[
              nNew && `${nNew} ${nNew === 1 ? 'frase nueva' : 'frases nuevas'}`,
              nChanged && `${nChanged} ${nChanged === 1 ? 'cambiada' : 'cambiadas'}`,
              d.sentences_removed.length && `${d.sentences_removed.length} ${d.sentences_removed.length === 1 ? 'quitada' : 'quitadas'}`,
            ]
              .filter(Boolean)
              .join(', ')}
            . Están señaladas abajo.
            {d.sentences_removed.length > 0 && (
              <details className="mt-1.5">
                <summary className="link text-[0.88rem]">Ver las frases quitadas</summary>
                <ul className="read mt-1.5 flex flex-col gap-1.5 text-ink-3">
                  {d.sentences_removed.map((t, i) => (
                    <li key={i} className="line-through decoration-rule-strong">
                      {t}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </li>
        )}
        {d.findings_added.length > 0 && (
          <li>
            <strong className="font-semibold">
              {d.findings_added.length === 1 ? 'Una cita nueva' : `${d.findings_added.length} citas nuevas`}
            </strong>
            <ul className="mt-2 flex flex-col gap-2">
              {d.findings_added.slice(0, 8).map((f) => {
                const ev = result.evidence[f.evidence_id]
                const paper = papers[String(f.paper_id)]
                return (
                  <li key={f.evidence_id}>
                    <button className="note" disabled={!ev || !paper} onClick={() => ev && paper && open({ paper, quote: ev, claim: ev.claim })}>
                      <span className="flex flex-wrap items-center gap-2 text-[0.8rem]">
                        <span className="font-medium">{label(f.paper_id)}</span>
                        <SourceTag source={f.source} page={ev?.page} short />
                      </span>
                      <span className="read mt-1 block text-[0.96rem]">{f.claim}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
            {d.findings_added.length > 8 && <p className="hint mt-1.5">Y {d.findings_added.length - 8} más, en las notas de la respuesta.</p>}
          </li>
        )}
        {d.findings_removed.length > 0 && (
          <li>
            <details>
              <summary className="link">
                {d.findings_removed.length === 1 ? 'Una cita ya no se usa' : `${d.findings_removed.length} citas ya no se usan`}
              </summary>
              <ul className="read mt-1.5 flex flex-col gap-1.5 text-[0.95rem] text-ink-3">
                {d.findings_removed.map((f, i) => (
                  <li key={i}>
                    <span className="font-talk text-[0.8rem]">{label(f.paper_id)}: </span>
                    {f.claim}
                  </li>
                ))}
              </ul>
            </details>
          </li>
        )}
      </ul>
    </section>
  )
}

// --- tus papers: qué pasó con cada uno ------------------------------------------------------

/** Por qué es tuyo, en palabras: «Añadido por ti», «PDF traído por ti» o los dos. */
export function mineLabel(why: MineWhy[]): string {
  const added = why.includes('added')
  const brought = why.includes('fulltext')
  return added && brought ? 'Añadido por ti, con su PDF' : added ? 'Añadido por ti' : 'PDF traído por ti'
}

function EvidenceNote({ ev, paper }: { ev: Evidence; paper: Paper }) {
  const open = useSource()
  return (
    <button className="note" onClick={() => open({ paper, quote: ev, claim: ev.claim })}>
      <span className="flex flex-wrap items-center gap-2 text-[0.8rem]">
        <SourceTag source={ev.source} page={ev.page} short />
        <span className="text-ink-2">{ev.claim}</span>
      </span>
      <span className="read mt-1 line-clamp-3 block text-[0.94rem] leading-[1.45]">
        <span className="mark mark-soft">{ev.quote}</span>
      </span>
    </button>
  )
}

function Outcome({ m, result, paper }: { m: MineOutcome; result: RunResult; paper: Paper }) {
  const src = result.sources.find((s) => s.paper_id === m.paper_id)
  const note = m.note && <p className="mt-1 text-[0.9rem] text-ink-2">Según la lectura: {m.note}</p>
  if (m.status === 'cited') {
    const n = m.sentences.length
    return (
      <>
        <p className="text-[0.95rem]">
          <strong className="font-semibold">Citado en la respuesta</strong>, en {n === 1 ? 'una frase' : `${n} frases`}.
        </p>
        <ul className="mt-2 flex flex-col gap-3">
          {m.sentences.map((i) => {
            const sentence = result.answer[i]
            if (!sentence) return null
            const own = sentence.evidence.map((e) => result.evidence[e]).filter((ev) => ev && ev.paper_id === m.paper_id)
            return (
              <li key={i}>
                <p className="read max-w-[66ch] text-[1rem] leading-[1.45]">{sentence.text}</p>
                <div className="mt-1.5 flex flex-col gap-2">
                  {own.map((ev) => (
                    <EvidenceNote key={ev.id} ev={ev} paper={paper} />
                  ))}
                </div>
              </li>
            )
          })}
        </ul>
        {m.unused.length > 0 && (
          <details className="mt-2">
            <summary className="link text-[0.88rem]">
              {m.unused.length === 1 ? 'Otra cita suya que no ha entrado' : `Otras ${m.unused.length} citas suyas que no han entrado`}
            </summary>
            <div className="mt-1.5 flex flex-col gap-2">
              {m.unused.map((e) => result.evidence[e] && <EvidenceNote key={e} ev={result.evidence[e]} paper={paper} />)}
            </div>
          </details>
        )}
      </>
    )
  }
  if (m.status === 'unused')
    return (
      <>
        <p className="text-[0.95rem]">
          <strong className="font-semibold">Leído, pero no ha entrado en la respuesta.</strong>{' '}
          {m.unused.length === 1 ? 'Tiene una cita comprobada' : `Tiene ${m.unused.length} citas comprobadas`} sobre la pregunta:
        </p>
        {note}
        <div className="mt-2 flex flex-col gap-2">
          {m.unused.map((e) => result.evidence[e] && <EvidenceNote key={e} ev={result.evidence[e]} paper={paper} />)}
        </div>
      </>
    )
  if (m.status === 'nothing')
    return (
      <>
        <p className="text-[0.95rem]">
          <strong className="font-semibold">Leído, sin nada que responda a la pregunta.</strong>
          {src && ` Lo he leído ${src.source === 'fulltext' ? 'a texto completo' : 'por el resumen'} y no he encontrado ninguna frase que la conteste.`}
        </p>
        {note}
      </>
    )
  return (
    <>
      <p className="text-[0.95rem]">
        <strong className="font-semibold">No lo he podido leer.</strong>{' '}
        {m.reason === 'no_text'
          ? 'No tiene resumen y no hay PDF: tráelo y reanaliza.'
          : 'Falló la lectura. Reanaliza para reintentarlo; lo demás no se repite.'}
      </p>
      {m.reason === 'no_text' && !paper.fulltext && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <GetFulltext paper={paper} />
        </div>
      )}
    </>
  )
}

/** Cada paper que añadiste o cuyo PDF trajiste, con lo que pasó con él en este análisis. */
export function Mine({ result, papers }: { result: RunResult; papers: Papers }) {
  const items = (result.mine ?? []).filter((m) => papers[String(m.paper_id)])
  if (!items.length) return null
  const cited = items.filter((m) => m.status === 'cited').length
  return (
    <section aria-labelledby="tuyos">
      <H2
        id="tuyos"
        sub={
          items.length === 1
            ? cited
              ? 'La respuesta lo cita.'
              : 'La respuesta no lo cita: aquí tienes por qué.'
            : cited === 0
              ? `La respuesta no cita ninguno de los ${items.length}. Para cada uno, por qué.`
              : cited === items.length
              ? `La respuesta cita los ${items.length}. Para cada uno, en qué frases y con qué cita.`
              : `La respuesta cita ${cited} de los ${items.length}. Para cada uno, qué ha aportado o por qué no.`
        }
      >
        {items.length === 1 ? 'Tu paper' : `Tus ${items.length} papers`}
      </H2>
      <ul className="rule-t">
        {items.map((m) => {
          const p = papers[String(m.paper_id)]
          const src = result.sources.find((s) => s.paper_id === m.paper_id)
          return (
            <li key={m.paper_id} className="rule-b py-4">
              <h3 className="read text-[1.05rem] leading-snug font-[560]">
                <Link to={`/paper/${p.id}`} className="hover:underline hover:decoration-rule-strong hover:underline-offset-3">
                  {p.title}
                </Link>
              </h3>
              <p className="hint mt-0.5">{paperMeta(p)}</p>
              <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <SourceTag source={src?.source ?? (p.fulltext ? 'fulltext' : 'abstract')} />
                <span className="tag">{mineLabel(m.why)}</span>
              </div>
              <div className="mt-3 max-w-[72ch]">
                <Outcome m={m} result={result} paper={p} />
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

// --- textos completos que faltan -----------------------------------------------------------

export function Gaps({ result, papers }: { result: RunResult; papers: Papers }) {
  const gaps = result.gaps.filter((g) => papers[String(g.paper_id)] && !papers[String(g.paper_id)].fulltext)
  const send = useMutation({
    mutationFn: () => api.zoteroSend(gaps.map((g) => g.paper_id)),
    onSuccess: (r) => toast.success(`${r.sent} enviados a Zotero.`),
    onError: (e) => toast.error(errorText(e)),
  })
  if (!gaps.length) return null
  const ids = gaps.map((g) => g.paper_id)
  return (
    <section aria-labelledby="faltan">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <H2
          id="faltan"
          sub="Los he leído solo por el resumen. Van ordenados por cuánto cambiaría la respuesta leerlos enteros: súbelos y reanalizo solo lo nuevo."
        >
          {gaps.length === 1 ? 'Falta un texto completo' : `Faltan ${gaps.length} textos completos`}
        </H2>
        <div className="mb-3 flex flex-wrap gap-2">
          <a className="btn btn-sm" href={api.exportUrl(ids, 'ris')} download>
            <Download />
            RIS
          </a>
          <button className="btn btn-sm" disabled={send.isPending} onClick={() => send.mutate()}>
            {send.isPending ? <Spinner /> : <Send />}
            Enviar a Zotero
          </button>
        </div>
      </div>
      <ol className="rule-t">
        {gaps.map((g, i) => {
          const p = papers[String(g.paper_id)]
          return (
            <li key={g.paper_id} className="rule-b grid grid-cols-[1.6rem_minmax(0,1fr)] gap-x-2 py-4 sm:grid-cols-[2rem_minmax(0,1fr)_6.5rem] sm:gap-x-4">
              <span className="read pt-0.5 text-[1.15rem] font-[560] text-ink-3 tabular-nums">{i + 1}</span>
              <div className="min-w-0">
                <h3 className="read text-[1.08rem] leading-snug font-[560]">
                  <Link to={`/paper/${p.id}`} className="hover:underline hover:decoration-rule-strong hover:underline-offset-3">
                    {p.title}
                  </Link>
                </h3>
                <p className="hint mt-0.5">{paperMeta(p)}</p>
                <ul className="mt-2 flex flex-col gap-0.5 text-[0.92rem] text-ink-2">
                  {g.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <GetFulltext paper={p} />
                  {p.links.direct && (
                    <a className="link text-[0.86rem]" href={p.links.direct} target="_blank" rel="noreferrer">
                      Editorial
                    </a>
                  )}
                </div>
              </div>
              <div className="col-start-2 mt-3 sm:col-start-3 sm:mt-1">
                <p className="flex items-baseline gap-1.5 sm:justify-end">
                  <span className="text-[1.15rem] font-semibold tabular-nums">{g.impact}</span>
                  <span className="hint">de 100</span>
                </p>
                <div className="mt-1 h-[3px] max-w-40 bg-rule sm:ml-auto" aria-hidden>
                  <div className="h-full bg-ink" style={{ width: `${g.impact}%` }} />
                </div>
                <p className="hint mt-1 sm:text-right">cuánto ayudaría</p>
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

// --- papers leídos: postura y calidad ------------------------------------------------------

function QualityMarks({ q }: { q: Quality }) {
  const word = (v: boolean | null) => (v === true ? 'sí' : v === false ? 'no' : 'no lo dice')
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 text-[0.86rem] [&::-webkit-details-marker]:hidden">
        <span className="flex gap-[3px]" aria-hidden>
          {q.signals.map((s) => (
            <Tip key={s.key} label={`${s.label}: ${word(s.value)}`}>
              <span
                className={`size-2.5 border ${
                  s.value === true ? 'border-ink bg-ink' : s.value === false ? 'border-ink-3' : 'border-dashed border-rule-strong'
                }`}
              />
            </Tip>
          ))}
        </span>
        <span className="tabular-nums">
          {q.score} de {q.max}
        </span>
        <span className="link text-ink-2 group-open:hidden">ver señales</span>
      </summary>
      <ul className="mt-1.5 flex flex-col gap-0.5 text-[0.84rem] text-ink-2">
        {q.signals.map((s) => (
          <li key={s.key} className="flex justify-between gap-3">
            <span>{s.label}</span>
            <span className={`flex-none ${s.value === true ? 'font-semibold text-ink' : ''}`}>{word(s.value)}</span>
          </li>
        ))}
        {q.from === 'abstract' && <li className="mt-1 text-ink-3">Según el resumen: el texto completo puede decir más.</li>}
      </ul>
    </details>
  )
}

export function Sources({ result, papers }: { result: RunResult; papers: Papers }) {
  const open = useSource()
  const rows = [...result.sources].sort((a, b) => b.relevance - a.relevance)
  const inAnswer = new Set(result.answer.flatMap((s) => s.evidence))
  const mine = new Map((result.mine ?? []).map((m) => [m.paper_id, m.why]))
  const full = rows.filter((s) => s.source === 'fulltext').length
  return (
    <section aria-labelledby="leidos">
      <H2
        id="leidos"
        sub={`${full} a texto completo y ${rows.length - full} solo por el resumen. La calidad son señales que puedes comprobar, no una nota.`}
      >
        Los {rows.length} papers leídos
      </H2>
      <ul className="rule-t">
        {rows.map((s: PaperSource) => {
          const p = papers[String(s.paper_id)]
          if (!p) return null
          const found = s.findings.length
          const used = s.findings.filter((e) => inAnswer.has(e)).length
          const why = mine.get(s.paper_id)
          return (
            <li key={s.paper_id} className="rule-b grid gap-x-6 gap-y-2.5 py-4 md:grid-cols-[minmax(0,1fr)_8.5rem_13.5rem_1.9rem]">
              <div className="min-w-0">
                <h3 className="read text-[1.05rem] leading-snug font-[560]">
                  <Link to={`/paper/${p.id}`} className="hover:underline hover:decoration-rule-strong hover:underline-offset-3">
                    {p.title}
                  </Link>
                </h3>
                <p className="hint mt-0.5">{paperMeta(p)}</p>
                <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                  <SourceTag source={s.source} />
                  {why && <span className="tag">{mineLabel(why)}</span>}
                  <span className="hint">
                    {found === 0
                      ? 'Sin citas útiles para esta pregunta'
                      : `${found === 1 ? 'Una cita comprobada' : `${found} citas comprobadas`}, ${used === found ? (found === 1 ? 'en la respuesta' : 'todas en la respuesta') : used === 0 ? 'ninguna en la respuesta' : `${used} en la respuesta`}`}
                    {s.discarded > 0 && ` · ${s.discarded} ${s.discarded === 1 ? 'descartada por no ser literal' : 'descartadas por no ser literales'}`}
                  </span>
                </div>
                {s.note && <p className="mt-1.5 max-w-[70ch] text-[0.88rem] text-ink-2">{s.note}</p>}
              </div>
              <div>
                {result.yes_no &&
                  (s.stance_evidence ? (
                    <button
                      className="rounded-xs"
                      onClick={() => open({ paper: p, quote: s.stance_evidence!, claim: `Postura: ${STANCE[s.stance].label}` })}
                      aria-label={`Postura: ${STANCE[s.stance].label}. Ver la frase en el texto.`}
                    >
                      <StanceTag stance={s.stance} />
                    </button>
                  ) : (
                    <StanceTag stance={s.stance === 'not_addressed' ? 'not_addressed' : 'unclear'} />
                  ))}
              </div>
              <div className="min-w-0">
                <p className="text-[0.88rem] font-medium">{s.quality.type_label}</p>
                <div className="mt-1">
                  <QualityMarks q={s.quality} />
                </div>
                {s.setup && (
                  <button className="link mt-1 text-[0.84rem] text-ink-2" onClick={() => open({ paper: p, quote: s.setup!, claim: 'Cómo lo probaron' })}>
                    Cómo lo probaron
                  </button>
                )}
              </div>
              <div className="row-start-1 justify-self-end md:col-start-4">
                <PaperMenu paper={p} />
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

// --- más papers desde las referencias ------------------------------------------------------

export function Suggestions({
  questionId,
  result,
  papers,
  onAdd,
  adding,
}: {
  questionId: number
  result: RunResult
  papers: Papers
  onAdd: (ids: number[]) => void
  adding: boolean
}) {
  // Primero los que ya tengo enteros: sus referencias son las que acabo de poder leer.
  const seeds = [...result.sources]
    .sort((a, b) => Number(b.source === 'fulltext') - Number(a.source === 'fulltext') || b.relevance - a.relevance)
    .slice(0, 5)
    .map((s) => papers[String(s.paper_id)])
    .filter(Boolean)
  const [seed, setSeed] = useState<number | null>(null)
  const [found, setFound] = useState<SearchResult[] | null>(null)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const look = useMutation({
    mutationFn: (paperId: number) => api.suggestions(questionId, paperId),
    onMutate: (paperId) => {
      setSeed(paperId)
      setFound(null)
    },
    onSuccess: (list) => {
      setFound(list)
      setPicked(new Set(list.slice(0, 3).map((p) => p.id)))
    },
    onError: (e) => toast.error(errorText(e)),
  })
  if (!seeds.length) return null

  return (
    <section aria-labelledby="propuestas">
      <H2 id="propuestas" sub="Miro a quién cita un paper y te propongo los que mejor encajan con tu pregunta y aún no están en la respuesta.">
        Más papers desde las referencias
      </H2>
      <div className="flex flex-wrap gap-2">
        {seeds.map((p) => (
          <button
            key={p.id}
            className={`btn btn-sm ${seed === p.id ? 'border-ink bg-wash' : ''}`}
            aria-pressed={seed === p.id}
            disabled={look.isPending}
            onClick={() => look.mutate(p.id)}
          >
            {look.isPending && seed === p.id && <Spinner />}
            Referencias de {p.label}
          </button>
        ))}
      </div>
      {look.isPending && (
        <p className="hint mt-3" role="status">
          Consultando sus referencias en OpenAlex…
        </p>
      )}
      {found &&
        (found.length === 0 ? (
          <p className="hint mt-3">No hay referencias suyas que encajen mejor que lo que ya está leído.</p>
        ) : (
          <>
            <ul className="rule-t mt-3">
              {found.map((p) => (
                <li key={p.id} className="rule-b flex gap-3 py-3">
                  <input
                    type="checkbox"
                    id={`sug-${p.id}`}
                    className="mt-1.5 size-4 flex-none accent-ink"
                    checked={picked.has(p.id)}
                    onChange={(e) => {
                      const next = new Set(picked)
                      if (e.target.checked) next.add(p.id)
                      else next.delete(p.id)
                      setPicked(next)
                    }}
                  />
                  <label htmlFor={`sug-${p.id}`} className="min-w-0 flex-1 cursor-pointer">
                    <span className="read block text-[1.02rem] leading-snug font-[560]">{p.title}</span>
                    <span className="hint mt-0.5 block">
                      {paperMeta(p)} · afinidad {p.similarity.toFixed(2).replace('.', ',')}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <button className="btn btn-primary mt-3" disabled={!picked.size || adding} onClick={() => onAdd([...picked])}>
              {adding && <Spinner />}
              Añadir {picked.size || ''} y reanalizar
            </button>
          </>
        ))}
    </section>
  )
}

// --- cómo se ha hecho ----------------------------------------------------------------------

export function HowDone({ run, result }: { run: Run; result: RunResult }) {
  const s = result.searched
  const secs = run.finished_at ? Math.round(run.finished_at - run.created_at) : null
  return (
    <details className="rule-t pt-3 text-[0.9rem] text-ink-2">
      <summary className="link cursor-pointer text-ink">Cómo se ha hecho este análisis</summary>
      <dl className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-[11rem_minmax(0,1fr)]">
        <dt className="font-medium text-ink">Pregunta buscada</dt>
        <dd className="read">{result.plan.english_question}</dd>
        <dt className="font-medium text-ink">Consultas</dt>
        <dd>{result.plan.queries.join(' · ')}</dd>
        {s && (
          <>
            <dt className="font-medium text-ink">Candidatos</dt>
            <dd className="tabular-nums">
              OpenAlex {s.openalex} · arXiv {s.arxiv}
              {!!s.crossref && ` · Crossref ${s.crossref}`}
              {s.semantic_scholar > 0 && ` · Semantic Scholar ${s.semantic_scholar}`} · tu biblioteca {s.library}
              {s.notes.length > 0 && <span className="mt-0.5 block text-warn">{s.notes.join(' ')}</span>}
            </dd>
          </>
        )}
        <dt className="font-medium text-ink">Citas</dt>
        <dd>
          {Object.keys(result.evidence).length} comprobadas letra a letra contra el texto
          {result.discarded_quotes > 0 && `; ${result.discarded_quotes} descartadas por no aparecer tal cual`}
          {result.dropped_sentences > 0 && `; ${result.dropped_sentences} frases quitadas porque sus citas no las sostenían`}.
          {result.read_errors > 0 && ` ${result.read_errors} papers no se pudieron leer.`}
        </dd>
        {run.stats && (
          <>
            <dt className="font-medium text-ink">Llamadas a Claude</dt>
            <dd className="tabular-nums">
              {run.stats.calls_new} nuevas · {run.stats.calls_reused} reutilizadas{secs != null && ` · ${secs} s`}
            </dd>
          </>
        )}
      </dl>
    </details>
  )
}
