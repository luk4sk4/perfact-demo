import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { errorText } from '../components/paper'
import { ZOTERO_HELP } from '../components/selection'
import { useStatus } from '../components/Shell'
import { Loading, Notice, PageHeader, Spinner } from '../components/ui'
import { forgetHere, syncNow } from '../write/sync'
import { api, num, type Settings as SettingsT } from '../lib/api'

const MODELS = ['haiku', 'sonnet', 'opus']

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rule-t grid gap-x-10 gap-y-4 py-7 md:grid-cols-[13rem_minmax(0,1fr)]">
      <h2 className="text-[1.05rem] font-semibold">{title}</h2>
      <div className="flex max-w-xl flex-col gap-4">{children}</div>
    </section>
  )
}

function Field({ label, hint, children, id }: { label: string; hint?: ReactNode; children: ReactNode; id: string }) {
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {children}
      {hint && <p className="hint mt-1">{hint}</p>}
    </div>
  )
}

function zoteroText(z?: Awaited<ReturnType<typeof api.zoteroStatus>>) {
  if (!z) return 'Comprobando…'
  if (z.problem) return z.problem
  if (z.account !== undefined) {
    if (z.running && z.local_api) return `Conectado a la cuenta «${z.account}» de zotero.org: puedes enviar y sincronizar.`
    return `Conectado a la cuenta «${z.account}» de zotero.org, pero a la clave le falta permiso para ${z.running ? 'leer tu biblioteca y sus archivos' : 'escribir'}.`
  }
  if (!z.running) return 'Zotero no está abierto en el ordenador de PERFACT.'
  return z.local_api
    ? 'Zotero está abierto y deja leer su biblioteca: puedes enviar y sincronizar.'
    : 'Zotero está abierto: puedes enviarle papers. Para sincronizar sus PDF falta un permiso.'
}

