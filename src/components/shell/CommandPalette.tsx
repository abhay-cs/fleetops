import { useNavigate } from '@tanstack/react-router'
import { Command } from 'cmdk'
import { Building2, ClipboardList, Clock, FileText, Fuel, Loader2, Receipt, Route, Search, Truck, User, Wrench } from 'lucide-react'
import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { Dialog, DialogContent } from '@/registry/components/dialog/dialog'
import { useSearchHits } from '~/lib/queries'
import { pushRecent, readRecents, useActivePaletteScope, type PaletteItem, type PaletteScope, type PaletteTarget } from './paletteScope'

const ICONS: Record<string, typeof Search> = {
  unit: Truck,
  trip: Route,
  driver: User,
  work_order: ClipboardList,
  purchase_order: Receipt,
  vendor: Building2,
  mechanic: Wrench,
  fuel_purchase: Fuel,
  document: FileText,
}

const PAGES = [
  { label: 'Dashboard', to: '/' },
  { label: 'Review queue', to: '/review' },
  { label: 'Dispatch', to: '/dispatch' },
  { label: 'Trip sheets', to: '/trips' },
  { label: 'Fuel purchases (Petro-Pass)', to: '/fuel' },
  { label: 'Fuel prices', to: '/fuel-prices' },
  { label: 'Work orders', to: '/work-orders' },
  { label: 'Purchase orders', to: '/purchase-orders' },
  { label: 'Units', to: '/units' },
  { label: 'Drivers', to: '/drivers' },
  { label: 'Mechanics', to: '/mechanics' },
  { label: 'Vendors', to: '/vendors' },
  { label: 'Fleet analytics', to: '/analytics' },
  { label: 'Books health', to: '/books-health' },
  { label: 'Settings', to: '/settings' },
]

const groupCls =
  '[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-fg-3 [&_[cmdk-group-heading]]:uppercase'
const itemCls = 'flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-sm data-[selected=true]:bg-accent-subtle data-[selected=true]:text-accent'

/**
 * ⌘K / Ctrl+K: jump to a trip, unit, driver, work order, PO, vendor, mechanic, fuel purchase, photo or page. The one
 * key listener for the whole app; a page can register a scope (paletteScope.tsx), and then the palette searches only
 * that scope (Dispatch is the first: customers, loads, ports — none of that is in the global search).
 */
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [q, setQ] = useState('')
  const deferred = useDeferredValue(q)
  const scope = useActivePaletteScope()
  const hits = useSearchHits(scope ? '' : deferred)
  const navigate = useNavigate()
  // Scoped results arrive asynchronously; keep a highlighted row so Enter always opens something sensible.
  const [highlighted, setHighlighted] = useState('')

  // A new scope starts with an empty query.
  useEffect(() => setQ(''), [scope?.id])

  // Esc returns focus to where the person was (e.g. a half-filled form field). Radix only restores focus to a
  // DialogTrigger, and this palette is opened by a shortcut, so remember the last focus outside the palette.
  const lastFocus = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      const el = e.target as HTMLElement | null
      if (el && !el.closest('[role="dialog"]')) lastFocus.current = el
    }
    window.addEventListener('focusin', onFocus)
    return () => window.removeEventListener('focusin', onFocus)
  }, [])
  const restoreFocus = (e: Event) => {
    const el = lastFocus.current
    if (el?.isConnected) {
      e.preventDefault()
      el.focus()
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        onOpenChange(!open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onOpenChange])

  const go = (to: string, params?: Record<string, string>, search?: Record<string, string>) => {
    onOpenChange(false)
    setQ('')
    void navigate({ to, params: params as never, search: search as never })
  }

  const goTarget = (t: PaletteTarget) => {
    onOpenChange(false)
    setQ('')
    void navigate({ to: t.to, params: t.params as never, search: t.search as never })
  }

  const pages = PAGES.filter((p) => !q || p.label.toLowerCase().includes(q.toLowerCase()))

  if (scope)
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent title={`Search ${scope.label}`} className="w-[min(40rem,calc(100vw-2rem))] p-0" onCloseAutoFocus={restoreFocus}>
          <Command shouldFilter={false} value={highlighted} onValueChange={setHighlighted} label={`Search ${scope.label}`} className="flex flex-col">
            <div className="flex items-center gap-2 border-b border-line px-3">
              <Search className="size-4 text-fg-3" />
              <span className="shrink-0 rounded-md bg-accent-subtle px-1.5 py-0.5 text-[11px] font-semibold text-accent">{scope.label}</span>
              <Command.Input value={q} onValueChange={setQ} autoFocus placeholder={scope.placeholder} className="h-11 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-3" />
            </div>
            {open && <ScopedResults key={scope.id} scope={scope} q={deferred} onPick={goTarget} highlighted={highlighted} onHighlight={setHighlighted} />}
          </Command>
        </DialogContent>
      </Dialog>
    )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Search" className="w-[min(40rem,calc(100vw-2rem))] p-0" onCloseAutoFocus={restoreFocus}>
        <Command shouldFilter={false} label="Search records" className="flex flex-col">
          <div className="flex items-center gap-2 border-b border-line px-3">
            <Search className="size-4 text-fg-3" />
            <Command.Input
              value={q}
              onValueChange={setQ}
              autoFocus
              placeholder="Trip #, unit, driver, PO, vendor…"
              className="h-11 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-3"
            />
          </div>
          <Command.List className="max-h-[min(60vh,26rem)] overflow-y-auto p-1.5">
            <Command.Empty className="px-3 py-6 text-center text-sm text-fg-3">{q ? 'No matches' : 'Type to search'}</Command.Empty>
            {(hits.data?.length ?? 0) > 0 && q && (
              <Command.Group heading="Records" className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-fg-3 [&_[cmdk-group-heading]]:uppercase">
                {hits.data!.map((h) => {
                      const Icon = ICONS[h.type] ?? Search
                  return (
                    <Command.Item
                      key={`${h.type}:${h.id}`}
                      value={`${h.type}:${h.id}`}
                      onSelect={() => go(h.to, h.params, h.search)}
                      className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-sm data-[selected=true]:bg-accent-subtle data-[selected=true]:text-accent"
                    >
                      <Icon className="size-4 shrink-0 text-fg-3" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{h.label}</span>
                        <span className="block truncate text-xs text-fg-3">{h.sub}</span>
                      </span>
                    </Command.Item>
                  )
                })}
              </Command.Group>
            )}
            {pages.length > 0 && (
              <Command.Group heading="Go to" className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-fg-3 [&_[cmdk-group-heading]]:uppercase">
                {pages.map((p) => (
                  <Command.Item
                    key={p.to}
                    value={`page:${p.to}`}
                    onSelect={() => go(p.to)}
                    className="flex cursor-pointer items-center rounded-lg px-2 py-1.5 text-sm data-[selected=true]:bg-accent-subtle data-[selected=true]:text-accent"
                  >
                    {p.label}
                  </Command.Item>
                ))}
              </Command.Group>
            )}
          </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  )
}

