import { useMutation, useQuery } from '@tanstack/react-query'
import { Bell, MessageCircleQuestion, Search as SearchIcon } from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { errorText, GetFulltext, PaperLine } from '../components/paper'
import { Pick, SelectionBar, useSelection } from '../components/selection'
import { Notice, PageHeader, Spinner } from '../components/ui'
import { api } from '../lib/api'

const EXAMPLES = ['diffusion policy manipulation', 'sim-to-real transfer legged locomotion', 'visual SLAM dynamic environments']

export default function Search() {
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const [text, setText] = useState(q)
  const sel = useSelection()
  const search = useQuery({ queryKey: ['search', q], queryFn: () => api.search(q), enabled: !!q, staleTime: Infinity })
  const alert = useMutation({
    mutationFn: () => api.createAlert(q),
    onSuccess: () => toast.success('Alerta creada. La verás en Alertas.'),
    onError: (e) => toast.error(errorText(e)),
  })
  const go = (value: string) => {
    sel.clear()
    setText(value)
    setParams(value.trim() ? { q: value.trim() } : {})
  }
  const r = search.data

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Buscar papers" sub="Busca por significado en OpenAlex, arXiv, Crossref y tu biblioteca. Escribe un tema o una pregunta, en español o en inglés." />
      <form
        className="flex gap-2"
        role="search"
        onSubmit={(e) => {
          e.preventDefault()
          go(text)
        }}
      >
        <input className="field read text-[1.08rem]" aria-label="Qué buscar" placeholder="Por ejemplo: control de fuerza en manipuladores colaborativos" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn btn-primary" disabled={!text.trim() || search.isFetching}>
          {search.isFetching ? <Spinner /> : <SearchIcon />}
          Buscar
        </button>
      </form>

      {!q && (
        <div className="mt-8">
          <p className="label">Para probar</p>
          <ul className="rule-t">
            {EXAMPLES.map((x) => (
              <li key={x} className="rule-b">
                <button className="read w-full py-2.5 text-left text-[1.05rem] hover:bg-wash" onClick={() => go(x)}>
                  {x}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {q && search.isPending && (
        <p className="hint mt-6 flex items-center gap-2" role="status">
          <Spinner /> Buscando en OpenAlex, arXiv y Crossref… Tarda unos segundos.
        </p>
      )}
      {search.isError && (
        <div className="mt-6">
          <Notice tone="error" action={<button className="btn btn-sm" onClick={() => void search.refetch()}>Reintentar</button>}>
            {errorText(search.error)}
          </Notice>
        </div>
      )}

      {r && (
        <>
          <div className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <p className="hint tabular-nums">
              {r.results.length} {r.results.length === 1 ? 'resultado' : 'resultados'} · OpenAlex {r.report.openalex} · arXiv {r.report.arxiv} · tu biblioteca {r.report.library}
            </p>
            <div className="flex flex-wrap gap-2">
              <Link className="btn btn-sm" to={`/preguntar?q=${encodeURIComponent(q)}`}>
                <MessageCircleQuestion />
                Preguntar esto
              </Link>
              <button className="btn btn-sm" disabled={alert.isPending} onClick={() => alert.mutate()}>
                <Bell />
                Avisarme de lo nuevo
              </button>
            </div>
          </div>
          {r.report.notes.length > 0 && <p className="mt-1 text-[0.86rem] text-warn">{r.report.notes.join(' ')}</p>}
          <details className="hint mt-1">
            <summary className="link cursor-pointer">Qué he buscado exactamente</summary>
            <p className="mt-1">
              <span className="read text-ink">{r.plan.english_question}</span> · {r.plan.queries.join(' · ')}
            </p>
          </details>

          {r.results.length === 0 ? (
            <p className="read rule-t rule-b mt-4 py-6 text-[1.1rem]">Nada que encaje. Prueba con otras palabras o en inglés.</p>
          ) : (
            <div className="rule-t mt-4">
              {r.results.map((p) => (
                <PaperLine key={p.id} paper={p} showAbstract lead={<Pick paper={p} sel={sel} />} actions={<GetFulltext paper={p} />}>
                  <div className="mt-2 flex items-center gap-2" title="Cuánto se parece a lo que buscas, de 0 a 1">
                    <span className="hint tabular-nums">afinidad {p.similarity.toFixed(2).replace('.', ',')}</span>
                    <span className="h-px w-24 bg-rule" aria-hidden>
                      <span className="block h-px bg-ink" style={{ width: `${Math.max(0, Math.min(1, p.similarity)) * 100}%` }} />
                    </span>
                  </div>
                </PaperLine>
              ))}
            </div>
          )}
          <SelectionBar sel={sel} tableName={q} />
        </>
      )}
    </div>
  )
}
