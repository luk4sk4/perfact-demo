// Cómo se muestra un paper en cualquier lista y qué se puede hacer con él.
import { useQueryClient } from '@tanstack/react-query'
import {
  Bookmark,
  BookmarkCheck,
  Building2,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  FileUp,
  LockOpen,
  Send,
  Trash2,
  Waypoints,
} from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { api, ApiError, authorsLine, num, type IngestResult, type Paper } from '../lib/api'
import { Dialog, Menu, SourceTag, Spinner, Tip, type MenuEntry } from './ui'

export function errorText(e: unknown): string {
  return e instanceof ApiError || e instanceof Error ? e.message : 'Algo ha fallado.'
}

const MATCHED: Record<string, string> = {
  given: 'Asignado al paper que elegiste.',
  arxiv: 'Emparejado por su identificador de arXiv.',
  doi: 'Emparejado por su DOI.',
  title: 'Emparejado por el título.',
  online: 'Identificado en OpenAlex.',
  unidentified: 'No lo he reconocido: queda en la biblioteca con el título que trae el PDF.',
  duplicate: 'Ya tenías este PDF: no cambia nada.',
}

/** Subir PDF o traer el abierto, y contar qué ha pasado: con qué se emparejó y qué preguntas se reanalizan.
 *  El reanálisis lo arranca el servidor; aquí solo se refrescan los datos para que la pregunta lo enseñe. */
export function useIngest() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)

  function report(r: IngestResult) {
    if (r.ok === false) {
      toast.error(`${r.file}: ${r.error}`)
      return
    }
    const again = r.reanalysis ?? []
    const affects =
      again.length === 0 ? '' : again.length === 1 ? ' Reanalizando la pregunta que lo usa.' : ` Reanalizando las ${again.length} preguntas que lo usan.`
    const title = r.paper.title.length > 70 ? r.paper.title.slice(0, 68) + '…' : r.paper.title
    const added = r.added_to_question ? ' No estaba en la lista: lo he añadido.' : ''
    if (r.new_fulltext)
      toast.success(`Texto completo: ${title}`, {
        description: (MATCHED[r.matched] ?? '') + added + affects,
        action: again.length === 1 ? { label: 'Ver', onClick: () => navigate(`/pregunta/${again[0].question_id}`) } : undefined,
      })
    else toast(title, { description: MATCHED[r.matched] ?? '' })
  }

  async function run(task: () => Promise<IngestResult[]>) {
    setBusy(true)
    try {
      const results = await task()
      results.forEach(report)
      await qc.invalidateQueries()
      return results
    } catch (e) {
      toast.error(errorText(e))
      return []
    } finally {
      setBusy(false)
    }
  }

  return {
    busy,
    /** `questionId`: una pregunta que reúne sus papers; el PDF de uno que no estaba en su lista entra en ella. */
    upload: (files: File[], paperId?: number, questionId?: number) => run(() => api.upload(files, paperId, questionId)),
    fetchOpen: (paperId: number) => run(async () => [await api.fetchOpen(paperId)]),
  }
}

export function UploadButton({
  paperId,
  questionId,
  label = 'Subir PDF',
  className = 'btn btn-sm',
  multiple = false,
}: {
  paperId?: number
  questionId?: number
  label?: string
  className?: string
  multiple?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const ingest = useIngest()
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        multiple={multiple}
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ''
          if (files.length) void ingest.upload(files, paperId, questionId)
        }}
      />
      <button className={className} disabled={ingest.busy} onClick={() => input.current?.click()}>
        {ingest.busy ? <Spinner /> : <FileUp />}
        {label}
      </button>
    </>
  )
}

/** Con qué buscar un paper por tu cuenta: su DOI; si no tiene, su arXiv o su URL. */
export function paperIdOf(paper: Paper): { kind: string; value: string; href: string } | null {
  if (paper.doi) return { kind: 'DOI', value: paper.doi, href: `https://doi.org/${paper.doi}` }
  if (paper.arxiv_id) return { kind: 'arXiv', value: paper.arxiv_id, href: `https://arxiv.org/abs/${paper.arxiv_id}` }
  if (paper.url) return { kind: 'URL', value: paper.url, href: paper.url }
  return null
}

