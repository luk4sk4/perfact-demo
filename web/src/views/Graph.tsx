// Grafo de papers relacionados: a quién cita el paper y quién lo cita, colocados por parecido.
// La lista de la izquierda es la misma información sin dibujo, usable con teclado.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationNodeDatum } from 'd3-force'
import { Maximize2, Minus, Plus } from 'lucide-react'
import { useMemo, useRef, useState, type PointerEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { CopyIds, errorText, GetFulltext, PaperId, PaperMenu, paperMeta } from '../components/paper'
import { Empty, Loading, Notice, PageHeader, SourceTag, Spinner } from '../components/ui'
import { api, type Graph as GraphT, type GraphNode } from '../lib/api'

const RELATION: Record<GraphNode['relation'], string> = {
  seed: 'Paper de partida',
  reference: 'Lo cita el de partida',
  citing: 'Cita al de partida',
  both: 'Se citan entre sí',
}
const W = 900
const H = 640

export default function Graph() {
  const { id } = useParams()
  return id && /^\d+$/.test(id) ? <GraphOf key={id} id={Number(id)} /> : <Picker />
}

function Picker() {
  const papers = useQuery({ queryKey: ['papers', 'library'], queryFn: () => api.papers('library') })
  const [text, setText] = useState('')
  const list = (papers.data ?? []).filter((p) => p.title.toLowerCase().includes(text.trim().toLowerCase()))
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Grafo" sub="Elige un paper para ver con cuáles se relaciona: a quién cita y quién lo cita." />
      {papers.isPending ? (
        <Loading />
      ) : papers.isError ? (
        <Notice tone="error">{errorText(papers.error)}</Notice>
      ) : !papers.data.length ? (
        <Empty title="Aún no hay papers de los que partir.">
          Haz una <Link to="/preguntar" className="link">pregunta</Link> o <Link to="/buscar" className="link">busca</Link> un tema: los papers que aparezcan se pueden abrir aquí.
        </Empty>
      ) : (
        <>
          <input className="field max-w-sm" aria-label="Filtrar por título" placeholder="Filtrar por título" value={text} onChange={(e) => setText(e.target.value)} />
          <ul className="rule-t mt-3">
            {list.map((p) => (
              <li key={p.id} className="rule-b">
                <Link to={`/grafo/${p.id}`} className="block py-3 hover:bg-wash">
                  <span className="read block text-[1.08rem] leading-snug font-[560]">{p.title}</span>
                  <span className="hint">{paperMeta(p)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

type Placed = GraphNode & SimulationNodeDatum & { r: number; tone: number }

/** Coloca los nodos una sola vez: la simulación corre entera antes de pintar, sin animación. */
function layout(g: GraphT) {
  const years = g.nodes.map((n) => n.year ?? 0).filter(Boolean)
  const y0 = Math.min(...years)
  const y1 = Math.max(...years)
  const maxC = Math.max(1, ...g.nodes.map((n) => n.citation_count ?? 0))
  const nodes: Placed[] = g.nodes.map((n) => ({
    ...n,
    r: 4 + 12 * Math.sqrt((n.citation_count ?? 0) / maxC),
    tone: n.year && y1 > y0 ? Math.round(((n.year - y0) / (y1 - y0)) * 100) : 60,
    ...(n.id === g.seed ? { fx: 0, fy: 0 } : {}),
  }))
  // De cada nodo solo se dibujan sus tres enlaces más fuertes: con todos no se ve nada.
  const kept = new Set<string>()
  for (const n of g.nodes) {
    g.edges
      .filter((e) => e.source === n.id || e.target === n.id)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 3)
      .forEach((e) => kept.add(`${e.source}-${e.target}`))
  }
  const ids = new Set(g.nodes.map((n) => n.id))
  const edges = g.edges.filter((e) => kept.has(`${e.source}-${e.target}`) && ids.has(e.source) && ids.has(e.target))
  const maxW = Math.max(1e-6, ...edges.map((e) => e.weight))
  const links = edges.map((e) => ({ source: e.source, target: e.target, weight: e.weight / maxW }))
  forceSimulation(nodes)
    .force('link', forceLink<Placed, (typeof links)[number]>(links).id((d) => d.id).distance((l) => 70 + 90 * (1 - l.weight)).strength((l) => 0.15 + 0.5 * l.weight))
    .force('charge', forceManyBody().strength(-160))
    .force('collide', forceCollide<Placed>().radius((d) => d.r + 5))
    .force('x', forceX(0).strength(0.05))
    .force('y', forceY(0).strength(0.07))
    .stop()
    .tick(300)
  const byId = new Map(nodes.map((n) => [n.id, n]))
  return { nodes, byId, edges: edges.map((e) => ({ a: byId.get(e.source)!, b: byId.get(e.target)!, w: e.weight / maxW })) }
}

function GraphOf({ id }: { id: number }) {
  const graph = useQuery({ queryKey: ['graph', id], queryFn: () => api.graph(id), staleTime: 5 * 60_000 })
  const [selected, setSelected] = useState(id)
  const [hover, setHover] = useState<number | null>(null)
  const [tab, setTab] = useState<'similar' | 'prior' | 'derivative'>('similar')
  const [view, setView] = useState({ x: 0, y: 0, k: 1 })
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const placed = useMemo(() => (graph.data ? layout(graph.data) : null), [graph.data])

  if (graph.isPending)
    return (
      <p className="hint flex items-center gap-2 py-8" role="status">
        <Spinner /> Pidiendo a OpenAlex sus referencias y quién lo cita… Tarda unos segundos.
      </p>
    )
  if (graph.isError || !placed)
    return (
      <Notice tone="error" action={<Link to="/grafo" className="btn btn-sm">Elegir otro paper</Link>}>
        {errorText(graph.error)}
      </Notice>
    )

  const g = graph.data
  const seed = placed.byId.get(g.seed)
  const current = placed.byId.get(selected) ?? seed
  const bySim = [...placed.nodes].sort((a, b) => b.similarity - a.similarity)
  const labelled = new Set([g.seed, selected, hover, ...bySim.slice(0, 8).map((n) => n.id)])
  const lists = {
    similar: bySim.filter((n) => n.id !== g.seed),
    prior: g.prior.map((i) => placed.byId.get(i)).filter((n): n is Placed => !!n),
    derivative: g.derivative.map((i) => placed.byId.get(i)).filter((n): n is Placed => !!n),
  }
  const zoom = (f: number) => setView((v) => ({ ...v, k: Math.min(4, Math.max(0.4, v.k * f)) }))

  function onMove(e: PointerEvent<SVGSVGElement>) {
    const d = drag.current
    if (!d) return
    const scale = W / e.currentTarget.getBoundingClientRect().width
    const dx = (e.clientX - d.x) * scale
    const dy = (e.clientY - d.y) * scale
    if (Math.abs(dx) + Math.abs(dy) > 2) d.moved = true
    drag.current = { ...d, x: e.clientX, y: e.clientY }
    setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }))
  }

  return (
    <div>
      <PageHeader
        title={seed?.title ?? 'Grafo'}
        sub={
          <>
            {g.counts.references} referencias · {g.counts.citing} que lo citan · {placed.nodes.length - 1} en el dibujo.{' '}
            <Link to="/grafo" className="link">
              Cambiar de paper
            </Link>
          </>
        }
      />
      <div className="grid border border-rule-strong lg:h-[calc(100dvh-11.5rem)] lg:min-h-[30rem] lg:grid-cols-[17rem_minmax(0,1fr)_19rem]">
        <div className="relative h-[58dvh] min-h-80 border-b border-rule bg-sheet lg:order-2 lg:h-auto lg:border-x lg:border-b-0">
          <svg
            viewBox={`${-W / 2} ${-H / 2} ${W} ${H}`}
            preserveAspectRatio="xMidYMid slice"
            className="size-full cursor-grab touch-none select-none active:cursor-grabbing"
            role="img"
            aria-label={`Grafo de ${placed.nodes.length - 1} papers relacionados con ${seed?.title}. La lista contiene lo mismo.`}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current = { x: e.clientX, y: e.clientY, moved: false }
            }}
            onPointerMove={onMove}
            onPointerUp={() => (drag.current = null)}
            onWheel={(e) => zoom(e.deltaY < 0 ? 1.12 : 0.89)}
          >
            <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
              {placed.edges.map((e, i) => {
                const lit = [e.a.id, e.b.id].some((n) => n === selected || n === hover)
                return <line key={i} x1={e.a.x} y1={e.a.y} x2={e.b.x} y2={e.b.y} stroke={lit ? 'var(--ink)' : 'var(--rule-strong)'} strokeWidth={lit ? 1.2 : 1} opacity={lit ? 0.9 : 0.25 + 0.5 * e.w} vectorEffect="non-scaling-stroke" />
              })}
              {placed.nodes.map((n) => {
                const on = n.id === selected
                return (
                  <g key={n.id} transform={`translate(${n.x} ${n.y})`} className="cursor-pointer" onPointerEnter={() => setHover(n.id)} onPointerLeave={() => setHover(null)} onClick={() => !drag.current?.moved && setSelected(n.id)}>
                    <circle r={n.r} fill={`color-mix(in oklch, var(--ink) ${n.tone}%, var(--rule-strong))`} stroke={n.id === g.seed || on ? 'var(--ink)' : 'var(--sheet)'} strokeWidth={n.id === g.seed ? 2.5 : on ? 2 : 1} vectorEffect="non-scaling-stroke" />
                    {(n.id === g.seed || on) && <circle r={n.r + 4} fill="none" stroke="var(--ink)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
                    {labelled.has(n.id) && (
                      <text y={-n.r - 6} textAnchor="middle" fontSize={11 / view.k} fontWeight={on || n.id === g.seed ? 600 : 500} fill="var(--ink)" stroke="var(--sheet)" strokeWidth={3 / view.k} paintOrder="stroke" style={{ pointerEvents: 'none' }}>
                        {n.label}
                      </text>
                    )}
                  </g>
                )
              })}
            </g>
          </svg>
          <div className="absolute top-2 right-2 flex border border-rule-strong bg-sheet">
            <button className="btn btn-ghost btn-icon btn-sm" aria-label="Alejar" onClick={() => zoom(0.8)}>
              <Minus />
            </button>
            <button className="btn btn-ghost btn-icon btn-sm" aria-label="Acercar" onClick={() => zoom(1.25)}>
              <Plus />
            </button>
            <button className="btn btn-ghost btn-icon btn-sm" aria-label="Encajar" onClick={() => setView({ x: 0, y: 0, k: 1 })}>
              <Maximize2 />
            </button>
          </div>
          <p className="hint absolute bottom-2 left-3 bg-sheet px-1">Tamaño: citas · Tono: más oscuro, más reciente</p>
        </div>

        <div className="min-h-0 overflow-y-auto border-b border-rule p-4 lg:order-3 lg:border-b-0">{current && <Detail node={current} seed={g.seed} />}</div>

        <div className="flex min-h-0 flex-col lg:order-1">
          <div className="grid grid-cols-3 border-b border-rule" role="group" aria-label="Qué listar">
            {(
              [
                ['similar', 'Parecidos'],
                ['prior', 'Anteriores'],
                ['derivative', 'Posteriores'],
              ] as const
            ).map(([k, label]) => (
              <button key={k} aria-pressed={tab === k} className={`min-h-10 text-[0.84rem] ${tab === k ? 'bg-wash font-semibold' : 'text-ink-2 hover:text-ink'}`} onClick={() => setTab(k)}>
                {label}
              </button>
            ))}
          </div>
          {lists[tab].length > 0 && (
            <div className="border-b border-rule px-3 py-2">
              <CopyIds papers={lists[tab]} label="Copiar los DOI de la lista" className="btn btn-sm w-full" />
            </div>
          )}
          <ul className="min-h-0 flex-1 overflow-y-auto max-lg:max-h-[26rem]">
            {lists[tab].length === 0 && <li className="hint p-3">No hay ninguno.</li>}
            {lists[tab].map((n) => (
              <li
                key={n.id}
                className={`rule-b ${n.id === selected ? 'bg-wash' : 'hover:bg-wash'}`}
                onMouseEnter={() => setHover(n.id)}
                onMouseLeave={() => setHover(null)}
              >
                <button aria-pressed={n.id === selected} className="block w-full px-3 pt-2.5 pb-1 text-left" onClick={() => setSelected(n.id)}>
                  <span className={`read line-clamp-2 text-[0.95rem] leading-snug ${n.id === selected ? 'font-[620]' : 'font-[520]'}`}>{n.title}</span>
                  <span className="hint">{n.label}</span>
                </button>
                <div className="px-3 pb-1.5">
                  <PaperId paper={n} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}

function Detail({ node: n, seed }: { node: Placed; seed: number }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const summary = n.tldr || n.abstract
  async function save() {
    try {
      await api.savePaper(n.id, true)
      toast.success('Guardado en la biblioteca.')
      void qc.invalidateQueries()
    } catch (e) {
      toast.error(errorText(e))
    }
  }
  return (
    <article>
      <div className="flex items-start gap-2">
        <h2 className="read min-w-0 flex-1 text-[1.12rem] leading-snug font-[560]">{n.title}</h2>
        <PaperMenu paper={n} />
      </div>
      <p className="hint mt-1">{paperMeta(n)}</p>
      <div className="mt-1.5">
        <PaperId paper={n} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="tag">{RELATION[n.relation]}</span>
        <SourceTag source={n.fulltext ? 'fulltext' : 'abstract'} short />
        {n.id !== seed && <span className="hint tabular-nums">afinidad {n.similarity.toFixed(2).replace('.', ',')}</span>}
      </div>
      {summary && <p className="read mt-3 text-[0.96rem] leading-relaxed text-ink-2">{summary}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Link className="btn btn-sm" to={`/paper/${n.id}`}>
          Abrir
        </Link>
        {n.id !== seed && (
          <button className="btn btn-sm" onClick={() => navigate(`/grafo/${n.id}`)}>
            Ver su grafo
          </button>
        )}
        {!n.in_library && (
          <button className="btn btn-sm" onClick={() => void save()}>
            Guardar
          </button>
        )}
        <GetFulltext paper={n} showId={false} />
      </div>
    </article>
  )
}