export default function Settings() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['settings'], queryFn: api.settings })
  const status = useStatus().data
  const zotero = useQuery({ queryKey: ['zotero'], queryFn: api.zoteroStatus, staleTime: 30_000 })
  const [form, setForm] = useState<SettingsT | null>(null)
  // Las claves nunca vuelven del servidor: aquí solo vive lo que se acaba de teclear.
  const [keys, setKeys] = useState<{ openalex_api_key?: string; s2_api_key?: string; zotero_api_key?: string }>({})

  useEffect(() => {
    if (settings.data) setForm(settings.data)
  }, [settings.data])

  const collections = useQuery({ queryKey: ['zotero', 'collections'], queryFn: api.zoteroCollections, enabled: !!settings.data?.zotero_api_key, staleTime: 60_000 })
  const session = useQuery({ queryKey: ['session'], queryFn: api.session })
  const logout = useMutation({
    mutationFn: async () => {
      if (!(await syncNow())) throw new Error('No he podido guardar tus textos en PERFACT, así que no los quito de aquí. Inténtalo otra vez.')
      await api.logout()
      forgetHere()
      location.assign(import.meta.env.BASE_URL)
    },
    onError: (e) => toast.error(errorText(e)),
  })

  const save = useMutation({
    mutationFn: () => api.saveSettings({ ...form!, ...keys }),
    onSuccess: (s) => {
      qc.setQueryData(['settings'], s)
      setKeys({})
      void qc.invalidateQueries({ queryKey: ['status'] })
      void qc.invalidateQueries({ queryKey: ['zotero'] })
      toast.success('Ajustes guardados.')
    },
    onError: (e) => toast.error(errorText(e)),
  })

  if (settings.isPending || !form) return settings.isError ? <Notice tone="error">{errorText(settings.error)}</Notice> : <Loading />
  const saved = settings.data!
  const set = <K extends keyof SettingsT>(k: K, v: SettingsT[K]) => setForm({ ...form, [k]: v })
  const dirty = JSON.stringify(form) !== JSON.stringify(saved) || Object.keys(keys).length > 0
  const proxyBad = !!form.proxy_template && !/^https?:\/\//.test(form.proxy_template)
  const c = status?.claude
  const oa = status?.openalex
  const money = (v: number) => `$${v.toFixed(2).replace('.', ',')}`

  const numberField = (k: 'concurrency' | 'max_calls_per_hour' | 'papers_per_question' | 'writing_papers_per_topic', label: string, min: number, max: number, hint: string) => (
    <Field id={k} label={label} hint={hint}>
      <input id={k} type="number" min={min} max={max} className="field max-w-32 tabular-nums" value={form[k]} onChange={(e) => set(k, Math.max(min, Math.min(max, Number(e.target.value) || min)))} />
    </Field>
  )
  const modelField = (k: 'model_fast' | 'model_smart', label: string, hint: string) => (
    <Field id={k} label={label} hint={hint}>
      <select id={k} className="field max-w-48" value={form[k]} onChange={(e) => set(k, e.target.value)}>
        {[...new Set([...MODELS, form[k]])].map((m) => (
          <option key={m}>{m}</option>
        ))}
      </select>
    </Field>
  )
  const keyField = (k: 'openalex_api_key' | 's2_api_key' | 'zotero_api_key', label: string, hint: ReactNode) => (
    <Field id={k} label={label} hint={hint}>
      <div className="flex gap-2">
        <input
          id={k}
          type="password"
          autoComplete="off"
          className="field"
          placeholder={saved[k] && keys[k] === undefined ? 'Guardada' : 'Sin clave'}
          value={keys[k] ?? ''}
          onChange={(e) => setKeys({ ...keys, [k]: e.target.value })}
        />
        {saved[k] && keys[k] !== '' && (
          <button type="button" className="btn" onClick={() => setKeys({ ...keys, [k]: '' })}>
            Quitar
          </button>
        )}
      </div>
      {keys[k] === '' && saved[k] && <p className="mt-1 text-[0.84rem] text-warn">Se quitará al guardar.</p>}
    </Field>
  )

  return (
    <form
      className="mx-auto max-w-4xl"
      onSubmit={(e) => {
        e.preventDefault()
        if (dirty && !proxyBad) save.mutate()
      }}
    >
      <PageHeader title="Ajustes">
        <button className="btn btn-primary" disabled={!dirty || proxyBad || save.isPending}>
          {save.isPending && <Spinner />}
          Guardar
        </button>
      </PageHeader>

      <Section title="Claude">
        <p className="text-[0.94rem] text-ink-2">
          PERFACT llama a Claude con tu sesión de Claude Code, es decir, con tu suscripción y sin clave de API. Si avisa de que no has iniciado sesión, abre
          una terminal y ejecuta <code className="rounded-xs bg-wash px-1 py-0.5 text-[0.85em]">claude auth login</code>.
        </p>
        {c && (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 border border-rule bg-sheet p-3.5 text-[0.9rem] tabular-nums sm:grid-cols-4">
            {[
              ['Esta hora', `${c.calls_last_hour} de ${c.max_calls_per_hour}`],
              ['Hoy', `${num(c.calls_last_day)} llamadas`],
              ['Tokens hoy', `${num(Math.round((c.input_tokens_day + c.output_tokens_day) / 1000))} mil`],
              ['Respuestas reutilizadas sin gastar', num(c.cached_answers)],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="hint">{k}</dt>
                <dd className="font-semibold">{v}</dd>
              </div>
            ))}
          </dl>
        )}
        {c?.paused_until && c.paused_until * 1000 > Date.now() && (
          <Notice tone="warn">
            En pausa hasta las {new Date(c.paused_until * 1000).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}. {c.pause_reason}
          </Notice>
        )}
        {modelField('model_fast', 'Modelo rápido', 'Lee cada paper y rellena las tablas. Es el que más llamadas hace.')}
        {modelField('model_smart', 'Modelo cuidadoso', 'Redacta la respuesta, comprueba las citas y explica ecuaciones.')}
        {numberField('papers_per_question', 'Papers por pregunta', 4, 30, 'Más papers: mejor respuesta, más espera y más cuota.')}
        {numberField('writing_papers_per_topic', 'Papers por tema al buscar fuentes', 2, 25, 'En Escribir. Un texto tiene hasta 4 temas. Bájalo para ir más rápido y gastar menos cuota.')}
        {numberField('concurrency', 'Llamadas a la vez', 1, 16, 'Cuántos papers se leen en paralelo.')}
        {numberField('max_calls_per_hour', 'Tope de llamadas por hora', 10, 2000, 'Al llegar, PERFACT espera en vez de gastar tu límite de uso. Lo ya analizado no cuenta: sale de la caché.')}
        <Field id="language" label="Idioma de las respuestas">
          <select id="language" className="field max-w-48" value={form.language} onChange={(e) => set('language', e.target.value)}>
            <option value="es">Español</option>
            <option value="en">Inglés</option>
          </select>
        </Field>
      </Section>

      <Section title="Acceso por la universidad">
        <Field
          id="proxy"
          label="Prefijo del proxy de tu biblioteca"
          hint={
            <>
              Si tu biblioteca te da un prefijo como <span className="break-all">https://proxy.tu-universidad.es/login?url=</span>, pégalo y cada paper tendrá un
              enlace «Por la universidad». Puedes usar {'{url}'} para marcar dónde va la dirección. Si no lo tiene, con la VPN de tu universidad el enlace directo ya funciona.
            </>
          }
        >
          <input id="proxy" className="field" inputMode="url" placeholder="Vacío: sin enlace por proxy" value={form.proxy_template} aria-invalid={proxyBad} onChange={(e) => set('proxy_template', e.target.value.trim())} />
          {proxyBad && <p className="mt-1 text-[0.84rem] text-danger">Tiene que empezar por http:// o https://.</p>}
        </Field>
        <Field
          id="contact"
          label="Correo de contacto para Unpaywall"
          hint="Opcional. Unpaywall, el buscador de copias en abierto que más encuentra, pide un correo de contacto en cada consulta; no hace falta cuenta. Sin él, «Buscar PDF abierto» sigue preguntando a OpenAlex, arXiv y Semantic Scholar."
        >
          <input id="contact" className="field" type="email" autoComplete="off" placeholder="Vacío: sin Unpaywall" value={form.contact_email} onChange={(e) => set('contact_email', e.target.value.trim())} />
        </Field>
      </Section>

      <Section title="Fuentes">
        {oa?.limit_usd != null && oa.remaining_usd != null && (
          <p className="text-[0.94rem] text-ink-2 tabular-nums">
            OpenAlex: quedan {money(oa.remaining_usd)} de {money(oa.limit_usd)} de la cuota gratuita de hoy.
          </p>
        )}
        {keyField('openalex_api_key', 'Clave de OpenAlex', 'Sin clave hay cuota para unas 30 preguntas al día. La clave es gratis en openalex.org y la multiplica por diez.')}
        {keyField('s2_api_key', 'Clave de Semantic Scholar', 'Opcional. Sin clave Semantic Scholar rechaza las búsquedas, así que no se usa.')}
      </Section>

      <Section title="Zotero">
        <p className="text-[0.94rem]" role="status">
          {zoteroText(zotero.data)}
        </p>
        {keyField('zotero_api_key', 'Clave de zotero.org', (
          <>
            Con ella PERFACT usa tu cuenta de Zotero, también desde un equipo sin el programa. Créala en{' '}
            <a className="link" href="https://www.zotero.org/settings/keys/new" target="_blank" rel="noreferrer">zotero.org/settings/keys</a>
            : marca «Allow library access», «Allow file access» y «Allow write access». Solo llegan los PDF subidos a zotero.org.
          </>
        ))}
        {saved.zotero_api_key ? (
          <Field
            id="zotero_collection"
            label="Colección para lo que envíes"
            hint={collections.isError ? errorText(collections.error) : 'Los papers aparecen en tu Zotero cuando se sincroniza.'}
          >
            <select id="zotero_collection" className="field max-w-sm" value={form.zotero_collection} onChange={(e) => set('zotero_collection', e.target.value)}>
              <option value="">Ninguna: solo en «Mi biblioteca»</option>
              {form.zotero_collection && !collections.data?.some((x) => x.key === form.zotero_collection) && (
                <option value={form.zotero_collection}>{collections.isPending ? 'Cargando…' : 'La que elegiste, que ya no encuentro'}</option>
              )}
              {collections.data?.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.name}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <>
            {zotero.data && !(zotero.data.running && zotero.data.local_api) && <p className="hint">{ZOTERO_HELP}</p>}
            <Field id="zotero" label="Dirección del Zotero de este ordenador" hint="No hace falta cambiarla salvo que hayas movido el puerto.">
              <input id="zotero" className="field max-w-sm" value={form.zotero_url} onChange={(e) => set('zotero_url', e.target.value.trim())} />
            </Field>
          </>
        )}
      </Section>

      {session.data?.password && (
        <Section title="Sesión">
          <p className="text-[0.94rem] text-ink-2">Este navegador recuerda la contraseña 90 días. Al salir también se quitan de él tus textos, que siguen en PERFACT.</p>
          <button type="button" className="btn self-start" disabled={logout.isPending} onClick={() => logout.mutate()}>
            {logout.isPending && <Spinner />}
            Salir en este navegador
          </button>
        </Section>
      )}
    </form>
  )
}
