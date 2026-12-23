import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { errorText } from '../components/paper'
import { Dialog, Loading, Notice, Spinner } from '../components/ui'
import { api, when, type QuestionSummary } from '../lib/api'

type Mode = 'auto' | 'answer' | 'consensus'

const MODES: { value: Mode; label: string; hint: string }[] = [
  { value: 'auto', label: 'Automático', hint: 'PERFACT decide si la pregunta es de sí o no.' },
  { value: 'answer', label: 'Respuesta', hint: 'Una respuesta razonada, frase a frase.' },
  { value: 'consensus', label: 'Sí o no', hint: 'Cuenta qué dice cada estudio y con qué calidad.' },
]

const EXAMPLES = [
  '¿Las políticas de difusión superan al behavior cloning clásico en manipulación robótica?',
  '¿Qué métodos de sim-to-real funcionan mejor para locomoción con patas?',
  '¿Mejora el control predictivo (MPC) al PID en el seguimiento de trayectorias de cuadricópteros?',
]

// Reunir los papers antes de leerlos (por defecto) o analizar del tirón. Se recuerda en este navegador.
const COLLECT_KEY = 'perfact.reunir'

export default function Ask() {
  const [params] = useSearchParams()
  const [text, setText] = useState(params.get('q') ?? '')
  const [mode, setMode] = useState<Mode>('auto')
  const [collect, setCollect] = useState(() => localStorage.getItem(COLLECT_KEY) !== '0')
  const box = useRef<HTMLTextAreaElement>(null)
  const navigate = useNavigate()
  const qc = useQueryClient()
  const questions = useQuery({
    queryKey: ['questions'],
    queryFn: api.questions,
    refetchInterval: (q) => (q.state.data?.some((x) => x.status === 'running') ? 3000 : false),
  })

  const ask = useMutation({
    mutationFn: () => api.ask(text.trim(), mode, collect),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['questions'] })
      navigate(`/pregunta/${r.question_id}`)
    },
    onError: (e) => toast.error(errorText(e)),
  })

  // El cuadro crece con la pregunta, como una línea de cuaderno.
  useEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text])

  const ready = text.trim().length >= 8 && !ask.isPending
  const list = questions.data ?? []

  return (
    <div className="mx-auto max-w-3xl">
      <form
        className="pt-[min(9vh,5rem)]"
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) ask.mutate()
        }}
      >
        <label htmlFor="pregunta" className="read block text-[clamp(1.7rem,4.2vw,2.35rem)] leading-[1.15] font-[560] tracking-tight">
          ¿Qué quieres saber?
        </label>
        <p className="mt-2 max-w-[58ch] text-ink-2">
          PERFACT busca los papers, lee cada uno y te contesta frase a frase, con la cita exacta al margen.
        </p>

        <div className="mt-6 border border-rule-strong bg-sheet transition-colors duration-150 focus-within:border-ink">
          <textarea
            id="pregunta"
            ref={box}
            rows={2}
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                if (ready) ask.mutate()
              }
            }}
            placeholder="Escribe tu pregunta, en español o en inglés"
            className="read block max-h-[40dvh] w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[1.2rem] leading-snug outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-2.5 pb-2.5">
            <fieldset className="flex flex-wrap gap-1">
              <legend className="sr-only">Tipo de respuesta</legend>
              {MODES.map((m) => (
                <label
                  key={m.value}
                  title={m.hint}
                  className={`flex min-h-9 cursor-pointer items-center rounded-sm px-2.5 text-[0.86rem] transition-colors duration-150 has-focus-visible:outline-2 has-focus-visible:outline-[var(--focus)] ${
                    mode === m.value ? 'bg-wash font-semibold text-ink' : 'text-ink-2 hover:text-ink'
                  }`}
                >
                  <input
                    type="radio"
                    name="modo"
                    className="sr-only"
                    checked={mode === m.value}
                    onChange={() => setMode(m.value)}
                  />
                  {m.label}
                </label>
              ))}
            </fieldset>
            <button className="btn btn-primary ml-auto" disabled={!ready}>
              {ask.isPending ? <Spinner /> : null}
              Preguntar
              {!ask.isPending && <ArrowRight />}
            </button>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
          <p className="hint max-w-[60ch]">
            {MODES.find((m) => m.value === mode)!.hint}{' '}
            {collect
              ? 'Primero te enseño los papers que quiero leer, con sus DOI, para que traigas los PDF; los leo cuando pulses «Hecho».'
              : 'Tarda entre uno y tres minutos: lee cada paper por separado, casi siempre solo por el resumen.'}
          </p>
          <label className="flex min-h-8 cursor-pointer items-center gap-2 text-[0.86rem] text-ink-2 hover:text-ink">
            <input
              type="checkbox"
              className="size-4 accent-ink"
              checked={collect}
              onChange={(e) => {
                setCollect(e.target.checked)
                localStorage.setItem(COLLECT_KEY, e.target.checked ? '1' : '0')
              }}
            />
            Reunir los papers antes
          </label>
        </div>
      </form>

      <section className="mt-12" aria-labelledby="recientes">
        {questions.isPending ? (
          <Loading />
        ) : questions.isError ? (
          <Notice
            tone="error"
            action={
              <button className="btn btn-sm" onClick={() => void questions.refetch()}>
                Reintentar
              </button>
            }
          >
            {errorText(questions.error)}
          </Notice>
        ) : list.length === 0 ? (
          <>
            <h2 id="recientes" className="label mb-1">
              Para empezar
            </h2>
            <ul className="rule-t">
              {EXAMPLES.map((q) => (
                <li key={q} className="rule-b">
                  <button
                    className="read group flex w-full items-center justify-between gap-4 py-3 text-left text-[1.08rem] hover:bg-wash"
                    onClick={() => {
                      setText(q)
                      box.current?.focus()
                    }}
                  >
                    {q}
                    <ArrowRight className="size-4 flex-none text-ink-3 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <h2 id="recientes" className="label mb-1">
              Tus preguntas
            </h2>
            <ul className="rule-t">
              {list.map((q) => (
                <Row key={q.id} q={q} />
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  )
}

function Row({ q }: { q: QuestionSummary }) {
  const qc = useQueryClient()
  const [confirm, setConfirm] = useState(false)
  const remove = useMutation({
    mutationFn: () => api.deleteQuestion(q.id),
    onSuccess: () => qc.invalidateQueries(),
    onError: (e) => toast.error(errorText(e)),
  })
  return (
    <li className="rule-b group flex items-start gap-2 py-3.5">
      <Link to={`/pregunta/${q.id}`} className="min-w-0 flex-1">
        <span className="read block text-[1.12rem] leading-snug font-[560] group-hover:underline group-hover:decoration-rule-strong group-hover:underline-offset-3">
          {q.text}
        </span>
        {q.status === 'running' ? (
          <span className="hint mt-1 flex items-center gap-1.5" role="status">
            <Spinner className="size-3.5" /> Analizando…
          </span>
        ) : q.status === 'collecting' ? (
          <span className="mt-1 block text-[0.92rem] text-ink-2">Esperando tus papers. Ábrela para traer los PDF y pulsar «Hecho».</span>
        ) : q.status === 'error' && !q.short ? (
          <span className="mt-1 block text-[0.9rem] text-danger">No se pudo terminar. Ábrela para reintentar.</span>
        ) : (
          q.short && <span className="read mt-1 line-clamp-2 block text-[0.98rem] text-ink-2">{q.short}</span>
        )}
        <span className="hint mt-1 block">
          {when(q.created_at)}
          {q.papers > 0 && ` · ${q.papers} papers${q.status === 'collecting' ? ' en la lista' : ''}`}
          {q.runs > 1 && ` · ${q.runs} análisis`}
        </span>
      </Link>
      <button className="btn btn-ghost btn-icon btn-sm text-ink-3" aria-label={`Borrar la pregunta: ${q.text}`} onClick={() => setConfirm(true)}>
        <Trash2 />
      </button>
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title="¿Borrar esta pregunta?"
        description="Se borran la respuesta y sus análisis. Los papers y sus PDF se quedan en la biblioteca."
      >
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn" onClick={() => setConfirm(false)}>
            Cancelar
          </button>
          <button className="btn btn-primary" disabled={remove.isPending} onClick={() => remove.mutate()}>
            Borrar
          </button>
        </div>
      </Dialog>
    </li>
  )
}
