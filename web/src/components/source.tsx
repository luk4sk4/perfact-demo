// «Ver en el texto»: una hoja lateral que enseña la frase literal donde está, resaltada
// en la página del PDF o en el resumen. Se abre desde cualquier cita de la app.
import { Dialog } from '@base-ui/react/dialog'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Check, X } from 'lucide-react'
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { api, type Paper, type Quote } from '../lib/api'
import { GetFulltext, paperMeta } from './paper'
import { Loading, SourceTag } from './ui'

const PdfPages = lazy(() => import('./pdf'))

export interface SourceTarget {
  paper: Paper
  quote: Quote
  /** Lo que la app afirma a partir de esa frase. */
  claim?: string
}

const Ctx = createContext<(target: SourceTarget) => void>(() => {})

/** Devuelve la función que abre la hoja con una cita. */
export const useSource = () => useContext(Ctx)

/** Texto con los tramos [inicio, fin) subrayados a lápiz azul. */
export function Marked({ text, spans }: { text: string; spans: [number, number][] }) {
  const parts: ReactNode[] = []
  let at = 0
  ;[...spans]
    .sort((a, b) => a[0] - b[0])
    .forEach(([a, b], i) => {
      if (a > at) parts.push(text.slice(at, a))
      parts.push(
        <mark key={i} className="mark" data-first-mark={i === 0 ? '' : undefined}>
          {text.slice(Math.max(a, at), b)}
        </mark>,
      )
      at = Math.max(at, b)
    })
  parts.push(text.slice(at))
  return <>{parts}</>
}

function Body({ target, close }: { target: SourceTarget; close: () => void }) {
  const { paper, quote, claim } = target
  const rects = quote.locator.rects ?? []
  const inPdf = quote.source === 'fulltext' && rects.length > 0
  const detail = useQuery({ queryKey: ['paper', paper.id], queryFn: () => api.paper(paper.id), enabled: inPdf })
  const sizes = detail.data?.page_sizes?.length ? detail.data.page_sizes : quote.locator.page_size ? [quote.locator.page_size] : []
  const pages = [...new Set(rects.map((r) => r.page))].sort((a, b) => a - b)

  return (
    <div className="px-5 pt-4 pb-10 sm:px-7">
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SourceTag source={quote.source} page={quote.page} />
          {quote.section && <span className="hint">{quote.section}</span>}
        </div>
        <Dialog.Close className="btn btn-ghost btn-icon -mr-2" aria-label="Cerrar">
          <X />
        </Dialog.Close>
      </div>

      <Dialog.Title className="read mt-3 text-[1.3rem] leading-snug font-[560]">{paper.title}</Dialog.Title>
      <p className="hint mt-1">{paperMeta(paper)}</p>
      <Link to={`/paper/${paper.id}`} onClick={close} className="link mt-2 inline-flex items-center gap-1 text-[0.9rem]">
        Abrir el paper <ArrowUpRight className="size-3.5" aria-hidden />
      </Link>

      {claim && (
        <section className="rule-t mt-5 pt-4">
          <h3 className="label">Lo que PERFACT afirma</h3>
          <p className="read text-[1.05rem]">{claim}</p>
        </section>
      )}

      <section className="rule-t mt-5 pt-4">
        <h3 className="label">La frase literal del paper</h3>
        <blockquote className="read text-[1.08rem] leading-relaxed">
          <span className="mark">{quote.quote}</span>
        </blockquote>
        <p className="hint mt-2 flex items-start gap-1.5">
          <Check className="mt-0.5 size-3.5 flex-none" aria-hidden />
          Comprobada en código: está tal cual en {quote.source === 'fulltext' ? 'el PDF' : 'el resumen'}. Abajo la tienes en su sitio.
        </p>
      </section>

      <section className="rule-t mt-5 pt-4">
        {inPdf ? (
          sizes.length ? (
            <Suspense fallback={<Loading label="Abriendo el PDF" />}>
              <PdfPages
                paperId={paper.id}
                pageSizes={sizes}
                pages={detail.data ? pages : [pages[0]]}
                highlights={rects}
                focusKey={`${paper.id}:${quote.quote}`}
              />
            </Suspense>
          ) : (
            <Loading label="Abriendo el PDF" />
          )
        ) : (
          <>
            <h3 className="label">Resumen</h3>
            <p className="read text-[1.02rem] leading-relaxed">
              {paper.abstract ? <Marked text={paper.abstract} spans={quote.locator.spans ?? []} /> : 'Este paper no trae resumen.'}
            </p>
            {!paper.fulltext && (
              <div className="mt-4 border border-rule-strong bg-sheet p-3.5">
                <p className="text-[0.92rem]">
                  De este paper solo tengo el resumen. Con el texto completo podría leer el método y los resultados.
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <GetFulltext paper={paper} />
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  )
}

export function SourceProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<SourceTarget | null>(null)
  const [open, setOpen] = useState(false)
  const show = useCallback((t: SourceTarget) => {
    setTarget(t)
    setOpen(true)
  }, [])

  // Al cambiar de vista (también con «atrás») la hoja se cierra: pertenece a la página que la abrió.
  const { pathname } = useLocation()
  useEffect(() => setOpen(false), [pathname])

  return (
    <Ctx.Provider value={show}>
      {children}
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="backdrop z-40" />
          <Dialog.Popup className="sheet z-50" aria-describedby={undefined}>
            {target && <Body target={target} close={() => setOpen(false)} />}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </Ctx.Provider>
  )
}