function PaletteRow({ item, scope, onSelect }: { item: PaletteItem; scope: PaletteScope; onSelect: () => void }) {
  const Icon = scope.icons[item.icon] ?? Search
  return (
    <Command.Item value={item.key} onSelect={onSelect} className={itemCls}>
      <Icon className="size-4 shrink-0 text-fg-3" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{item.label}</span>
        {item.sub && <span className="block truncate text-xs text-fg-3">{item.sub}</span>}
      </span>
    </Command.Item>
  )
}

/** Strict scope: actions, then recents (empty query) or the scope's own results. No global results. */
function ScopedResults({
  scope,
  q,
  onPick,
  highlighted,
  onHighlight,
}: {
  scope: PaletteScope
  q: string
  onPick: (t: PaletteTarget) => void
  highlighted: string
  onHighlight: (key: string) => void
}) {
  const { groups, loading } = scope.useResults(q)
  const [recents] = useState(() => readRecents(scope.id))
  const pick = (item: PaletteItem, remember: boolean) => {
    if (remember) pushRecent(scope.id, item)
    onPick(item.target)
  }
  const term = q.trim().toLowerCase()
  const actions = term ? scope.actions.filter((a) => term.split(/\s+/).every((w) => a.label.toLowerCase().includes(w))) : scope.actions
  const hasResults = groups.some((g) => g.items.length)
  const visibleKeys = [
    ...actions.map((a) => a.key),
    ...(!term ? recents.map((r) => `recent:${r.key}`) : []),
    ...(term ? groups.flatMap((g) => g.items.map((i) => i.key)) : []),
  ]
  const keysSig = visibleKeys.join('\n')
  // When the highlighted row disappears (results changed), move to the first visible one.
  useEffect(() => {
    const keys = keysSig ? keysSig.split('\n') : []
    if (!keys.includes(highlighted)) onHighlight(keys[0] ?? '')
  }, [keysSig, highlighted, onHighlight])
  return (
    <Command.List className="max-h-[min(60vh,26rem)] overflow-y-auto p-1.5">
      {term && !loading && !hasResults && <div className="px-3 pt-3 pb-1 text-center text-sm text-fg-3">No matches in {scope.label}</div>}
      {/* On top with an empty query; while typing only when the words match, so Enter opens the best result. */}
      {actions.length > 0 && (
        <Command.Group heading="Actions" className={groupCls}>
          {actions.map((a) => (
            <PaletteRow key={a.key} item={a} scope={scope} onSelect={() => pick(a, false)} />
          ))}
        </Command.Group>
      )}
      {!term && recents.length > 0 && (
        <Command.Group heading={<span className="inline-flex items-center gap-1"><Clock className="size-3" /> Recent</span>} className={groupCls}>
          {recents.map((r) => (
            <PaletteRow key={`recent:${r.key}`} item={{ ...r, key: `recent:${r.key}` }} scope={scope} onSelect={() => pick(r, true)} />
          ))}
        </Command.Group>
      )}
      {term &&
        groups
          .filter((g) => g.items.length)
          .map((g) => (
            <Command.Group key={g.heading} heading={g.heading} className={groupCls}>
              {g.items.map((it) => (
                <PaletteRow key={it.key} item={it} scope={scope} onSelect={() => pick(it, true)} />
              ))}
            </Command.Group>
          ))}
      {term && loading && !hasResults && (
        <div className="flex items-center justify-center gap-2 px-3 py-4 text-xs text-fg-3">
          <Loader2 className="size-3.5 animate-spin" /> Searching…
        </div>
      )}
    </Command.List>
  )
}
