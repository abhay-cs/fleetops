import type { ReactNode } from 'react'
import { cn } from '~/lib/utils'

export function Page({ children, className, fill }: { children: ReactNode; className?: string; fill?: boolean }) {
  return (
    <div className={cn('mx-auto flex w-full max-w-[1680px] flex-col gap-4 px-4 py-4 sm:px-6 sm:py-5', fill && 'h-full min-h-0', className)}>
      {children}
    </div>
  )
}

export function PageHeader({ title, description, actions, meta }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; meta?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight text-fg">{title}</h1>
        {description && <p className="mt-0.5 text-[13px] text-fg-2">{description}</p>}
        {meta && <div className="mt-1.5 flex flex-wrap items-center gap-2">{meta}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
}

export function Panel({ title, action, children, className, bodyClassName, description }: { title?: ReactNode; action?: ReactNode; description?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string }) {
  return (
    <section className={cn('flex min-w-0 flex-col rounded-panel border border-line bg-surface', className)}>
      {(title || action) && (
        <header className="flex items-center gap-2 border-b border-line-subtle px-4 py-2.5">
          <div className="min-w-0">
            {title && <h2 className="text-[13.5px] font-semibold text-fg">{title}</h2>}
            {description && <p className="text-xs text-fg-3">{description}</p>}
          </div>
          {action && <div className="ml-auto flex items-center gap-2">{action}</div>}
        </header>
      )}
      <div className={cn('min-w-0 p-4', bodyClassName)}>{children}</div>
    </section>
  )
}

/** Small "Approved data only · N excluded" note shown on every analytics surface. */
export function ApprovedOnlyNote({ excluded }: { excluded?: number }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-approved-bg px-2 py-0.5 text-[11px] font-medium text-approved">
      Approved data only{excluded != null && excluded > 0 ? ` · ${excluded.toLocaleString()} drafts excluded` : ''}
    </span>
  )
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line bg-muted px-1 font-mono text-[10.5px] text-fg-2">{children}</kbd>
}