/** El identificador a la vista, para seleccionarlo o copiarlo y buscar el PDF en otro sitio. */
export function PaperId({ paper }: { paper: Paper }) {
  const text = useRef<HTMLSpanElement>(null)
  const id = paperIdOf(paper)
  if (!id) return null
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 text-[0.84rem]">
      <span className="text-ink-2">{id.kind}</span>
      <span ref={text} className="min-w-0 break-all text-ink select-all">
        {id.value}
      </span>
      <Tip label={`Copiar el ${id.kind}`}>
        <button
          className="btn btn-ghost btn-icon btn-sm"
          aria-label={`Copiar el ${id.kind}`}
          onClick={() => {
            navigator.clipboard.writeText(id.value).then(
              () => toast.success(`${id.kind} copiado.`),
              // Sin permiso para el portapapeles: lo dejo seleccionado para copiarlo con el teclado.
              () => {
                if (text.current) window.getSelection()?.selectAllChildren(text.current)
                toast(`${id.kind} seleccionado: cópialo con Ctrl+C.`)
              },
            )
          }}
        >
          <Copy />
        </button>
      </Tip>
      <Tip label={id.kind === 'URL' ? 'Abrir la URL' : `Abrir en ${new URL(id.href).host}`}>
        <a className="btn btn-ghost btn-icon btn-sm" href={id.href} target="_blank" rel="noreferrer" aria-label={`Abrir el ${id.kind}`}>
          <ExternalLink />
        </a>
      </Tip>
    </span>
  )
}

/** Copia al portapapeles el DOI de cada paper, uno por línea (arXiv o URL si no tiene DOI),
 *  para pegarlos de una vez en el buscador de la biblioteca o en Zotero. */
export function CopyIds({ papers, label = 'Copiar todos los DOI', className = 'btn btn-sm' }: { papers: Paper[]; label?: string; className?: string }) {
  const [manual, setManual] = useState<string | null>(null)
  const ids = papers.map(paperIdOf).filter((i): i is NonNullable<typeof i> => !!i)
  if (!ids.length) return null
  const rest = ids.filter((i) => i.kind !== 'DOI').length
  const none = papers.length - ids.length
  return (
    <>
      <button
        className={className}
        onClick={() => {
          const text = ids.map((i) => i.value).join('\n')
          const description =
            [rest && `${rest} sin DOI van con su arXiv o su URL.`, none && `${none} no ${none === 1 ? 'tiene' : 'tienen'} ningún identificador.`]
              .filter(Boolean)
              .join(' ') || undefined
          navigator.clipboard.writeText(text).then(
            () => toast.success(ids.length === 1 ? 'Un identificador copiado.' : `${ids.length} identificadores copiados, uno por línea.`, { description }),
            // Sin permiso para el portapapeles: los enseño seleccionados para copiarlos con el teclado.
            () => setManual(text),
          )
        }}
      >
        <Copy />
        {label}
      </button>
      <Dialog
        open={manual != null}
        onOpenChange={(open) => !open && setManual(null)}
        title="Cópialos con Ctrl+C"
        description="El navegador no me deja usar el portapapeles. Ya están seleccionados, uno por línea."
      >
        <textarea
          readOnly
          autoFocus
          rows={Math.min(12, ids.length)}
          aria-label="Identificadores, uno por línea"
          className="field w-full resize-y font-mono text-[0.84rem]"
          value={manual ?? ''}
          onFocus={(e) => e.currentTarget.select()}
        />
      </Dialog>
    </>
  )
}

/** Conseguir el texto completo: PDF abierto si lo hay, enlace por el proxy, o subirlo.
 *  Si no hay PDF abierto, enseña el DOI para que lo busques tú. `showId={false}` si ya está a la vista. */
export function GetFulltext({ paper, showId = true }: { paper: Paper; showId?: boolean }) {
  const ingest = useIngest()
  if (paper.fulltext) return null
  return (
    <>
      {showId && !paper.links.open_pdf && <PaperId paper={paper} />}
      {/* Sin PDF conocido pero con DOI, PERFACT pregunta a Unpaywall y Semantic Scholar por una copia abierta. */}
      {(paper.links.open_pdf || paper.doi) && (
        <button className="btn btn-sm" disabled={ingest.busy} onClick={() => void ingest.fetchOpen(paper.id)}>
          {ingest.busy ? <Spinner /> : <LockOpen />}
          {paper.links.open_pdf ? 'Traer PDF abierto' : 'Buscar PDF abierto'}
        </button>
      )}
      {paper.links.proxy && (
        <a className="btn btn-sm" href={paper.links.proxy} target="_blank" rel="noreferrer">
          <Building2 />
          Por la universidad
        </a>
      )}
      <UploadButton paperId={paper.id} />
    </>
  )
}

