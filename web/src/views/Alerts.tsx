import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { errorText, GetFulltext, PaperLine } from '../components/paper'
import { Empty, Loading, Notice, PageHeader, Spinner, Tip } from '../components/ui'
import { api, when, type Alert } from '../lib/api'

export default function Alerts() {
  const qc = useQueryClient()
  const alerts = useQuery({ queryKey: ['alerts'], queryFn: api.alerts })
  const [text, setText] = useState('')
  const store = (list: Alert[]) => {
    qc.setQueryData(['alerts'], list)
    void qc.invalidateQueries({ queryKey: ['status'] })
  }
  const create = useMutation({
    mutationFn: () => api.createAlert(text.trim()),
    onSuccess: (list) => {
      store(list)
      setText('')
    },
    onError: (e) => toast.error(errorText(e)),
  })
  const list = alerts.data ?? []

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Alertas" sub="Dime un tema y te aviso de los papers nuevos que encajen. Se comprueban una vez al día, mientras PERFACT esté abierto." />
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (text.trim().length >= 3) create.mutate()
        }}
      >
        <input className="field read text-[1.05rem]" aria-label="Tema de la alerta" placeholder="Por ejemplo: diffusion policy for manipulation" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn btn-primary" disabled={text.trim().length < 3 || create.isPending}>
          {create.isPending ? <Spinner /> : <Plus />}
          Crear alerta
        </button>
      </form>
      {create.isPending && (
        <p className="hint mt-2" role="status">
          Buscando lo publicado en los últimos meses…
        </p>
      )}

      <div className="mt-8">
        {alerts.isPending ? (
          <Loading />
        ) : alerts.isError ? (
          <Notice tone="error" action={<button className="btn btn-sm" onClick={() => void alerts.refetch()}>Reintentar</button>}>
            {errorText(alerts.error)}
          </Notice>
        ) : list.length === 0 ? (
          <Empty title="No sigues ningún tema todavía.">Crea una alerta arriba, o desde Buscar con «Avisarme de lo nuevo».</Empty>
        ) : (
          <div className="flex flex-col gap-10">
            {list.map((a) => (
              <AlertBlock key={a.id} alert={a} store={store} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function AlertBlock({ alert: a, store }: { alert: Alert; store: (list: Alert[]) => void }) {
  const [all, setAll] = useState(false)
  const onError = (e: unknown) => toast.error(errorText(e))
  const check = useMutation({
    mutationFn: () => api.checkAlert(a.id),
    onSuccess: (r) => {
      store(r.alerts)
      toast(r.new ? `${r.new} ${r.new === 1 ? 'paper nuevo' : 'papers nuevos'}.` : 'Nada nuevo desde la última vez.')
    },
    onError,
  })
  const seen = useMutation({ mutationFn: () => api.seenAlert(a.id), onSuccess: store, onError })
  const remove = useMutation({ mutationFn: () => api.deleteAlert(a.id), onSuccess: store, onError })
  const hits = all ? a.hits : a.hits.slice(0, 8)

  return (
    <section aria-label={`Alerta: ${a.query}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-rule-strong pb-2">
        <div className="min-w-0">
          <h2 className="read text-[1.3rem] leading-snug font-[560]">{a.query}</h2>
          <p className="hint mt-0.5">
            {a.last_checked ? `Comprobada ${when(a.last_checked)}` : 'Sin comprobar todavía'}
            {a.unseen > 0 && ` · ${a.unseen} sin ver`}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button className="btn btn-sm" disabled={check.isPending} onClick={() => check.mutate()}>
            {check.isPending ? <Spinner /> : <RefreshCw />}
            Comprobar ahora
          </button>
          {a.unseen > 0 && (
            <button className="btn btn-sm" disabled={seen.isPending} onClick={() => seen.mutate()}>
              <Check />
              Vistas
            </button>
          )}
          <Tip label="Borrar la alerta">
            <button className="btn btn-ghost btn-icon btn-sm" aria-label={`Borrar la alerta ${a.query}`} disabled={remove.isPending} onClick={() => remove.mutate()}>
              <Trash2 />
            </button>
          </Tip>
        </div>
      </div>
      {a.last_error && (
        <div className="mt-3">
          <Notice tone="warn">La última comprobación falló: {a.last_error}</Notice>
        </div>
      )}
      {a.hits.length === 0 ? (
        <p className="hint py-4">Todavía no hay papers que encajen.</p>
      ) : (
        <>
          {hits.map((p) => (
            <PaperLine key={p.id} paper={p} showAbstract actions={<GetFulltext paper={p} />}>
              <p className="hint mt-1.5 flex flex-wrap items-center gap-2">
                {!p.seen && <span className="tag text-ink">Nuevo</span>}
                {p.published && <span>Publicado el {new Date(p.published).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' })}</span>}
              </p>
            </PaperLine>
          ))}
          {a.hits.length > 8 && (
            <button className="link mt-3 text-[0.9rem]" onClick={() => setAll(!all)}>
              {all ? 'Ver menos' : `Ver los ${a.hits.length - 8} restantes`}
            </button>
          )}
        </>
      )}
    </section>
  )
}
