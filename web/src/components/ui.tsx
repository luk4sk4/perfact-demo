// Piezas pequeñas compartidas. Lo interactivo difícil (foco, teclado, posición) sale de Base UI.
import { Dialog as BDialog } from '@base-ui/react/dialog'
import { Menu as BMenu } from '@base-ui/react/menu'
import { Tooltip as BTooltip } from '@base-ui/react/tooltip'
import { AlertTriangle, Check, CircleSlash, FileText, HelpCircle, Loader2, ScrollText, Split, X } from 'lucide-react'
import type { ReactElement, ReactNode } from 'react'
import type { Source, Stance } from '../lib/api'

export function Spinner({ className = '' }: { className?: string }) {
  return <Loader2 aria-hidden className={`spin size-4 ${className}`} />
}

export function Tip({ label, children }: { label: ReactNode; children: ReactElement }) {
  return (
    <BTooltip.Root>
      <BTooltip.Trigger render={children} />
      <BTooltip.Portal>
        <BTooltip.Positioner sideOffset={6} className="z-50">
          <BTooltip.Popup className="tooltip">{label}</BTooltip.Popup>
        </BTooltip.Positioner>
      </BTooltip.Portal>
    </BTooltip.Root>
  )
}

export interface MenuEntry {
  /** Si puede haber dos iguales. */
  key?: string
  label: string
  icon?: ReactNode
  onSelect?: () => void
  href?: string
  download?: boolean
  danger?: boolean
  disabled?: boolean
}

export function Menu({ trigger, items, align = 'end' }: { trigger: ReactElement; items: MenuEntry[]; align?: 'start' | 'end' }) {
  return (
    <BMenu.Root>
      <BMenu.Trigger render={trigger} />
      <BMenu.Portal>
        <BMenu.Positioner sideOffset={6} align={align} className="z-50">
          <BMenu.Popup className="pop max-h-[min(70dvh,var(--available-height))] max-w-[min(24rem,92vw)] min-w-52 overflow-auto p-1 outline-none">
            {items.map((it) =>
              it.href ? (
                <BMenu.Item
                  key={it.key ?? it.label}
                  className="menu-item"
                  render={<a href={it.href} download={it.download} target={it.download ? undefined : '_blank'} rel="noreferrer" />}
                >
                  {it.icon}
                  {it.label}
                </BMenu.Item>
              ) : (
                <BMenu.Item
                  key={it.key ?? it.label}
                  className={`menu-item ${it.danger ? 'text-danger' : ''}`}
                  disabled={it.disabled}
                  onClick={it.onSelect}
                >
                  {it.icon}
                  <span className="min-w-0 truncate">{it.label}</span>
                </BMenu.Item>
              ),
            )}
          </BMenu.Popup>
        </BMenu.Positioner>
      </BMenu.Portal>
    </BMenu.Root>
  )
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: ReactNode
  children: ReactNode
}) {
  return (
    <BDialog.Root open={open} onOpenChange={onOpenChange}>
      <BDialog.Portal>
        <BDialog.Backdrop className="backdrop z-40" />
        <BDialog.Popup className="pop dialog z-50">
          <div className="mb-3 flex items-start justify-between gap-4">
            <div>
              <BDialog.Title className="text-lg">{title}</BDialog.Title>
              {description && <BDialog.Description className="hint mt-1">{description}</BDialog.Description>}
            </div>
            <BDialog.Close className="btn btn-ghost btn-icon btn-sm -mr-1 -mt-1" aria-label="Cerrar">
              <X />
            </BDialog.Close>
          </div>
          {children}
        </BDialog.Popup>
      </BDialog.Portal>
    </BDialog.Root>
  )
}

/** De dónde sale un dato: del texto completo (etiqueta azul) o solo del abstract (filete). */
export function SourceTag({ source, page, short = false }: { source: Source; page?: number | null; short?: boolean }) {
  if (source === 'fulltext')
    return (
      <span className="tag tag-full">
        <FileText aria-hidden />
        {short ? 'Texto' : 'Texto completo'}
        {page ? ` · p. ${page}` : ''}
      </span>
    )
  return (
    <span className="tag">
      <ScrollText aria-hidden />
      {short ? 'Resumen' : 'Solo el resumen'}
    </span>
  )
}

export const STANCE: Record<Stance, { label: string; color: string; icon: typeof Check }> = {
  yes: { label: 'Sí', color: 'var(--yes)', icon: Check },
  no: { label: 'No', color: 'var(--no)', icon: X },
  mixed: { label: 'Depende', color: 'var(--mixed)', icon: Split },
  unclear: { label: 'No concluye', color: 'var(--unclear)', icon: HelpCircle },
  not_addressed: { label: 'No lo trata', color: 'var(--unclear)', icon: CircleSlash },
}

export function StanceTag({ stance }: { stance: Stance }) {
  const s = STANCE[stance]
  const Icon = s.icon
  return (
    <span className="tag" style={{ borderColor: s.color, color: 'var(--ink)' }}>
      <Icon aria-hidden style={{ color: s.color }} />
      {s.label}
    </span>
  )
}

export function Notice({
  tone = 'info',
  children,
  action,
}: {
  tone?: 'info' | 'warn' | 'error'
  children: ReactNode
  action?: ReactNode
}) {
  const color = tone === 'error' ? 'var(--danger)' : tone === 'warn' ? 'var(--warn)' : 'var(--ink-2)'
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-sm border border-rule-strong bg-sheet px-3.5 py-2.5 text-[0.92rem]"
    >
      {tone !== 'info' && <AlertTriangle aria-hidden className="size-4 flex-none" style={{ color }} />}
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  )
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rule-t rule-b py-10">
      <p className="read text-xl">{title}</p>
      {children && <div className="hint mt-2 max-w-[60ch]">{children}</div>}
    </div>
  )
}

export function PageHeader({ title, children, sub }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="read text-[1.9rem] leading-tight font-bold">{title}</h1>
        {sub && <p className="hint mt-1 max-w-[68ch]">{sub}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </header>
  )
}

export function Loading({ label = 'Cargando' }: { label?: string }) {
  return (
    <p className="hint flex items-center gap-2 py-8" role="status">
      <Spinner /> {label}…
    </p>
  )
}
