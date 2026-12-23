import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { errorText, GetFulltext, PaperLine, UploadButton, useIngest } from '../components/paper'
import { Pick, SelectionBar, useSelection, ZOTERO_HELP } from '../components/selection'
import { Dialog, Empty, Loading, Notice, PageHeader, Spinner } from '../components/ui'
import { api } from '../lib/api'

type Filter = 'all' | 'full' | 'abstract'
const SORTS = {
  added: 'Añadidos hace poco',
  year: 'Más recientes',
  cited: 'Más citados',
  title: 'Por título',
}
type Sort = keyof typeof SORTS

export default function Library() {
  const qc = useQueryClient()
  const papers = useQuery({ queryKey: ['papers', 'library'], queryFn: () => api.papers('library') })
  const zotero = useQuery({ queryKey: ['zotero'], queryFn: api.zoteroStatus, staleTime: 30_000 })
  const ingest = useIngest()
  const sel = useSelection()
  const [text, setText] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [sort, setSort] = useState<Sort>('added')
  const [dragging, setDragging] = useState(false)
  const [adding, setAdding] = useState(false)
  const [identifier, setIdentifier] = useState('')
  const [zoteroHelp, setZoteroHelp] = useState(false)

  const add = useMutation({
    mutationFn: () => api.addPaper(identifier.trim()),
    onSuccess: (p) => {
      toast.success(`Añadido: ${p.title}`)
      setAdding(false)
      setIdentifier('')
      void qc.invalidateQueries()
    },
    onError: (e) => toast.error(errorText(e)),
  })
  const sync = useMutation({
    mutationFn: api.zoteroSync,
    onSuccess: (r) => {
      const again = r.reanalysis.length
      toast.success(`Zotero: ${r.added.length} PDF nuevos de ${r.found} encontrados.`, {
        description:
          [
            again && (again === 1 ? 'Reanalizando la pregunta que los usa.' : `Reanalizando las ${again} preguntas que los usan.`),
            r.errors.length && `${r.errors.length} no se pudieron leer.`,
          ]
            .filter(Boolean)
            .join(' ') || undefined,
      })
      void qc.invalidateQueries()
    },
    onError: (e) => toast.error(errorText(e)),
  })

  const all = papers.data ?? []
  const counts = { all: all.length, full: all.filter((p) => p.fulltext).length, abstract: all.filter((p) => !p.fulltext).length }
  const shown = useMemo(() => {
    const needle = text.trim().toLowerCase()
    const found = (papers.data ?? []).filter(
      (p) =>
        (filter === 'all' || (filter === 'full') === p.fulltext) &&
        (!needle || `${p.title} ${p.authors.join(' ')} ${p.year ?? ''} ${p.venue ?? ''}`.toLowerCase().includes(needle)),
    )
    // El servidor ya los da por fecha en que entraron.
    if (sort === 'year') found.sort((a, b) => (b.year ?? 0) - (a.year ?? 0))
    if (sort === 'cited') found.sort((a, b) => (b.citation_count ?? -1) - (a.citation_count ?? -1))
    if (sort === 'title') found.sort((a, b) => a.title.localeCompare(b.title, 'es'))
    return found
  }, [papers.data, text, filter, sort])
  const zoteroReady = zotero.data?.running && zotero.data.local_api

  return (
    <div
      className={`mx-auto max-w-4xl ${dragging ? 'outline-2 outline-offset-8 outline-ink outline-dashed' : ''}`}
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
        if (files.length) void ingest.upload(files)
        else toast.error('Solo puedo leer archivos PDF.')
      }}
    >
      <PageHeader title="Biblioteca" sub="Tus papers. Arrastra aquí los PDF: PERFACT reconoce de qué paper es cada uno y lo empareja.">
        <UploadButton multiple label="Subir PDF" className="btn btn-primary" />
        <button className="btn" onClick={() => setAdding(true)}>
          <Plus />
          Por DOI o arXiv
        </button>
        <button className="btn" disabled={sync.isPending} onClick={() => (zoteroReady ? sync.mutate() : setZoteroHelp(true))}>
          {sync.isPending ? <Spinner /> : <RefreshCw />}
          Sincronizar Zotero
        </button>
      </PageHeader>

      {zoteroHelp && !zoteroReady && (
        <div className="mb-4">
          <Notice tone="warn" action={<button className="btn btn-sm" onClick={() => void zotero.refetch()}>Comprobar otra vez</button>}>
            {zotero.data?.account !== undefined ? (
              zotero.data.problem || 'La clave de zotero.org no deja leer tu biblioteca y sus archivos. Dale esos permisos en zotero.org/settings/keys.'
            ) : (
              <>
                {zotero.data?.running ? 'Zotero está abierto, pero no deja leer su biblioteca. ' : 'No encuentro Zotero abierto. '}
                {ZOTERO_HELP} O usa tu cuenta de zotero.org: pon su clave en Ajustes.
              </>
            )}
          </Notice>
        </div>
      )}
      {ingest.busy && (
        <p className="hint mb-3 flex items-center gap-2" role="status">
          <Spinner /> Leyendo los PDF…
        </p>
      )}

      {papers.isPending ? (
        <Loading />
      ) : papers.isError ? (
        <Notice tone="error" action={<button className="btn btn-sm" onClick={() => void papers.refetch()}>Reintentar</button>}>
          {errorText(papers.error)}
        </Notice>
      ) : all.length === 0 ? (
        <Empty title="Tu biblioteca está vacía.">
          Aquí se guardan los papers que citan tus respuestas, los PDF que subas y lo que sincronices desde Zotero. Empieza por{' '}
          <Link to="/preguntar" className="link">
            preguntar algo
          </Link>{' '}
          o arrastra unos PDF a esta página.
        </Empty>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <input className="field max-w-xs" aria-label="Filtrar por título, autor o año" placeholder="Filtrar por título, autor o año" value={text} onChange={(e) => setText(e.target.value)} />
            <select className="field w-auto" aria-label="Ordenar" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              {Object.entries(SORTS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <div className="flex gap-1" role="group" aria-label="Qué texto tengo">
              {(
                [
                  ['all', 'Todos'],
                  ['full', 'Texto completo'],
                  ['abstract', 'Solo el resumen'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  aria-pressed={filter === k}
                  className={`min-h-9 rounded-sm px-2.5 text-[0.86rem] tabular-nums ${filter === k ? 'bg-wash font-semibold text-ink' : 'text-ink-2 hover:text-ink'}`}
                  onClick={() => setFilter(k)}
                >
                  {label} {counts[k]}
                </button>
              ))}
            </div>
          </div>
          <div className="rule-t mt-3">
            {shown.map((p) => (
              <PaperLine key={p.id} paper={p} lead={<Pick paper={p} sel={sel} />} actions={<GetFulltext paper={p} />} />
            ))}
            {shown.length === 0 && <p className="hint py-6">Ningún paper coincide con el filtro.</p>}
          </div>
          <SelectionBar sel={sel} tableName="Tabla de la biblioteca" />
        </>
      )}

      <Dialog open={adding} onOpenChange={setAdding} title="Añadir un paper" description="Pega su DOI, su identificador de arXiv o la dirección de su página.">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (identifier.trim()) add.mutate()
          }}
        >
          <label className="label" htmlFor="identificador">
            DOI, arXiv o URL
          </label>
          <input id="identificador" className="field" autoFocus placeholder="10.1177/02783649241273668 o 2303.04137" value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setAdding(false)}>
              Cancelar
            </button>
            <button className="btn btn-primary" disabled={!identifier.trim() || add.isPending}>
              {add.isPending && <Spinner />}
              Añadir
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  )
}
