// La tabla de extracción: una fila por paper, una columna por cada cosa que quieres saber.
// Cada celda lleva la frase literal de la que sale; pulsarla la enseña en su sitio.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Download, Ellipsis, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { errorText } from '../components/paper'
import { useSource } from '../components/source'
import { Empty, Loading, Menu, Notice, SourceTag, Spinner, Tip } from '../components/ui'
import { api, type Cell, type Column, type Paper, type Table } from '../lib/api'
import { AddPapersDialog, ColumnDialog, ConfirmDialog, PresetButtons } from './TableDialogs'

export default function TableView() {
  const id = Number(useParams().id)
  const qc = useQueryClient()
  const navigate = useNavigate()
  const key = ['table', id]
  const table = useQuery({
    queryKey: key,
    queryFn: () => api.table(id),
    refetchInterval: (q) => (q.state.data?.progress?.running ? 1500 : false),
  })
  const [dialog, setDialog] = useState<'column' | 'papers' | 'delete' | null>(null)
  const [editing, setEditing] = useState<Column | undefined>()
  const [renaming, setRenaming] = useState<string | null>(null)

  // Toda acción devuelve la tabla nueva: se guarda tal cual y se avisa a la lista.
  async function act(task: () => Promise<Table>): Promise<boolean> {
    try {
      qc.setQueryData(key, await task())
      void qc.invalidateQueries({ queryKey: ['tables'] })
      return true
    } catch (e) {
      toast.error(errorText(e))
      return false
    }
  }

  if (table.isPending) return <Loading label="Abriendo la tabla" />
  if (table.isError)
    return (
      <Notice tone="error" action={<Link to="/tablas" className="btn btn-sm">Volver a Tablas</Link>}>
        {errorText(table.error)}
      </Notice>
    )
  const t = table.data
  const running = !!t.progress?.running

  return (
    <div>
      <Link to="/tablas" className="hint inline-flex items-center gap-1 hover:text-ink">
        <ArrowLeft className="size-3.5" aria-hidden /> Tablas
      </Link>
      <header className="mt-2 mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        {renaming != null ? (
          <form
            className="flex min-w-0 flex-1 gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              const name = renaming.trim()
              if (name) void act(() => api.renameTable(id, name)).then(() => setRenaming(null))
            }}
          >
            <input className="field read max-w-md text-[1.3rem]" aria-label="Nombre de la tabla" autoFocus value={renaming} onChange={(e) => setRenaming(e.target.value)} />
            <button className="btn btn-primary">Guardar</button>
            <button type="button" className="btn" onClick={() => setRenaming(null)}>
              Cancelar
            </button>
          </form>
        ) : (
          <h1 className="read flex min-w-0 items-center gap-2 text-[1.9rem] leading-tight font-[560]">
            <span className="min-w-0 break-words">{t.name}</span>
            <Tip label="Cambiar el nombre">
              <button className="btn btn-ghost btn-icon btn-sm" aria-label="Cambiar el nombre" onClick={() => setRenaming(t.name)}>
                <Pencil />
              </button>
            </Tip>
          </h1>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {(t.pending > 0 || running) && t.columns.length > 0 && (
            <button className="btn btn-primary" disabled={running} onClick={() => void act(() => api.fillTable(id))}>
              {running ? <Spinner /> : <Play />}
              {running ? `Leyendo… ${t.progress!.done} de ${t.progress!.total} papers` : `Rellenar ${t.pending} ${t.pending === 1 ? 'celda' : 'celdas'}`}
            </button>
          )}
          <button
            className="btn"
            onClick={() => {
              setEditing(undefined)
              setDialog('column')
            }}
          >
            <Plus />
            Columna
          </button>
          <button className="btn" onClick={() => setDialog('papers')}>
            <Plus />
            Papers
          </button>
          <Menu
            trigger={
              <button className="btn btn-icon" aria-label="Más acciones de la tabla">
                <Ellipsis />
              </button>
            }
            items={[
              { label: 'Descargar CSV', icon: <Download />, href: api.tableCsvUrl(id), download: true },
              { label: 'Borrar la tabla', icon: <Trash2 />, danger: true, onSelect: () => setDialog('delete') },
            ]}
          />
        </div>
      </header>

      {running && (
        <div className="mb-4 h-[3px] bg-rule" role="progressbar" aria-valuemin={0} aria-valuemax={t.progress!.total} aria-valuenow={t.progress!.done}>
          <div className="h-full bg-ink transition-[width] duration-300" style={{ width: `${(t.progress!.done / Math.max(1, t.progress!.total)) * 100}%` }} />
        </div>
      )}
      {t.progress?.error && (
        <div className="mb-4">
          <Notice tone="error">La lectura se ha parado: {t.progress.error} Lo ya rellenado está guardado.</Notice>
        </div>
      )}

      {t.rows.length === 0 ? (
        <Empty title="Esta tabla no tiene papers.">
          <button className="btn mt-2" onClick={() => setDialog('papers')}>
            <Plus />
            Añadir papers
          </button>
        </Empty>
      ) : t.columns.length === 0 ? (
        <Empty title="¿Qué quieres saber de cada paper?">
          <p>Añade una columna con tu pregunta, o empieza por una de estas.</p>
          <div className="mt-3">
            <PresetButtons onPick={(p) => void act(() => api.addColumn(id, p.name, p.instruction))} />
          </div>
        </Empty>
      ) : (
        <div className="max-h-[calc(100dvh-13rem)] overflow-auto border border-rule-strong max-lg:max-h-none">
          <table className="w-max min-w-full border-collapse text-left">
            <thead>
              <tr>
                <th scope="col" className="sticky top-0 left-0 z-20 w-44 min-w-44 border-r border-b border-rule-strong bg-wash px-3 py-2 text-[0.86rem] font-semibold sm:w-64 sm:min-w-64">
                  Paper
                </th>
                {t.columns.map((c) => (
                  <th key={c.id} scope="col" className="sticky top-0 z-10 w-60 min-w-60 border-b border-l border-rule-strong bg-wash px-3 py-1.5 align-top text-[0.86rem] font-semibold">
                    <div className="flex items-start justify-between gap-1">
                      <Tip label={c.instruction}>
                        <span className="py-1">{c.name}</span>
                      </Tip>
                      <Menu
                        trigger={
                          <button className="btn btn-ghost btn-icon btn-sm -mr-1.5" aria-label={`Acciones de la columna ${c.name}`}>
                            <Ellipsis />
                          </button>
                        }
                        items={[
                          {
                            label: 'Editar',
                            icon: <Pencil />,
                            onSelect: () => {
                              setEditing(c)
                              setDialog('column')
                            },
                          },
                          { label: 'Borrar la columna', icon: <Trash2 />, danger: true, onSelect: () => void act(() => api.deleteColumn(id, c.id)) },
                        ]}
                      />
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {t.rows.map((row) => (
                <tr key={row.paper.id} className="align-top">
                  <th scope="row" className="sticky left-0 z-10 w-44 min-w-44 border-r border-b border-rule bg-paper px-3 py-2.5 font-normal sm:w-64 sm:min-w-64">
                    <Link to={`/paper/${row.paper.id}`} className="read line-clamp-4 text-[0.98rem] leading-snug font-[560] hover:underline hover:decoration-rule-strong hover:underline-offset-3">
                      {row.paper.title}
                    </Link>
                    <p className="hint mt-1">{row.paper.label}</p>
                    <div className="mt-1.5 flex items-center justify-between gap-1">
                      <SourceTag source={row.paper.fulltext ? 'fulltext' : 'abstract'} short />
                      <Tip label="Quitar de la tabla">
                        <button className="btn btn-ghost btn-icon btn-sm text-ink-3" aria-label={`Quitar de la tabla: ${row.paper.title}`} onClick={() => void act(() => api.tableRemovePaper(id, row.paper.id))}>
                          <Trash2 />
                        </button>
                      </Tip>
                    </div>
                  </th>
                  {t.columns.map((c) => (
                    <td key={c.id} className="w-60 min-w-60 border-b border-l border-rule px-3 py-2.5">
                      <CellView cell={row.cells[String(c.id)]} column={c} paper={row.paper} reading={running} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ColumnDialog
        open={dialog === 'column'}
        onOpenChange={(o) => setDialog(o ? 'column' : null)}
        column={editing}
        existing={t.columns.filter((c) => c.id !== editing?.id).map((c) => c.name)}
        onSave={(name, instruction) => act(() => (editing ? api.updateColumn(id, editing.id, name, instruction) : api.addColumn(id, name, instruction)))}
      />
      <AddPapersDialog
        open={dialog === 'papers'}
        onOpenChange={(o) => setDialog(o ? 'papers' : null)}
        present={new Set(t.rows.map((r) => r.paper.id))}
        onAdd={(ids) => act(() => api.tableAddPapers(id, ids))}
      />
      <ConfirmDialog
        open={dialog === 'delete'}
        onOpenChange={(o) => setDialog(o ? 'delete' : null)}
        title="¿Borrar esta tabla?"
        confirm="Borrar"
        onConfirm={async () => {
          try {
            await api.deleteTable(id)
            void qc.invalidateQueries({ queryKey: ['tables'] })
            navigate('/tablas')
            return true
          } catch (e) {
            toast.error(errorText(e))
            return false
          }
        }}
      >
        Se borran sus columnas y lo extraído. Los papers siguen en la biblioteca.
      </ConfirmDialog>
    </div>
  )
}

function CellView({ cell, column, paper, reading }: { cell?: Cell; column: Column; paper: Paper; reading: boolean }) {
  const open = useSource()
  if (!cell) return <span className="text-ink-3">{reading ? 'Leyendo…' : '—'}</span>
  const extra = (
    <>
      {cell.stale && <span className="tag mt-1.5">Desactualizada</span>}
      {cell.prev_value && cell.prev_value !== cell.value && (
        <p className="mt-1.5 text-[0.82rem] text-ink-3">
          Antes{cell.prev_source === 'abstract' ? ', con el resumen' : ''}: <span className="read line-through decoration-rule-strong">{cell.prev_value}</span>
        </p>
      )}
    </>
  )
  if (cell.status === 'done' && cell.quote && cell.source)
    return (
      <>
        <button
          className="group block w-full text-left"
          aria-label={`${column.name}: ${cell.value}. Ver la frase en el texto.`}
          onClick={() =>
            open({
              paper,
              claim: `${column.name}: ${cell.value}`,
              quote: { quote: cell.quote!, source: cell.source!, page: cell.locator?.page ?? null, section: null, chunk_id: null, locator: cell.locator ?? {} },
            })
          }
        >
          <span className="read block text-[0.98rem] leading-snug group-hover:underline group-hover:decoration-rule-strong group-hover:underline-offset-3">{cell.value}</span>
          <span className="mt-1.5 inline-block">
            <SourceTag source={cell.source} page={cell.locator?.page} short />
          </span>
        </button>
        {extra}
      </>
    )
  if (cell.status === 'rejected')
    return (
      <>
        <Tip label="Claude contestó, pero su cita no estaba tal cual en el texto, así que la he descartado.">
          <span className="text-[0.9rem] text-ink-3 underline decoration-dotted underline-offset-3">Sin cita comprobable</span>
        </Tip>
        {extra}
      </>
    )
  if (cell.status === 'error') return <span className="text-[0.9rem] text-danger">Error al leer. Vuelve a rellenar.</span>
  return (
    <>
      <span className="text-[0.9rem] text-ink-3">No lo dice{paper.fulltext ? '' : ' el resumen'}</span>
      {extra}
    </>
  )
}