export function PaperMenu({ paper, extra = [] }: { paper: Paper; extra?: MenuEntry[] }) {
  const qc = useQueryClient()
  const navigate = useNavigate()

  async function act(task: () => Promise<unknown>, done: string) {
    try {
      await task()
      toast.success(done)
      await qc.invalidateQueries()
    } catch (e) {
      toast.error(errorText(e))
    }
  }

  const items: MenuEntry[] = [
    ...extra,
    ...(paper.links.direct ? [{ label: 'Abrir en la editorial', icon: <ExternalLink />, href: paper.links.direct }] : []),
    ...(paper.links.proxy ? [{ label: 'Abrir por la universidad', icon: <Building2 />, href: paper.links.proxy }] : []),
    paper.in_library
      ? {
          label: 'Quitar de la biblioteca',
          icon: <BookmarkCheck />,
          onSelect: () => void act(() => api.savePaper(paper.id, false), 'Quitado de la biblioteca.'),
        }
      : {
          label: 'Guardar en la biblioteca',
          icon: <Bookmark />,
          onSelect: () => void act(() => api.savePaper(paper.id, true), 'Guardado en la biblioteca.'),
        },
    { label: 'Ver su grafo', icon: <Waypoints />, onSelect: () => navigate(`/grafo/${paper.id}`) },
    {
      label: 'Enviar a Zotero',
      icon: <Send />,
      onSelect: () => void act(() => api.zoteroSend([paper.id]), 'Enviado a Zotero.'),
    },
    { label: 'Descargar RIS', icon: <Download />, href: api.exportUrl([paper.id], 'ris'), download: true },
    { label: 'Descargar BibTeX', icon: <Download />, href: api.exportUrl([paper.id], 'bibtex'), download: true },
    ...(paper.fulltext
      ? [
          {
            label: 'Quitar el texto completo',
            icon: <Trash2 />,
            danger: true,
            onSelect: () => void act(() => api.dropFulltext(paper.id), 'Texto completo quitado.'),
          },
        ]
      : []),
  ]
  return (
    <Menu
      trigger={
        <button className="btn btn-ghost btn-icon btn-sm" aria-label={`Más acciones: ${paper.title}`}>
          <Ellipsis />
        </button>
      }
      items={items}
    />
  )
}

export function paperMeta(paper: Paper): string {
  return [authorsLine(paper), paper.venue, paper.year, paper.citation_count != null ? `${num(paper.citation_count)} citas` : null]
    .filter(Boolean)
    .join(' · ')
}

/** Una fila de paper: título que se lee, una línea de datos y de dónde tengo su texto. */
export function PaperLine({
  paper,
  lead,
  children,
  actions,
  showAbstract = false,
}: {
  paper: Paper
  lead?: ReactNode
  children?: ReactNode
  actions?: ReactNode
  showAbstract?: boolean
}) {
  const summary = paper.tldr || paper.abstract
  return (
    <article className="rule-b flex gap-3 py-4">
      {lead}
      <div className="min-w-0 flex-1">
        <h3 className="read text-[1.12rem] leading-snug font-[560]">
          <Link to={`/paper/${paper.id}`} className="hover:underline hover:decoration-rule-strong hover:underline-offset-3">
            {paper.title}
          </Link>
        </h3>
        <p className="hint mt-1">{paperMeta(paper)}</p>
        {showAbstract && summary && <p className="read mt-2 line-clamp-3 max-w-[75ch] text-[0.98rem] text-ink-2">{summary}</p>}
        {children}
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <SourceTag source={paper.fulltext ? 'fulltext' : 'abstract'} />
          {actions}
        </div>
      </div>
      <div className="flex-none">
        <PaperMenu paper={paper} />
      </div>
    </article>
  )
}
