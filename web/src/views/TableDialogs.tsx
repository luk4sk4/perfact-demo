// Diálogos de las tablas: crear una, elegir papers de la biblioteca, definir una columna
// y confirmar un borrado. Los usan Tables.tsx y TableView.tsx.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Trash2 } from 'lucide-react'
import { useId, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { errorText } from '../components/paper'
import { Dialog, Loading, Notice, SourceTag, Spinner } from '../components/ui'
import { api, type Column, type Paper } from '../lib/api'

export interface Preset {
  name: string
  instruction: string
}

/** Sin tildes ni mayúsculas, para que «difusion» encuentre «Difusión». */
const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

const papersWord = (n: number) => (n === 1 ? '1 paper' : `${n} papers`)

/** Lista de la biblioteca con casillas y un filtro. `exclude` quita los que ya están en la tabla. */
function PaperPicker({
  selected,
  onChange,
  exclude,
}: {
  selected: Set<number>
  onChange: (next: Set<number>) => void
  exclude?: Set<number>
}) {
  const filterId = useId()
  const library = useQuery({ queryKey: ['papers', 'library'], queryFn: () => api.papers('library') })
  const [filter, setFilter] = useState('')

  const all = useMemo(() => (library.data ?? []).filter((p) => !exclude?.has(p.id)), [library.data, exclude])
  const shown = useMemo(() => {
    const q = fold(filter.trim())
    if (!q) return all
    return all.filter((p: Paper) => fold(`${p.title} ${p.authors.join(' ')} ${p.year ?? ''}`).includes(q))
  }, [all, filter])

  if (library.isPending) return <Loading label="Cargando la biblioteca" />
  if (library.isError)
    return (
      <Notice
        tone="error"
        action={
          <button type="button" className="btn btn-sm" onClick={() => void library.refetch()}>
            Reintentar
          </button>
        }
      >
        No he podido cargar la biblioteca. {errorText(library.error)}
      </Notice>
    )
  if (!library.data.length)
    return (
      <p className="hint rule-t rule-b py-4">
        Tu biblioteca está vacía. Guarda papers desde{' '}
        <Link to="/buscar" className="link">
          Buscar
        </Link>{' '}
        o{' '}
        <Link to="/preguntar" className="link">
          Preguntar
        </Link>{' '}
        y vuelve a por ellos.
      </p>
    )
  if (!all.length) return <p className="hint rule-t rule-b py-4">Todos los papers de tu biblioteca ya están en esta tabla.</p>

  const allShown = shown.length > 0 && shown.every((p) => selected.has(p.id))

  function toggle(id: number) {
    const next = new Set(selected)
    if (!next.delete(id)) next.add(id)
    onChange(next)
  }

  function toggleShown() {
    const next = new Set(selected)
    for (const p of shown) {
      if (allShown) next.delete(p.id)
      else next.add(p.id)
    }
    onChange(next)
  }

  return (
    <fieldset>
      <legend className="label">Papers de tu biblioteca</legend>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={filterId} className="sr-only">
          Filtrar por título, autor o año
        </label>
        <input
          id={filterId}
          type="search"
          className="field min-w-0 flex-1"
          placeholder="Filtrar por título, autor o año"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button type="button" className="btn max-sm:min-h-[2.7rem]" disabled={!shown.length} onClick={toggleShown}>
          {allShown ? 'Quitar todos' : filter.trim() ? `Elegir los ${shown.length}` : 'Elegir todos'}
        </button>
      </div>
      {shown.length ? (
        <ul className="mt-2 max-h-[42dvh] overflow-y-auto border border-rule">
          {shown.map((p) => (
            <li key={p.id} className="rule-b last:border-b-0">
              <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 transition-colors duration-150 hover:bg-wash">
                <input
                  type="checkbox"
                  className="accent-ink mt-1 size-4 flex-none"
                  checked={selected.has(p.id)}
                  onChange={() => toggle(p.id)}
                />
                <span className="min-w-0 flex-1">
                  <span className="read block leading-snug [overflow-wrap:anywhere]">{p.title}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="hint">{p.label}</span>
                    <SourceTag source={p.fulltext ? 'fulltext' : 'abstract'} short />
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint mt-3">Ningún paper coincide con «{filter.trim()}».</p>
      )}
    </fieldset>
  )
}

function Footer({
  note,
  submit,
  busy,
  disabled,
  onCancel,
}: {
  note?: ReactNode
  submit: string
  busy: boolean
  disabled?: boolean
  onCancel: () => void
}) {
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <span className="hint tabular-nums">{note}</span>
      <div className="ml-auto flex gap-2">
        <button type="button" className="btn max-sm:min-h-[2.7rem]" onClick={onCancel}>
          Cancelar
        </button>
        <button type="submit" className="btn btn-primary max-sm:min-h-[2.7rem]" disabled={busy || disabled}>
          {busy && <Spinner />}
          {submit}
        </button>
      </div>
    </div>
  )
}

// --- nueva tabla --------------------------------------------------------------------------

function NewTableForm({ close }: { close: () => void }) {
  const nameId = useId()
  const [name, setName] = useState('')
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const qc = useQueryClient()
  const navigate = useNavigate()

  async function create() {
    setBusy(true)
    try {
      const table = await api.createTable(name.trim(), [...selected])
      qc.setQueryData(['table', table.id], table)
      void qc.invalidateQueries({ queryKey: ['tables'] })
      navigate(`/tablas/${table.id}`)
    } catch (e) {
      toast.error(errorText(e))
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim() && !busy) void create()
      }}
    >
      <label htmlFor={nameId} className="label">
        Nombre
      </label>
      <input
        id={nameId}
        className="field"
        autoFocus
        maxLength={120}
        placeholder="Por ejemplo: políticas de difusión en manipulación"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <div className="mt-4">
        <PaperPicker selected={selected} onChange={setSelected} />
      </div>
      <Footer
        note={selected.size ? `${papersWord(selected.size)} ${selected.size === 1 ? 'elegido' : 'elegidos'}` : 'Puedes añadir los papers después.'}
        submit="Crear tabla"
        busy={busy}
        disabled={!name.trim()}
        onCancel={close}
      />
    </form>
  )
}

export function NewTableDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Nueva tabla"
      description="Ponle nombre y elige los papers que quieres comparar. Empieza con cuatro columnas de ejemplo que puedes cambiar o borrar."
    >
      <NewTableForm close={() => onOpenChange(false)} />
    </Dialog>
  )
}

