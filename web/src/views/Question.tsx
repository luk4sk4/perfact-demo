import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, RefreshCw } from 'lucide-react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { errorText } from '../components/paper'
import { Loading, Notice, Spinner } from '../components/ui'
import { api, when } from '../lib/api'
import { SendAnswer } from '../write/SendAnswer'
import { Answer, ConsensusBar } from './question/Answer'
import { Collect } from './question/Collect'
import { DiffBlock, Gaps, HowDone, Mine, Progress, Sources, Suggestions } from './question/Sections'

export default function Question() {
  const id = Number(useParams().id)
  const [params, setParams] = useSearchParams()
  const runParam = Number(params.get('run')) || undefined
  const qc = useQueryClient()

  const query = useQuery({
    queryKey: ['question', id, runParam ?? 'last'],
    queryFn: () => api.question(id, runParam),
    refetchInterval: (q) => (q.state.data?.run?.status === 'running' ? 1500 : false),
  })

  const reanalyze = useMutation({
    mutationFn: (add: number[]) => api.reanalyze(id, add),
    onSuccess: async () => {
      setParams({}, { replace: true })
      await qc.invalidateQueries({ queryKey: ['question', id] })
      window.scrollTo({ top: 0 })
    },
    onError: (e) => toast.error(errorText(e)),
  })

  if (query.isPending) return <Loading />
  if (query.isError)
    return (
      <Notice
        tone="error"
        action={
          <Link to="/preguntar" className="btn btn-sm">
            Volver a Preguntar
          </Link>
        }
      >
        {errorText(query.error)}
      </Notice>
    )

  const q = query.data
  const run = q.run
  const result = run?.result ?? null
  const papers = run?.papers ?? {}
  const running = run?.status === 'running'
  const last = q.runs[q.runs.length - 1]
  const viewingOld = !!run && !!last && run.id !== last.id
  const staleLabels = q.stale.map((pid) => papers[String(pid)]?.label).filter(Boolean)

  return (
    <div className="mx-auto max-w-[76rem]">
      <Link to="/preguntar" className="hint inline-flex items-center gap-1 hover:text-ink">
        <ArrowLeft className="size-3.5" aria-hidden /> Preguntas
      </Link>

      <header className="mt-3">
        <h1 className="read max-w-[30ch] text-[clamp(1.6rem,3.6vw,2.3rem)] leading-[1.15] font-[560] tracking-tight sm:max-w-[38ch]">{q.text}</h1>
        <div className="hint mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span>{when(run?.created_at ?? q.created_at)}</span>
          {result && <span>{result.sources.length} papers leídos</span>}
          {q.runs.length > 1 && (
            <label className="flex items-center gap-1.5">
              <span>Análisis</span>
              <select
                className="field min-h-8 w-auto py-0.5 text-[0.84rem]"
                value={run?.id}
                onChange={(e) => {
                  const rid = Number(e.target.value)
                  setParams(rid === last.id ? {} : { run: String(rid) }, { replace: true })
                }}
              >
                {q.runs.map((r, i) => (
                  <option key={r.id} value={r.id}>
                    {i + 1} de {q.runs.length} · {when(r.created_at)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </header>

      <div className="mt-6 flex flex-col gap-10">
        {viewingOld && (
          <Notice
            action={
              <button className="btn btn-sm" onClick={() => setParams({}, { replace: true })}>
                Ver el último
              </button>
            }
          >
            Estás viendo un análisis anterior.
          </Notice>
        )}

        {running && run && <Progress run={run} collect={!!q.collect} />}

        {run?.status === 'collecting' && !viewingOld && <Collect questionId={q.id} run={run} />}

        {run?.status === 'error' && (
          <Notice
            tone="error"
            action={
              <button className="btn btn-sm" disabled={reanalyze.isPending} onClick={() => reanalyze.mutate([])}>
                {reanalyze.isPending ? <Spinner /> : <RefreshCw />}
                Reintentar
              </button>
            }
          >
            <strong className="font-semibold">El análisis no ha terminado.</strong> {run.error ?? 'Ha fallado sin dar un motivo.'} Lo ya leído está
            guardado: reintentar no lo repite.
          </Notice>
        )}

        {!running && !viewingOld && q.stale.length > 0 && (
          <Notice
            tone="warn"
            action={
              <button className="btn btn-primary btn-sm" disabled={reanalyze.isPending} onClick={() => reanalyze.mutate([])}>
                {reanalyze.isPending ? <Spinner /> : <RefreshCw />}
                Reanalizar solo lo nuevo
              </button>
            }
          >
            <strong className="font-semibold">
              {q.stale.length === 1 ? 'Hay texto nuevo de un paper' : `Hay texto nuevo de ${q.stale.length} papers`}
            </strong>
            {staleLabels.length > 0 && ` (${staleLabels.join(', ')})`}. Esta respuesta todavía no lo ha leído.
          </Notice>
        )}

        {run?.diff && result && !running && <DiffBlock run={run} result={result} papers={papers} />}

        {result && (
          <>
            <section aria-label="Respuesta">
              <p className="read max-w-[60ch] text-[clamp(1.25rem,2.4vw,1.55rem)] leading-[1.35] font-[520]">{result.short}</p>
              {result.consensus && <ConsensusBar c={result.consensus} />}
              <div className="mt-7">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <h2 className="text-[1.05rem] font-semibold">Respuesta, frase a frase</h2>
                  {result.answer.length > 0 && !running && <SendAnswer result={result} />}
                </div>
                <Answer result={result} papers={papers} diff={viewingOld || running ? null : run!.diff} />
                <p className="hint mt-2">Junto a cada frase, lo que dice literalmente el paper. Pulsa una cita para verla en su página.</p>
              </div>
            </section>

            {!running && (
              <>
                <Mine result={result} papers={papers} />
                <Gaps result={result} papers={papers} />
                <Sources result={result} papers={papers} />
                {!viewingOld && (
                  <Suggestions
                    questionId={q.id}
                    result={result}
                    papers={papers}
                    adding={reanalyze.isPending}
                    onAdd={(ids) => reanalyze.mutate(ids)}
                  />
                )}
                <HowDone run={run!} result={result} />
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
