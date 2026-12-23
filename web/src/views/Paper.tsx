// Un paper: su PDF (o su abstract) a un lado y, al otro, el chat que contesta con citas
// que se resaltan en la página. «Explicar una región» manda un recorte (una ecuación, una tabla).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Copy, CornerDownLeft, Minus, Plus, SquareDashedMousePointer, Trash2, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import Markdown, { Formula } from '../components/Markdown'
import { errorText, GetFulltext, PaperMenu, paperMeta } from '../components/paper'
import type { PdfRect } from '../components/pdf'
import { Marked } from '../components/source'
import { Loading, Notice, SourceTag, Spinner, Tip } from '../components/ui'
import { api, type ChatBlock, type ChatMessage, type Paper as PaperT, type Quote } from '../lib/api'

const PdfPages = lazy(() => import('../components/pdf'))

const STARTERS = ['¿Cuál es la contribución principal?', '¿Cómo lo evalúan y contra qué comparan?', '¿Qué limitaciones reconocen los autores?']

const KIND: Record<NonNullable<ChatMessage['kind']>, string> = {
  equation: 'Ecuación',
  table: 'Tabla',
  figure: 'Figura',
  algorithm: 'Algoritmo',
  text: 'Texto',
}

interface Focus {
  rects: PdfRect[]
  spans: [number, number][]
  key: number
}