// --- añadir papers --------------------------------------------------------------------------

function AddPapersForm({
  present,
  onAdd,
  close,
}: {
  present: Set<number>
  onAdd: (ids: number[]) => Promise<boolean>
  close: () => void
}) {
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const [busy, setBusy] = useState(false)
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!selected.size || busy) return
        setBusy(true)
        void onAdd([...selected]).then((ok) => {
          if (ok) close()
          else setBusy(false)
        })
      }}
    >
      <PaperPicker selected={selected} onChange={setSelected} exclude={present} />
      <Footer
        note={selected.size ? `${papersWord(selected.size)} ${selected.size === 1 ? 'elegido' : 'elegidos'}` : null}
        submit={selected.size ? `Añadir ${papersWord(selected.size)}` : 'Añadir papers'}
        busy={busy}
        disabled={!selected.size}
        onCancel={close}
      />
    </form>
  )
}

export function AddPapersDialog({
  open,
  onOpenChange,
  present,
  onAdd,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Ids de los papers que ya están en la tabla. */
  present: Set<number>
  onAdd: (ids: number[]) => Promise<boolean>
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Añadir papers"
      description="Cada paper es una fila nueva. Sus celdas quedan pendientes hasta que pulses «Rellenar»."
    >
      <AddPapersForm present={present} onAdd={onAdd} close={() => onOpenChange(false)} />
    </Dialog>
  )
}

// --- columnas -------------------------------------------------------------------------------

/** Columnas habituales como botones. `skip` oculta las que la tabla ya tiene. */
export function PresetButtons({
  onPick,
  skip = [],
  active,
  disabled = false,
}: {
  onPick: (preset: Preset) => void
  skip?: string[]
  active?: string
  disabled?: boolean
}) {
  const presets = useQuery({ queryKey: ['table-presets'], queryFn: api.tablePresets, staleTime: Infinity })
  const list = (presets.data ?? []).filter((p) => !skip.includes(p.name))
  if (!list.length) return null
  return (
    <>
      {list.map((p) => {
        const on = active === p.name
        return (
          <button
            key={p.name}
            type="button"
            aria-pressed={active === undefined ? undefined : on}
            disabled={disabled}
            className={`btn btn-sm max-sm:min-h-[2.7rem] ${on ? 'bg-wash font-semibold' : ''}`}
            onClick={() => onPick(p)}
          >
            {p.name}
          </button>
        )
      })}
    </>
  )
}

