// Visor de PDF: páginas que se pintan al acercarse, citas resaltadas encima y selección de una región.
// Este módulo se importa con lazy(): pdf.js pesa y solo hace falta al abrir un PDF.
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import 'react-pdf/dist/Page/TextLayer.css'
import { api } from '../lib/api'
import { Loading, Notice } from './ui'

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()

export interface PdfRect {
  page: number
  /** x0, y0, x1, y1 en puntos del PDF, con el origen arriba a la izquierda. */
  rect: number[]
}

interface Props {
  paperId: number
  pageSizes: number[][]
  /** Páginas a mostrar (1, 2, …). Sin esto, todas. */
  pages?: number[]
  highlights?: PdfRect[]
  /** Cambia para volver a llevar la vista a la primera marca. */
  focusKey?: number | string
  selecting?: boolean
  onRegion?: (page: number, rect: number[]) => void
  zoom?: number
}

export default function PdfPages({ paperId, pageSizes, pages, highlights = [], focusKey, selecting, onRegion, zoom = 1 }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const [base, setBase] = useState(0)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => setBase(Math.floor(entry.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const width = Math.max(0, Math.round(Math.min(base, 980) * zoom))
  const first = highlights[0]

  useEffect(() => {
    if (focusKey == null || !width) return
    // Salto directo: con desplazamiento suave las páginas intermedias se pintan y se borran por el camino.
    wrap.current?.querySelector('[data-first-mark]')?.scrollIntoView({ block: 'center' })
  }, [focusKey, width, ready])

  const shown = pages ?? pageSizes.map((_, i) => i + 1)

  return (
    <div ref={wrap} className="min-w-0">
      <Document
        file={api.pdfUrl(paperId)}
        onLoadSuccess={() => setReady(true)}
        loading={<Loading label="Abriendo el PDF" />}
        error={<Notice tone="error">No puedo abrir este PDF. Prueba a subirlo otra vez.</Notice>}
      >
        {width > 0 && (
          <div className={`flex flex-col gap-3 ${zoom > 1 ? 'overflow-x-auto' : ''}`}>
            {shown.map((n) => {
              const size = pageSizes[n - 1] ?? pageSizes[0] ?? [612, 792]
              return (
                <PageSlot
                  key={n}
                  n={n}
                  total={pageSizes.length}
                  size={size}
                  width={width}
                  rects={highlights.filter((h) => h.page === n)}
                  firstMark={first?.page === n}
                  selecting={!!selecting}
                  onRegion={onRegion}
                />
              )
            })}
          </div>
        )}
      </Document>
    </div>
  )
}

function PageSlot({
  n,
  total,
  size,
  width,
  rects,
  firstMark,
  selecting,
  onRegion,
}: {
  n: number
  total: number
  size: number[]
  width: number
  rects: PdfRect[]
  firstMark: boolean
  selecting: boolean
  onRegion?: (page: number, rect: number[]) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const [w, h] = size

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const io = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: '1400px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  return (
    <figure className="mx-auto" style={{ width }}>
      <div ref={ref} className="relative overflow-hidden border border-rule bg-white" style={{ width, height: (width * h) / w }}>
        {near && <Page pageNumber={n} width={width} renderAnnotationLayer={false} renderTextLayer={!selecting} loading="" />}
        {rects.map((r, i) => (
          <div
            key={i}
            className="pdf-mark"
            data-first-mark={firstMark && i === 0 ? '' : undefined}
            style={{
              left: `${(r.rect[0] / w) * 100 - 0.25}%`,
              top: `${(r.rect[1] / h) * 100 - 0.1}%`,
              width: `${((r.rect[2] - r.rect[0]) / w) * 100 + 0.5}%`,
              height: `${((r.rect[3] - r.rect[1]) / h) * 100 + 0.2}%`,
            }}
          />
        ))}
        {selecting && onRegion && <RegionLayer onDone={(rect) => onRegion(n, [rect[0] * w, rect[1] * h, rect[2] * w, rect[3] * h])} />}
      </div>
      <figcaption className="hint mt-1 text-center tabular-nums">
        {n} de {total}
      </figcaption>
    </figure>
  )
}

/** Arrastrar para marcar un rectángulo. Devuelve x0, y0, x1, y1 como fracción de la página. */
function RegionLayer({ onDone }: { onDone: (rect: number[]) => void }) {
  const [box, setBox] = useState<number[] | null>(null)
  const start = useRef<[number, number] | null>(null)

  function point(e: PointerEvent<HTMLDivElement>): [number, number] {
    const b = e.currentTarget.getBoundingClientRect()
    const clamp = (v: number) => Math.min(1, Math.max(0, v))
    return [clamp((e.clientX - b.left) / b.width), clamp((e.clientY - b.top) / b.height)]
  }

  return (
    <div
      className="absolute inset-0 z-10 cursor-crosshair touch-none"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = point(e)
        setBox(null)
      }}
      onPointerMove={(e) => {
        if (!start.current) return
        const [x, y] = point(e)
        const [sx, sy] = start.current
        setBox([Math.min(sx, x), Math.min(sy, y), Math.max(sx, x), Math.max(sy, y)])
      }}
      onPointerUp={() => {
        start.current = null
        if (box && box[2] - box[0] > 0.02 && box[3] - box[1] > 0.008) onDone(box)
        setBox(null)
      }}
      onPointerCancel={() => {
        start.current = null
        setBox(null)
      }}
    >
      {box && (
        <div
          className="absolute border-[1.5px] border-dashed border-[oklch(0.24_0.022_262)] bg-[oklch(0.935_0.165_110/0.3)]"
          style={{
            left: `${box[0] * 100}%`,
            top: `${box[1] * 100}%`,
            width: `${(box[2] - box[0]) * 100}%`,
            height: `${(box[3] - box[1]) * 100}%`,
          }}
        />
      )}
    </div>
  )
}
