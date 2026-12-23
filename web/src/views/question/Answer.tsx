// La respuesta como página de lectura: cada frase a la izquierda y, en el margen, las frases
// literales de los papers que la sostienen. En pantallas estrechas las notas bajan bajo su frase.
import { AlertTriangle } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useSource } from '../../components/source'
import { SourceTag, Spinner, STANCE } from '../../components/ui'
import type { Consensus, Diff, Evidence, Paper, RunResult } from '../../lib/api'

type Papers = Record<string, Paper>

function Note({
  n,
  ev,
  paper,
  lit,
  onLit,
}: {
  n: number
  ev: Evidence
  paper: Paper
  lit: boolean
  onLit: (on: boolean) => void
}) {
  const open = useSource()
  return (
    <button
      className="note"
      data-lit={lit ? '' : undefined}
      onMouseEnter={() => onLit(true)}
      onMouseLeave={() => onLit(false)}
      onFocus={() => onLit(true)}
      onBlur={() => onLit(false)}
      onClick={() => open({ paper, quote: ev, claim: ev.claim })}
      aria-label={`Cita ${n}, ${paper.label}, ${ev.source === 'fulltext' ? `texto completo, página ${ev.page}` : 'solo el resumen'}. Ver en el texto.`}
    >
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8rem]">
        <span className="font-semibold tabular-nums">{n}</span>
        <span className="font-medium">{paper.label}</span>
        <SourceTag source={ev.source} page={ev.page} short />
      </span>
      <span className="read mt-1.5 line-clamp-4 block text-[0.94rem] leading-[1.45] text-ink">
        <span className="mark mark-soft">{ev.quote}</span>
      </span>
    </button>
  )
}

export function Answer({ result, papers, diff }: { result: RunResult; papers: Papers; diff: Diff | null }) {
  const open = useSource()
  const [lit, setLit] = useState<string | null>(null)

  // Las citas se numeran por orden de aparición, como las notas de un libro.
  const order = useMemo(() => {
    const m = new Map<string, number>()
    for (const s of result.answer) for (const e of s.evidence) if (!m.has(e) && result.evidence[e]) m.set(e, m.size + 1)
    return m
  }, [result])

  const changes = new Map((diff?.sentences ?? []).map((s) => [s.index, s]))

  if (!result.answer.length)
    return (
      <p className="read rule-t rule-b py-6 text-[1.15rem]">
        No he encontrado en estos papers ninguna frase que conteste la pregunta. Prueba a reformularla o a subir los textos completos que faltan.
      </p>
    )

  return (
    <ol className="rule-t">
      {result.answer.map((s, i) => {
        const cites = s.evidence.filter((e) => order.has(e))
        const change = changes.get(i)
        return (
          <li key={i} className="rule-b rise grid gap-x-10 gap-y-3 py-5 xl:grid-cols-[minmax(0,1fr)_21.5rem]" style={{ animationDelay: `${Math.min(i, 8) * 40}ms` }}>
            <div className="min-w-0">
              <p className="read max-w-[66ch] text-[1.2rem] leading-[1.52]">
                {s.text}
                {cites.map((e) => {
                  const ev = result.evidence[e]
                  const paper = papers[String(ev.paper_id)]
                  return (
                    <button
                      key={e}
                      className="cite tabular-nums"
                      data-lit={lit === e ? '' : undefined}
                      onMouseEnter={() => setLit(e)}
                      onMouseLeave={() => setLit(null)}
                      onClick={() => paper && open({ paper, quote: ev, claim: ev.claim })}
                      aria-label={`Ver la cita ${order.get(e)}`}
                    >
                      {order.get(e)}
                    </button>
                  )
                })}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2 empty:hidden">
                {change?.status === 'new' && <span className="tag">Frase nueva</span>}
                {change?.status === 'changed' && <span className="tag">Frase cambiada</span>}
                {s.support === 'checking' && (
                  <span className="hint flex items-center gap-1.5" role="status">
                    <Spinner className="size-3.5" /> Comprobando que las citas la sostienen
                  </span>
                )}
                {s.support === 'unchecked' && <span className="tag">Sin comprobar</span>}
                {s.support === 'partial' && (
                  <span className="flex items-start gap-1.5 text-[0.86rem] text-warn">
                    <AlertTriangle className="mt-0.5 size-3.5 flex-none" aria-hidden />
                    <span>
                      <strong className="font-semibold">Se sostiene solo en parte.</strong> {s.support_note}
                    </span>
                  </span>
                )}
              </div>
              {change?.status === 'changed' && change.before && (
                <p className="read mt-2 max-w-[66ch] text-[0.95rem] text-ink-3">
                  <span className="font-talk text-[0.8rem] font-medium">Antes: </span>
                  <span className="line-through decoration-rule-strong">{change.before}</span>
                </p>
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-2.5 xl:pt-1">
              {cites.map((e) => {
                const ev = result.evidence[e]
                const paper = papers[String(ev.paper_id)]
                if (!paper) return null
                return <Note key={e} n={order.get(e)!} ev={ev} paper={paper} lit={lit === e} onLit={(on) => setLit(on ? e : null)} />
              })}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

const VERDICT: Record<Consensus['verdict'], string> = {
  yes: 'La mayoría de los estudios dice que sí',
  no: 'La mayoría de los estudios dice que no',
  mixed: 'Los estudios no se ponen de acuerdo',
  insufficient: 'Todavía hay pocos estudios con una postura clara',
}

const KEYS = ['yes', 'mixed', 'no', 'unclear'] as const

/** El recuento de posturas, con la palabra al lado de cada color. */
export function ConsensusBar({ c, compact = false }: { c: Consensus; compact?: boolean }) {
  const decided = c.weighted.yes + c.weighted.mixed + c.weighted.no
  const pct = (k: 'yes' | 'mixed' | 'no') => Math.round((c.weighted[k] / decided) * 100)
  const summary = KEYS.map((k) => `${STANCE[k].label}: ${c.counts[k]}`).join(', ')
  return (
    <figure className={compact ? '' : 'mt-5'}>
      {!compact && <p className="mb-2 text-[0.95rem] font-semibold">{VERDICT[c.verdict]}</p>}
      <div className="flex h-2.5 gap-[2px]" role="img" aria-label={summary}>
        {KEYS.map((k) => c.counts[k] > 0 && <span key={k} style={{ flexGrow: c.counts[k], background: STANCE[k].color }} />)}
      </div>
      <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[0.86rem]">
        {KEYS.map((k) => (
          <div key={k} className={`flex items-center gap-1.5 ${c.counts[k] ? '' : 'text-ink-3'}`}>
            <span className="size-2.5 flex-none" style={{ background: STANCE[k].color }} aria-hidden />
            <dt>{STANCE[k].label}</dt>
            <dd className="font-semibold tabular-nums">{c.counts[k]}</dd>
          </div>
        ))}
      </dl>
      {!compact && (
        <figcaption className="hint mt-2 max-w-[70ch]">
          {c.n} {c.n === 1 ? 'estudio' : 'estudios'} con una postura citada; {c.fulltext} {c.fulltext === 1 ? 'leído' : 'leídos'} a texto
          completo y {c.n - c.fulltext} solo por el resumen.
          {decided > 0 &&
            [c.counts.yes, c.counts.no, c.counts.mixed].filter(Boolean).length > 1 &&
            ` Si cada estudio pesa según su calidad: sí ${pct('yes')} %, depende ${pct('mixed')} %, no ${pct('no')} %.`}
        </figcaption>
      )}
    </figure>
  )
}
