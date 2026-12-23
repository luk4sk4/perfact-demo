// Reunir los papers antes de analizar: PERFACT ya buscó y enseña lo que quiere leer, con sus DOI.
// Tú consigues los PDF que puedas, añades o quitas papers y pulsas «Hecho, analizar».
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Download, LockOpen, Plus, Send, X } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { CopyIds, errorText, GetFulltext, PaperId, paperMeta, UploadButton, useIngest } from '../../components/paper'
import { SourceTag, Spinner, Tip } from '../../components/ui'
import { api, type Paper, type Run } from '../../lib/api'
import { H2, mineLabel } from './Sections'

function plural(n: number, one: string, many: string) {
  return n === 1 ? `un paper ${one}` : `${n} ${many}`
}

export function Collect({ questionId, run }: { questionId: number; run: Run }) {
  const qc = useQueryClient()
  const ingest = useIngest()
  const [dragging, setDragging] = useState(false)
  const [identifier, setIdentifier] = useState('')
  const [progress, setProgress] = useState<[number, number] | null>(null)

  const scores = run.collect?.scores ?? {}
  const mine = run.collect?.mine ?? {}
  const list = (run.collect?.paper_ids ?? []).map((id) => run.papers[String(id)]).filter((p): p is Paper => !!p)
  const ids = list.map((p) => p.id)
  const full = list.filter((p) => p.fulltext).length
  const blind = list.filter((p) => !p.fulltext && !p.abstract).length
  const abstract = list.length - full - blind
  // Con PDF abierto conocido o, al menos, un DOI por el que buscarlo.
  const open = list.filter((p) => !p.fulltext && (p.links.open_pdf || p.doi))
  const known = open.filter((p) => p.links.open_pdf).length
  const refresh = () => qc.invalidateQueries({ queryKey: ['question', questionId] })

  const add = useMutation({
    mutationFn: () => api.questionAddPaper(questionId, { identifier: identifier.trim() }),
    onSuccess: (p) => {
      if (p.added_to_question) toast.success(`Añadido a la lista: ${p.title}`)
      else toast(`Ya estaba en la lista: ${p.title}`)
      setIdentifier('')
      void refresh()
    },
    onError: (e) => toast.error(errorText(e)),
  })
  const remove = useMutation({
    mutationFn: (paperId: number) => api.questionRemovePaper(questionId, paperId),
    onSuccess: () => void refresh(),
    onError: (e) => toast.error(errorText(e)),
  })
  const send = useMutation({
    mutationFn: () => api.zoteroSend(ids),
    onSuccess: (r) => toast.success(`${r.sent} enviados a Zotero.`),
    onError: (e) => toast.error(errorText(e)),
  })
  const start = useMutation({
    mutationFn: () => api.start(questionId),
    onSuccess: async () => {
      await qc.invalidateQueries()
      window.scrollTo({ top: 0 })
    },
    onError: (e) => toast.error(errorText(e)),
  })

  // De uno en uno, como en «PDF que faltan»: cada PDF se descarga y se indexa antes del siguiente.
  async function fetchAll() {
    for (let i = 0; i < open.length; i++) {
      setProgress([i + 1, open.length])
      await ingest.fetchOpen(open[i].id)
    }
    setProgress(null)
  }

  return (
    <section
      aria-labelledby="reunir"
      className={dragging ? 'outline-2 outline-offset-8 outline-ink outline-dashed' : ''}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          setDragging(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        const files = [...e.dataTransfer.files].filter((f) => f.name.toLowerCase().endsWith('.pdf'))
        if (files.length) void ingest.upload(files, undefined, questionId)
        else toast.error('Solo puedo leer archivos PDF.')
      }}
    >
      <H2
        id="reunir"
        sub="Aún no he leído ninguno. Van ordenados por parecido con tu pregunta: cuánto aporta cada uno a la respuesta solo lo sé después de leerlos. Consigue los PDF que puedas, añade o quita papers y pulsa «Hecho». Los que no traigas los leo por el resumen."
      >
        {list.length === 1 ? 'El paper que quiero leer' : `Los ${list.length} papers que quiero leer`}
      </H2>

      <div className="flex flex-wrap gap-2">
        <CopyIds papers={list} />
        {open.length > 0 && (
          <button className="btn btn-sm" disabled={!!progress || ingest.busy} onClick={() => void fetchAll()}>
            {progress ? <Spinner /> : <LockOpen />}
            {progress
              ? `Trayendo ${progress[0]} de ${progress[1]}`
              : known === open.length
                ? open.length === 1
                  ? 'Traer el que está en abierto'
                  : `Traer los ${open.length} en abierto`
                : 'Buscar los PDF abiertos'}
          </button>
        )}
        <UploadButton multiple questionId={questionId} label="Subir PDF" />
        {ids.length > 0 && (
          <>
            <a className="btn btn-sm" href={api.exportUrl(ids, 'ris')} download>
              <Download />
              RIS
            </a>
            <button className="btn btn-sm" disabled={send.isPending} onClick={() => send.mutate()}>
              {send.isPending ? <Spinner /> : <Send />}
              Enviar a Zotero
            </button>
          </>
        )}
      </div>
      <p className="hint mt-2">Arrastra aquí los PDF: reconozco de qué paper es cada uno, y si no está en la lista, lo añado.</p>
      {ingest.busy && !progress && (
        <p className="hint mt-2 flex items-center gap-2" role="status">
          <Spinner /> Leyendo los PDF…
        </p>
      )}

      <ol className="rule-t mt-4">
        {list.map((p, i) => (
          <li
            key={p.id}
            className="rule-b grid grid-cols-[1.6rem_minmax(0,1fr)_auto] gap-x-2 py-4 sm:grid-cols-[2rem_minmax(0,1fr)_auto] sm:gap-x-4"
          >
            <span className="read pt-0.5 text-[1.15rem] font-[560] text-ink-3 tabular-nums">{i + 1}</span>
            <div className="min-w-0">
              <h3 className="read text-[1.08rem] leading-snug font-[560]">
                <Link to={`/paper/${p.id}`} className="hover:underline hover:decoration-rule-strong hover:underline-offset-3">
                  {p.title}
                </Link>
              </h3>
              <p className="hint mt-0.5">{paperMeta(p)}</p>
              <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <SourceTag source={p.fulltext ? 'fulltext' : 'abstract'} />
                {mine[String(p.id)] ? (
                  <span className="tag">{mineLabel(mine[String(p.id)])}</span>
                ) : (
                  scores[String(p.id)] == null && <span className="tag">Añadido por ti</span>
                )}
                {!p.fulltext && !p.abstract && <span className="hint text-warn">Sin abstract: solo lo leo si traes el PDF.</span>}
              </div>
              <div className="mt-1.5">
                <PaperId paper={p} />
              </div>
              {!p.fulltext && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <GetFulltext paper={p} showId={false} />
                </div>
              )}
            </div>
            <Tip label="Quitar de la lista">
              <button
                className="btn btn-ghost btn-icon btn-sm text-ink-3"
                aria-label={`Quitar de la lista: ${p.title}`}
                disabled={remove.isPending && remove.variables === p.id}
                onClick={() => remove.mutate(p.id)}
              >
                <X />
              </button>
            </Tip>
          </li>
        ))}
      </ol>

      <form
        className="mt-4 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (identifier.trim().length >= 4 && !add.isPending) add.mutate()
        }}
      >
        <label htmlFor="anadir" className="text-[0.92rem] font-medium">
          Añadir un paper tuyo
        </label>
        <input
          id="anadir"
          className="field max-w-sm min-w-0 flex-1 basis-56"
          placeholder="DOI, arXiv o URL"
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
        />
        <button className="btn" disabled={identifier.trim().length < 4 || add.isPending}>
          {add.isPending ? <Spinner /> : <Plus />}
          Añadir
        </button>
      </form>

      <div className="sticky bottom-[calc(3.5rem+1px+env(safe-area-inset-bottom))] z-10 mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-rule-strong bg-paper py-3 lg:bottom-0">
        <p className="text-[0.92rem]">
          {list.length === 0
            ? 'La lista está vacía: añade algún paper.'
            : [
                full && plural(full, 'a texto completo', 'a texto completo'),
                abstract && plural(abstract, 'solo por el abstract', 'solo por el abstract'),
                blind && plural(blind, 'sin texto, que no podré leer', 'sin texto, que no podré leer'),
              ]
                .filter(Boolean)
                .join(', ')
                .replace(/^./, (c) => c.toUpperCase()) + '.'}
        </p>
        <button className="btn btn-primary" disabled={!list.length || start.isPending || ingest.busy} onClick={() => start.mutate()}>
          {start.isPending ? <Spinner /> : null}
          Hecho, analizar
          {!start.isPending && <ArrowRight />}
        </button>
      </div>
    </section>
  )
}
