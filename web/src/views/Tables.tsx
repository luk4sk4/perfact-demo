import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { errorText } from '../components/paper'
import { Empty, Loading, Notice, PageHeader } from '../components/ui'
import { api, num, when } from '../lib/api'
import { NewTableDialog } from './TableDialogs'

const plural = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`

export default function Tables() {
  const tables = useQuery({ queryKey: ['tables'], queryFn: api.tables })
  const [creating, setCreating] = useState(false)
  const list = tables.data ?? []

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Tablas" sub="Compara tus papers dato a dato: una fila por paper y una columna por cada cosa que quieres saber de todos.">
        <button className="btn btn-primary max-sm:min-h-[2.7rem]" onClick={() => setCreating(true)}>
          <Plus />
          Nueva tabla
        </button>
      </PageHeader>

      {tables.isPending ? (
        <Loading label="Cargando tus tablas" />
      ) : tables.isError ? (
        <Notice
          tone="error"
          action={
            <button className="btn btn-sm" onClick={() => void tables.refetch()}>
              Reintentar
            </button>
          }
        >
          No he podido cargar las tablas. {errorText(tables.error)}
        </Notice>
      ) : list.length === 0 ? (
        <Empty title="Todavía no tienes ninguna tabla.">
          <p>
            Una tabla tiene una fila por paper y una columna por cada pregunta que quieres responder de todos ellos, por ejemplo
            «¿Qué robot usan?». Cada celda lleva la frase literal del paper de la que sale, para que puedas comprobarla.
          </p>
          <button className="btn mt-4 max-sm:min-h-[2.7rem]" onClick={() => setCreating(true)}>
            <Plus />
            Crear la primera
          </button>
        </Empty>
      ) : (
        <ul className="rule-t">
          {list.map((t) => (
            <li key={t.id} className="rule-b">
              <Link
                to={`/tablas/${t.id}`}
                className="group -mx-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 rounded-sm px-2 py-3.5 transition-colors duration-150 hover:bg-wash"
              >
                <span className="read min-w-0 text-[1.15rem] leading-snug font-[560] [overflow-wrap:anywhere] group-hover:underline group-hover:decoration-rule-strong group-hover:underline-offset-3">
                  {t.name}
                </span>
                <span className="hint tabular-nums">
                  {plural(t.papers, 'paper', 'papers')} · {plural(t.columns, 'columna', 'columnas')} · {when(t.created_at)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <NewTableDialog open={creating} onOpenChange={setCreating} />
    </div>
  )
}
