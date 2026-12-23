import { useMutation, useQuery } from '@tanstack/react-query'
import { Download, LockOpen, Send } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { errorText, GetFulltext, PaperMenu, paperMeta, useIngest } from '../components/paper'
import { Empty, Loading, Notice, PageHeader, Spinner } from '../components/ui'
import { api } from '../lib/api'

export default function Wanted() {
  const wanted = useQuery({ queryKey: ['wanted'], queryFn: api.wanted })
  const ingest = useIngest()
  const [progress, setProgress] = useState<[number, number] | null>(null)
  const list = wanted.data ?? []
  const ids = list.map((w) => w.paper_id)
  const open = list.filter((w) => w.paper.links.open_pdf)

  const send = useMutation({
    mutationFn: () => api.zoteroSend(ids),
    onSuccess: (r) => toast.success(`${r.sent} enviados a Zotero.`),
    onError: (e) => toast.error(errorText(e)),
  })

  // De uno en uno: cada PDF se descarga, se lee y se indexa antes del siguiente.
  async function fetchAll() {
    for (let i = 0; i < open.length; i++) {
      setProgress([i + 1, open.length])
      await ingest.fetchOpen(open[i].paper_id)
    }
    setProgress(null)
  }

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title="PDF que faltan"
        sub="Papers que tus preguntas usan y de los que solo tengo el resumen. El orden junta cuatro cosas: lo relevante que es para la pregunta, lo que el resumen deja sin decir, cuánto se apoya la respuesta en él y si podría inclinar el recuento."
      >
        {open.length > 0 && (
          <button className="btn btn-primary" disabled={!!progress} onClick={() => void fetchAll()}>
            {progress ? <Spinner /> : <LockOpen />}
            {progress ? `Trayendo ${progress[0]} de ${progress[1]}` : open.length === 1 ? 'Traer el que está en abierto' : `Traer los ${open.length} en abierto`}
          </button>
        )}
        {list.length > 0 && (
          <>
            <button className="btn" disabled={send.isPending} onClick={() => send.mutate()}>
              {send.isPending ? <Spinner /> : <Send />}
              Enviar a Zotero
            </button>
            <a className="btn" href={api.exportUrl(ids, 'ris')} download>
              <Download />
              RIS
            </a>
          </>
        )}
      </PageHeader>

      {wanted.isPending ? (
        <Loading />
      ) : wanted.isError ? (
        <Notice tone="error" action={<button className="btn btn-sm" onClick={() => void wanted.refetch()}>Reintentar</button>}>
          {errorText(wanted.error)}
        </Notice>
      ) : list.length === 0 ? (
        <Empty title="No falta ningún texto completo.">Cuando una respuesta se apoye en un paper del que solo tengo el resumen, aparecerá aquí.</Empty>
      ) : (
        <ol className="rule-t">
          {list.map((w, i) => (
            <li key={w.paper_id} className="rule-b grid grid-cols-[1.6rem_minmax(0,1fr)_auto] gap-x-2 py-4 sm:grid-cols-[2rem_minmax(0,1fr)_6.5rem_auto] sm:gap-x-4">
              <span className="read pt-0.5 text-[1.15rem] font-[560] text-ink-3 tabular-nums">{i + 1}</span>
              <div className="min-w-0">
                <h2 className="read text-[1.1rem] leading-snug font-[560]">
                  <Link to={`/paper/${w.paper.id}`} className="hover:underline hover:decoration-rule-strong hover:underline-offset-3">
                    {w.paper.title}
                  </Link>
                </h2>
                <p className="hint mt-0.5">{paperMeta(w.paper)}</p>
                <ul className="mt-2 flex flex-col gap-1.5 text-[0.92rem]">
                  {w.questions.map((q) => (
                    <li key={q.id}>
                      <Link to={`/pregunta/${q.id}`} className="link read">
                        {q.text}
                      </Link>
                      <span className="block text-ink-2">{q.reason}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <GetFulltext paper={w.paper} />
                </div>
              </div>
              <div className="col-start-2 row-start-2 mt-3 sm:col-start-3 sm:row-start-1 sm:mt-1">
                <p className="flex items-baseline gap-1.5 sm:justify-end">
                  <span className="text-[1.15rem] font-semibold tabular-nums">{Math.round(w.impact)}</span>
                  <span className="hint">de 100</span>
                </p>
                <div className="mt-1 h-[3px] max-w-40 bg-rule sm:ml-auto" aria-hidden>
                  <div className="h-full bg-ink" style={{ width: `${w.impact}%` }} />
                </div>
                <p className="hint mt-1 sm:text-right">cuánto ayudaría</p>
              </div>
              <div className="col-start-3 row-start-1 sm:col-start-4">
                <PaperMenu paper={w.paper} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