export default function Paper() {
  const id = Number(useParams().id)
  const paper = useQuery({ queryKey: ['paper', id], queryFn: () => api.paper(id) })
  const [pane, setPane] = useState<'text' | 'chat'>('text')
  const [focus, setFocus] = useState<Focus | null>(null)
  const [selecting, setSelecting] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [region, setRegion] = useState<{ page: number; rect: number[] } | null>(null)
  const textPane = useRef<HTMLDivElement>(null)

  // Al cambiar de paper no deben quedar marcas del anterior.
  useEffect(() => {
    setFocus(null)
    setSelecting(false)
    setPane('text')
  }, [id])

  // En el resumen, la marca se trae a la vista igual que en el PDF.
  useEffect(() => {
    if (focus?.spans.length) textPane.current?.querySelector('[data-first-mark]')?.scrollIntoView({ block: 'center' })
  }, [focus])

  if (paper.isPending) return <Loading />
  if (paper.isError)
    return (
      <Notice tone="error" action={<Link to="/biblioteca" className="btn btn-sm">Ir a la biblioteca</Link>}>
        {errorText(paper.error)}
      </Notice>
    )
  const p = paper.data

  function show(q: Quote) {
    setFocus({ rects: q.locator.rects ?? [], spans: q.locator.spans ?? [], key: Date.now() })
    setPane('text')
  }

  return (
    <div className="mx-auto max-w-[92rem]">
      <Link to="/biblioteca" className="hint inline-flex items-center gap-1 hover:text-ink">
        <ArrowLeft className="size-3.5" aria-hidden /> Biblioteca
      </Link>
      <header className="mt-2 flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="read max-w-[46ch] text-[clamp(1.35rem,2.6vw,1.8rem)] leading-tight font-[560] tracking-tight">{p.title}</h1>
          <p className="hint mt-1.5">{paperMeta(p)}</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <SourceTag source={p.fulltext ? 'fulltext' : 'abstract'} />
            {p.fulltext && p.pdf_pages && <span className="hint">{p.pdf_pages} páginas</span>}
            <GetFulltext paper={p} />
          </div>
          {p.questions.length > 0 && (
            <p className="hint mt-2.5">
              Lo usa:{' '}
              {p.questions.map((q, i) => (
                <span key={q.id}>
                  {i > 0 && ' · '}
                  <Link to={`/pregunta/${q.id}`} className="link">
                    {q.text}
                  </Link>
                </span>
              ))}
            </p>
          )}
        </div>
        <PaperMenu paper={p} />
      </header>

      <div className="mt-5 grid grid-cols-2 border border-rule-strong lg:hidden" role="tablist" aria-label="Qué ver">
        {(['text', 'chat'] as const).map((k) => (
          <button
            key={k}
            role="tab"
            aria-selected={pane === k}
            className={`min-h-10 text-[0.92rem] ${pane === k ? 'bg-ink font-semibold text-paper' : 'bg-sheet text-ink-2'}`}
            onClick={() => setPane(k)}
          >
            {k === 'text' ? (p.fulltext ? 'PDF' : 'Resumen') : 'Preguntar al paper'}
          </button>
        ))}
      </div>

      <div className="mt-4 grid gap-x-8 lg:mt-6 lg:grid-cols-[minmax(0,1fr)_minmax(21rem,27rem)]">
        <section className={`min-w-0 ${pane === 'text' ? '' : 'hidden lg:block'}`} aria-label={p.fulltext ? 'PDF' : 'Resumen'}>
          {p.fulltext ? (
            <>
              <div className="sticky top-0 z-20 flex flex-wrap items-center gap-2 border-b border-rule bg-paper py-2">
                <button
                  className={`btn btn-sm ${selecting ? 'btn-primary' : ''}`}
                  aria-pressed={selecting}
                  onClick={() => setSelecting(!selecting)}
                >
                  {selecting ? <X /> : <SquareDashedMousePointer />}
                  {selecting ? 'Cancelar' : 'Explicar una región'}
                </button>
                {selecting ? (
                  <span className="hint" role="status">
                    Arrastra sobre una ecuación, una tabla o una figura.
                  </span>
                ) : (
                  focus && (
                    <button className="btn btn-ghost btn-sm" onClick={() => setFocus(null)}>
                      Quitar la marca
                    </button>
                  )
                )}
                <div className="ml-auto hidden items-center gap-1 sm:flex">
                  <Tip label="Más pequeño">
                    <button className="btn btn-ghost btn-icon btn-sm" aria-label="Reducir" disabled={zoom <= 0.7} onClick={() => setZoom((z) => Math.round((z - 0.15) * 100) / 100)}>
                      <Minus />
                    </button>
                  </Tip>
                  <span className="hint w-10 text-center tabular-nums">{Math.round(zoom * 100)} %</span>
                  <Tip label="Más grande">
                    <button className="btn btn-ghost btn-icon btn-sm" aria-label="Ampliar" disabled={zoom >= 1.9} onClick={() => setZoom((z) => Math.round((z + 0.15) * 100) / 100)}>
                      <Plus />
                    </button>
                  </Tip>
                </div>
              </div>
              <div className="pt-3">
                <Suspense fallback={<Loading label="Abriendo el PDF" />}>
                  <PdfPages
                    paperId={p.id}
                    pageSizes={p.page_sizes}
                    highlights={focus?.rects ?? []}
                    focusKey={focus?.rects.length ? focus.key : undefined}
                    selecting={selecting}
                    zoom={zoom}
                    onRegion={(page, rect) => {
                      setSelecting(false)
                      setRegion({ page, rect })
                      setPane('chat')
                    }}
                  />
                </Suspense>
              </div>
            </>
          ) : (
            <div ref={textPane}>
              <h2 className="label">Resumen</h2>
              <p className="read max-w-[70ch] text-[1.1rem] leading-[1.6]">
                {p.abstract ? <Marked text={p.abstract} spans={focus?.spans ?? []} /> : 'Este paper no trae resumen.'}
              </p>
              <div className="mt-6 max-w-[70ch] border border-rule-strong bg-sheet p-4">
                <p className="font-semibold">Solo tengo el resumen.</p>
                <p className="mt-1 text-[0.94rem] text-ink-2">
                  Puedo contestar lo que el resumen diga, pero no el método, los resultados ni las ecuaciones. Consigue el PDF y lo leo entero.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <GetFulltext paper={p} showId={false} />
                </div>
              </div>
            </div>
          )}
        </section>

        <Chat paper={p} hidden={pane !== 'chat'} onQuote={show} region={region} onRegionDone={() => setRegion(null)} />
      </div>
    </div>
  )
}

