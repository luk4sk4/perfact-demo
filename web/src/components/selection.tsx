// Elegir varios papers de una lista y hacer algo con todos: tabla, RIS o Zotero.
import { useQueryClient } from '@tanstack/react-query'
import { Download, Send, Table2, X } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { api, type Paper } from '../lib/api'
import { errorText } from './paper'

export function useSelection() {
  const [ids, setIds] = useState<Set<number>>(new Set())
  return {
    ids,
    has: (id: number) => ids.has(id),
    toggle: (id: number) =>
      setIds((old) => {
        const next = new Set(old)
        if (!next.delete(id)) next.add(id)
        return next
      }),
    clear: () => setIds(new Set()),
  }
}

export function Pick({ paper, sel }: { paper: Paper; sel: ReturnType<typeof useSelection> }) {
  return (
    <input
      type="checkbox"
      className="mt-1.5 size-4 flex-none accent-ink"
      aria-label={`Elegir: ${paper.title}`}
      checked={sel.has(paper.id)}
      onChange={() => sel.toggle(paper.id)}
    />
  )
}

/** Barra que aparece abajo al elegir papers. */
export function SelectionBar({ sel, tableName }: { sel: ReturnType<typeof useSelection>; tableName: string }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const ids = [...sel.ids]
  if (!ids.length) return null

  async function run(task: () => Promise<void>) {
    setBusy(true)
    try {
      await task()
    } catch (e) {
      toast.error(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="sticky bottom-16 z-20 mt-4 flex flex-wrap items-center gap-2 border border-ink bg-sheet px-3 py-2 lg:bottom-4" role="region" aria-label="Papers elegidos">
      <span className="mr-auto text-[0.9rem] font-semibold tabular-nums">
        {ids.length} {ids.length === 1 ? 'elegido' : 'elegidos'}
      </span>
      <button
        className="btn btn-primary btn-sm"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            const t = await api.createTable(tableName.slice(0, 80), ids)
            void qc.invalidateQueries({ queryKey: ['tables'] })
            navigate(`/tablas/${t.id}`)
          })
        }
      >
        <Table2 />
        Crear tabla
      </button>
      <a className="btn btn-sm" href={api.exportUrl(ids, 'ris')} download>
        <Download />
        RIS
      </a>
      <a className="btn btn-sm" href={api.exportUrl(ids, 'bibtex')} download>
        <Download />
        BibTeX
      </a>
      <button
        className="btn btn-sm"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            const r = await api.zoteroSend(ids)
            toast.success(`${r.sent} enviados a Zotero.`)
          })
        }
      >
        <Send />
        Zotero
      </button>
      <button className="btn btn-ghost btn-icon btn-sm" aria-label="Quitar la selección" onClick={sel.clear}>
        <X />
      </button>
    </div>
  )
}

export const ZOTERO_HELP =
  'Abre Zotero y, en Zotero → Ajustes → Avanzado, activa «Permitir que otras aplicaciones de este equipo se comuniquen con Zotero».'
