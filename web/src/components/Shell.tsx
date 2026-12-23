import { useQuery } from '@tanstack/react-query'
import { Bell, Ellipsis, Library, MessageCircleQuestion, Moon, PenLine, Settings, Sun, Table2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { api, type Status } from '../lib/api'
import { Logo } from './marks'
import { Menu, Tip } from './ui'

const NAV = [
  { to: '/', label: 'Escribir', icon: PenLine, match: ['/'] },
  { to: '/preguntar', label: 'Preguntar', icon: MessageCircleQuestion, match: ['/preguntar', '/pregunta', '/buscar'] },
  { to: '/biblioteca', label: 'Biblioteca', icon: Library, match: ['/biblioteca', '/paper', '/faltan', '/grafo'], badge: 'wanted' as const },
  { to: '/tablas', label: 'Tablas', icon: Table2, match: ['/tablas'] },
  { to: '/alertas', label: 'Alertas', icon: Bell, match: ['/alertas'], badge: 'alerts_unseen' as const },
]

// Vistas hermanas: comparten entrada en el menú y se cambian con estas pestañas.
const SIBLINGS: { to: string; label: string; badge?: 'wanted' }[][] = [
  [
    { to: '/preguntar', label: 'Preguntar' },
    { to: '/buscar', label: 'Buscar papers' },
  ],
  [
    { to: '/biblioteca', label: 'Tus papers' },
    { to: '/faltan', label: 'PDF que faltan', badge: 'wanted' },
    { to: '/grafo', label: 'Grafo de citas' },
  ],
]

function Siblings({ path, status }: { path: string; status?: Status }) {
  const group = SIBLINGS.find((g) => g.some((s) => s.to === path))
  if (!group) return null
  return (
    <nav aria-label="En esta sección" className="mx-auto mb-6 flex max-w-4xl gap-1 overflow-x-auto border-b border-rule">
      {group.map((s) => (
        <NavLink
          key={s.to}
          to={s.to}
          end
          className={({ isActive: on }) =>
            `-mb-px flex min-h-11 flex-none items-center gap-1.5 border-b-2 px-2.5 text-[0.93rem] ${on ? 'border-pencil font-semibold text-ink' : 'border-transparent text-ink-2 hover:text-ink'}`
          }
        >
          {s.label}
          {s.badge && !!status?.[s.badge] && <span className="hint tabular-nums">{status[s.badge]}</span>}
        </NavLink>
      ))}
    </nav>
  )
}

function isActive(path: string, match: string[]) {
  return match.some((m) => (m === '/' ? path === '/' : path === m || path.startsWith(m + '/')))
}

export function useStatus() {
  return useQuery({ queryKey: ['status'], queryFn: api.status, refetchInterval: 15_000 })
}

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    localStorage.setItem('perfact-theme', dark ? 'dark' : 'light')
  }, [dark])
  return [dark, setDark] as const
}

function Badge({ n }: { n: number }) {
  if (!n) return null
  return (
    <span className="ml-auto min-w-5 rounded-xs bg-ink px-1 text-center text-[0.72rem] leading-5 font-semibold text-paper tabular-nums">
      {n > 99 ? '99+' : n}
    </span>
  )
}

/** Cuánto de la cuota de la hora se ha gastado; avisa si la suscripción está en pausa. */
function Usage({ status }: { status?: Status }) {
  if (!status) return null
  const c = status.claude
  const paused = c.paused_until && c.paused_until * 1000 > Date.now()
  const pct = Math.min(100, (c.calls_last_hour / Math.max(1, c.max_calls_per_hour)) * 100)
  return (
    <NavLink to="/ajustes" className="block rounded-sm px-2.5 py-2 text-[0.8rem] text-ink-2 hover:bg-sheet">
      {paused ? (
        <span className="font-medium text-warn">
          Claude en pausa hasta las{' '}
          {new Date(c.paused_until! * 1000).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}
        </span>
      ) : (
        <>
          <span className="flex justify-between tabular-nums">
            <span>Claude, esta hora</span>
            <span>
              {c.calls_last_hour}/{c.max_calls_per_hour}
            </span>
          </span>
          <span className="mt-1.5 block h-[3px] bg-rule-strong" aria-hidden>
            <span className="block h-full bg-ink-2" style={{ width: `${pct}%` }} />
          </span>
        </>
      )}
    </NavLink>
  )
}

// La demo pública (demo/) es esta misma web con una API simulada: que nadie tome sus papers por papers de verdad.
const DEMO = import.meta.env.MODE === 'demo'

function DemoNote() {
  return (
    <p className="rounded-sm border border-rule-strong bg-sheet px-2.5 py-2 text-[0.8rem] text-ink-2">
      <strong className="font-semibold text-ink">Demo.</strong> Los papers, los datos y las respuestas son inventados.{' '}
      <a className="link" target="_top" href={`${import.meta.env.BASE_URL}../#instalar`}>
        Instalar PERFACT
      </a>
    </p>
  )
}

function Wordmark() {
  return (
    <NavLink to="/" className="flex items-center rounded-sm px-2.5" aria-label="PERFACT, inicio">
      <Logo className="h-[3.1rem] w-auto" />
    </NavLink>
  )
}