function Chat({
  paper,
  hidden,
  onQuote,
  region,
  onRegionDone,
}: {
  paper: PaperT
  hidden: boolean
  onQuote: (q: Quote) => void
  region: { page: number; rect: number[] } | null
  onRegionDone: () => void
}) {
  const qc = useQueryClient()
  const key = ['chat', paper.id]
  const history = useQuery({ queryKey: key, queryFn: () => api.chat(paper.id) })
  const [text, setText] = useState('')
  const [pendingText, setPendingText] = useState<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)

  const append = (msgs: ChatMessage[]) => qc.setQueryData<ChatMessage[]>(key, (old) => [...(old ?? []), ...msgs])
  const send = useMutation({
    mutationFn: (message: string) => api.chatAsk(paper.id, message),
    onMutate: (message) => setPendingText(message),
    onSuccess: append,
    onError: (e, message) => {
      toast.error(errorText(e))
      setText(message)
      void qc.invalidateQueries({ queryKey: key })
    },
    onSettled: () => setPendingText(null),
  })
  const explain = useMutation({
    mutationFn: (r: { page: number; rect: number[] }) => api.chatExplain(paper.id, r.page, r.rect),
    onMutate: (r) => setPendingText(`Explícame esta región de la página ${r.page}.`),
    onSuccess: append,
    onError: (e) => toast.error(errorText(e)),
    onSettled: () => setPendingText(null),
  })
  const clear = useMutation({
    mutationFn: () => api.chatClear(paper.id),
    onSuccess: () => qc.setQueryData(key, []),
    onError: (e) => toast.error(errorText(e)),
  })
  const busy = send.isPending || explain.isPending

  // La región marcada en el PDF llega aquí y se manda una sola vez.
  const { mutate: explainRegion } = explain
  useEffect(() => {
    if (!region) return
    explainRegion(region)
    onRegionDone()
  }, [region, explainRegion, onRegionDone])

  const messages = history.data ?? []
  useEffect(() => {
    // Solo se mueve la lista del chat: bajar la página entera esconde el título al entrar.
    const el = scroller.current
    if (el && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight
  }, [messages.length, pendingText])

  function submit() {
    const message = text.trim()
    if (!message || busy) return
    setText('')
    send.mutate(message)
  }

  return (
    <section
      aria-label="Preguntar al paper"
      className={`min-w-0 lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:border-l lg:border-rule lg:pl-6 ${hidden ? 'hidden lg:flex' : ''}`}
    >
      <div className="flex items-center justify-between gap-2 py-2 lg:border-b lg:border-rule">
        <h2 className="text-[1.02rem] font-semibold">Preguntar al paper</h2>
        {messages.length > 0 && (
          <Tip label="Vaciar la conversación">
            <button className="btn btn-ghost btn-icon btn-sm" aria-label="Vaciar la conversación" disabled={clear.isPending || busy} onClick={() => clear.mutate()}>
              <Trash2 />
            </button>
          </Tip>
        )}
      </div>

      <div ref={scroller} className="min-h-0 flex-1 lg:overflow-y-auto lg:pr-1" aria-live="polite">
        {history.isPending ? (
          <Loading />
        ) : messages.length === 0 && !pendingText ? (
          <div className="py-4">
            <p className="text-[0.94rem] text-ink-2">
              Contesta solo con lo que dice {paper.fulltext ? 'el PDF' : 'el resumen'} y te enseña la frase. {paper.fulltext && 'Para una ecuación o una tabla, usa «Explicar una región».'}
            </p>
            <ul className="rule-t mt-3">
              {STARTERS.map((s) => (
                <li key={s} className="rule-b">
                  <button className="read w-full py-2.5 text-left text-[1.02rem] hover:bg-wash" disabled={busy} onClick={() => send.mutate(s)}>
                    {s}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <ol className="flex flex-col">
            {messages.map((m) => (
              <Message key={m.id} m={m} onQuote={onQuote} />
            ))}
            {pendingText && (
              <>
                <li className="rule-b py-3">
                  <p className="label mb-0.5 text-ink-3">Tú</p>
                  <p className="text-[0.98rem]">{pendingText}</p>
                </li>
                <li className="hint flex items-center gap-2 py-4" role="status">
                  <Spinner /> {explain.isPending ? 'Mirando el recorte y su página…' : 'Leyendo el paper…'}
                </li>
              </>
            )}
          </ol>
        )}
      </div>

      <form
        className="mt-2 border border-rule-strong bg-sheet transition-colors duration-150 focus-within:border-ink lg:mb-4"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <label htmlFor="chat" className="sr-only">
          Tu pregunta sobre este paper
        </label>
        <div className="flex items-end gap-2 p-1.5">
          <textarea
            id="chat"
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                submit()
              }
            }}
            placeholder="Pregunta algo de este paper"
            className="block max-h-40 min-h-11 flex-1 resize-none bg-transparent px-2 py-1.5 text-[0.98rem] outline-none"
          />
          <button className="btn btn-primary btn-icon" disabled={busy || !text.trim()} aria-label="Enviar">
            {busy ? <Spinner /> : <CornerDownLeft />}
          </button>
        </div>
      </form>
    </section>
  )
}