function ColumnForm({
  column,
  existing,
  onSave,
  close,
}: {
  column?: Column
  existing: string[]
  onSave: (name: string, instruction: string) => Promise<boolean>
  close: () => void
}) {
  const nameId = useId()
  const instructionId = useId()
  const [name, setName] = useState(column?.name ?? '')
  const [instruction, setInstruction] = useState(column?.instruction ?? '')
  const [busy, setBusy] = useState(false)
  // El servidor usa el nombre como instrucción si esta se deja vacía: aquí se compara igual.
  const rereads = !!column && (instruction.trim() || name.trim()) !== column.instruction
  const ready = !!name.trim() && !busy

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!ready) return
        setBusy(true)
        void onSave(name.trim(), instruction.trim()).then((ok) => {
          if (ok) close()
          else setBusy(false)
        })
      }}
    >
      {!column && (
        <div className="mb-4">
          <p className="label">Columnas habituales</p>
          <div className="flex flex-wrap gap-1.5">
            <PresetButtons
              skip={existing}
              active={name}
              onPick={(p) => {
                setName(p.name)
                setInstruction(p.instruction)
              }}
            />
          </div>
        </div>
      )}
      <label htmlFor={nameId} className="label">
        Nombre
      </label>
      <input
        id={nameId}
        className="field"
        autoFocus
        maxLength={80}
        placeholder="Por ejemplo: Robot o simulador"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <label htmlFor={instructionId} className="label mt-4">
        Qué tiene que sacar de cada paper
      </label>
      <textarea
        id={instructionId}
        className="field"
        rows={3}
        placeholder="Por ejemplo: modelo de robot físico o simulador que usan en los experimentos."
        aria-describedby={`${instructionId}-hint`}
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
      />
      <p id={`${instructionId}-hint`} className="hint mt-1.5">
        Escríbelo con tus palabras, como se lo pedirías a alguien que va a leer todos los papers.
      </p>
      {column && (
        <p className={`mt-3 flex items-start gap-1.5 text-[0.86rem] ${rereads ? 'font-medium text-warn' : 'text-ink-2'}`} role="status">
          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 flex-none" />
          {rereads
            ? 'Has cambiado la instrucción: al guardar se borran las respuestas de esta columna y hay que volver a rellenarla.'
            : 'Si cambias la instrucción, se borran las respuestas de esta columna y hay que volver a rellenarla. Cambiar solo el nombre no toca nada.'}
        </p>
      )}
      <Footer submit={column ? 'Guardar' : 'Añadir columna'} busy={busy} disabled={!name.trim()} onCancel={close} />
    </form>
  )
}

export function ColumnDialog({
  open,
  onOpenChange,
  column,
  existing,
  onSave,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Con columna, edita; sin ella, añade. */
  column?: Column
  /** Nombres de las columnas que ya tiene la tabla. */
  existing: string[]
  onSave: (name: string, instruction: string) => Promise<boolean>
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={column ? 'Editar columna' : 'Añadir columna'}
      description="Una columna es una pregunta que PERFACT responde de cada paper, con la frase literal de la que sale."
    >
      <ColumnForm key={column?.id ?? 'nueva'} column={column} existing={existing} onSave={onSave} close={() => onOpenChange(false)} />
    </Dialog>
  )
}

// --- confirmar ------------------------------------------------------------------------------

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  children,
  confirm,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  children: ReactNode
  confirm: string
  onConfirm: () => Promise<boolean>
}) {
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title}>
      <div className="text-[0.95rem] text-ink-2">{children}</div>
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="btn max-sm:min-h-[2.7rem]" onClick={() => onOpenChange(false)}>
          Cancelar
        </button>
        <button
          type="button"
          className="btn text-danger max-sm:min-h-[2.7rem]"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void onConfirm().then((ok) => {
              setBusy(false)
              if (ok) onOpenChange(false)
            })
          }}
        >
          {busy ? <Spinner /> : <Trash2 />}
          {confirm}
        </button>
      </div>
    </Dialog>
  )
}