export function Shell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const { data: status } = useStatus()
  const [dark, setDark] = useTheme()
  const ThemeIcon = dark ? Sun : Moon
  const themeLabel = dark ? 'Tema claro' : 'Tema oscuro'

  // Sube arriba al cambiar de vista (no al cambiar de ancla o de query).
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])

  const mobileMain = NAV.filter((n) => ['Escribir', 'Preguntar', 'Biblioteca', 'Tablas'].includes(n.label))
  const mobileMore = NAV.filter((n) => !mobileMain.includes(n))
  const moreActive = mobileMore.some((n) => isActive(pathname, n.match)) || pathname === '/ajustes'
  const moreBadge = status?.alerts_unseen ?? 0

  return (
    <div id="app-shell" className="min-h-dvh lg:grid lg:grid-cols-[13.25rem_minmax(0,1fr)]">
      <a href="#contenido" className="btn btn-primary sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50">
        Saltar al contenido
      </a>

      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-rule px-2.5 py-4 lg:flex">
        <Wordmark />
        <nav className="mt-6 flex flex-col gap-0.5" aria-label="Principal">
          {NAV.map((n) => {
            const active = isActive(pathname, n.match)
            return (
              <NavLink
                key={n.to}
                to={n.to}
                aria-current={active ? 'page' : undefined}
                className={`flex items-center gap-2.5 rounded-sm px-2.5 py-[0.42rem] text-[0.93rem] transition-colors duration-150 ${
                  active ? 'bg-sheet font-semibold text-ink' : 'text-ink-2 hover:bg-sheet hover:text-ink'
                }`}
              >
                <n.icon className="size-4 flex-none" aria-hidden />
                {n.label}
                {n.badge && <Badge n={status?.[n.badge] ?? 0} />}
              </NavLink>
            )
          })}
        </nav>
        <div className="mt-auto flex flex-col gap-1">
          {DEMO && <DemoNote />}
          <Usage status={status} />
          <div className="flex items-center gap-1 border-t border-rule pt-2">
            <NavLink
              to="/ajustes"
              className={`flex flex-1 items-center gap-2.5 rounded-sm px-2.5 py-[0.42rem] text-[0.93rem] ${
                pathname === '/ajustes' ? 'bg-sheet font-semibold' : 'text-ink-2 hover:bg-sheet hover:text-ink'
              }`}
            >
              <Settings className="size-4" aria-hidden />
              Ajustes
            </NavLink>
            <Tip label={themeLabel}>
              <button className="btn btn-ghost btn-icon btn-sm" aria-label={themeLabel} onClick={() => setDark(!dark)}>
                <ThemeIcon />
              </button>
            </Tip>
          </div>
        </div>
      </aside>

      <header className="flex items-center justify-between border-b border-rule px-3 py-2 lg:hidden">
        <Wordmark />
        <button className="btn btn-ghost btn-icon" aria-label={themeLabel} onClick={() => setDark(!dark)}>
          <ThemeIcon />
        </button>
      </header>

      <main id="contenido" className="min-w-0 bg-sheet px-4 pt-6 pb-28 sm:px-8 lg:px-10 lg:pt-9 lg:pb-16">
        {DEMO && (
          <div className="mb-5 lg:hidden">
            <DemoNote />
          </div>
        )}
        <Siblings path={pathname} status={status} />
        {children}
      </main>

      <nav
        aria-label="Principal"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-rule-strong bg-sheet pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        {mobileMain.map((n) => {
          const active = isActive(pathname, n.match)
          const badge = n.badge ? (status?.[n.badge] ?? 0) : 0
          return (
            <NavLink
              key={n.to}
              to={n.to}
              aria-current={active ? 'page' : undefined}
              className={`relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[0.7rem] ${
                active ? 'font-semibold text-ink' : 'text-ink-2'
              }`}
            >
              <n.icon className="size-5" aria-hidden />
              {n.label}
              {badge > 0 && (
                <span className="absolute top-1.5 left-[calc(50%+0.45rem)] min-w-4 rounded-xs bg-ink px-1 text-center text-[0.65rem] leading-4 font-semibold text-paper">
                  {badge}
                </span>
              )}
              {active && <span className="absolute inset-x-5 top-0 h-0.5 bg-pencil" aria-hidden />}
            </NavLink>
          )
        })}
        <Menu
          trigger={
            <button
              className={`relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[0.7rem] ${
                moreActive ? 'font-semibold text-ink' : 'text-ink-2'
              }`}
            >
              <Ellipsis className="size-5" aria-hidden />
              Más
              {moreBadge > 0 && (
                <span className="absolute top-1.5 left-[calc(50%+0.45rem)] min-w-4 rounded-xs bg-ink px-1 text-center text-[0.65rem] leading-4 font-semibold text-paper">
                  {moreBadge}
                </span>
              )}
              {moreActive && <span className="absolute inset-x-5 top-0 h-0.5 bg-pencil" aria-hidden />}
            </button>
          }
          items={[
            ...mobileMore.map((n) => ({
              label: n.badge && status?.[n.badge] ? `${n.label} (${status[n.badge]})` : n.label,
              icon: <n.icon />,
              onSelect: () => navigate(n.to),
            })),
            { label: 'Ajustes', icon: <Settings />, onSelect: () => navigate('/ajustes') },
          ]}
        />
      </nav>
    </div>
  )
}