function Message({ m, onQuote }: { m: ChatMessage; onQuote: (q: Quote) => void }) {
  if (m.role === 'user')
    return (
      <li className="rule-b py-3">
        <p className="label mb-0.5 text-ink-3">Tú</p>
        {m.crop ? (
          <>
            <p className="text-[0.98rem]">Explícame esta región de la página {m.page}.</p>
            <img src={api.cropUrl(m.crop)} alt={`Recorte de la página ${m.page}`} className="mt-2 max-h-56 max-w-full border border-rule bg-white" />
          </>
        ) : (
          <p className="text-[0.98rem] whitespace-pre-wrap">{m.text}</p>
        )}
      </li>
    )
  return (
    <li className="rule-b rise py-4">
      {m.kind && (
        <p className="mb-2 flex flex-wrap items-center gap-2">
          <span className="tag">{KIND[m.kind]}</span>
          {m.source && <SourceTag source={m.source} page={m.page} short />}
        </p>
      )}
      {m.latex && (
        <div className="mb-3 border border-rule bg-sheet px-3 py-1">
          <Formula latex={m.latex} />
          <button
            className="btn btn-ghost btn-sm mb-1 -ml-2"
            onClick={() => {
              void navigator.clipboard.writeText(m.latex!)
              toast.success('LaTeX copiado.')
            }}
          >
            <Copy />
            Copiar LaTeX
          </button>
        </div>
      )}
      <div className="flex flex-col gap-4">{(m.blocks ?? []).map((b, i) => <Block key={i} b={b} onQuote={onQuote} />)}</div>
    </li>
  )
}

function Block({ b, onQuote }: { b: ChatBlock; onQuote: (q: Quote) => void }) {
  return (
    <div>
      <Markdown>{b.text}</Markdown>
      {b.background && <p className="hint mt-1">Contexto general: no sale de este paper.</p>}
      {b.unverified && (
        <p className="mt-1 text-[0.84rem] font-medium text-warn">Sin cita comprobada: no he encontrado la frase literal que lo respalde.</p>
      )}
      {b.quotes.length > 0 && (
        <div className="mt-2 flex flex-col gap-1.5">
          {b.quotes.map((q, i) => (
            <button key={i} className="note" onClick={() => onQuote(q)} aria-label={`Ver la cita en ${q.source === 'fulltext' ? `la página ${q.page}` : 'el resumen'}`}>
              <SourceTag source={q.source} page={q.page} short />
              <span className="read mt-1 line-clamp-3 block text-[0.92rem] leading-[1.45]">
                <span className="mark mark-soft">{q.quote}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
