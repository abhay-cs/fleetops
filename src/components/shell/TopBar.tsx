import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { Fuel, LogIn, Menu, Plus, ScanLine, Search, Settings, SlidersHorizontal } from 'lucide-react'
import { toast } from 'sonner'
import { useEffect, useState } from 'react'
import { formatPercent } from '@shared/format'
import { Button } from '@/registry/components/button/button'
import { ThemeSwitch } from '@/registry/components/theme-switch/theme-switch'
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/components/popover/popover'
import { UserMenu } from '@/registry/components/user-menu/user-menu'
import { useBooksHealth, useFuelStatus, useMe, useUsage } from '~/lib/queries'
import { useLiveStatus } from '~/lib/live'
import { useTheme } from '~/lib/theme'
import { cn } from '~/lib/utils'
import { CurrencyToggle, DateRangeControl, KindToggle, UnitFilter } from './GlobalFilters'

/** Quiet live-updates status: a dot, plus "checked Ns ago" on wide screens. */
function LiveIndicator() {
  const s = useLiveStatus()
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [])
  const secs = s.lastChecked ? Math.max(0, Math.round((Date.now() - s.lastChecked) / 1000)) : null
  const label = s.state === 'reconnecting' ? 'Reconnecting…' : s.state === 'connecting' ? 'Connecting…' : `Live · checked ${secs}s ago`
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-fg-3" title={`${label}. Changes from other users and syncs appear within about 10 seconds.`} role="status">
      <span className={cn('size-1.5 rounded-full', s.state === 'live' ? 'bg-approved' : s.state === 'reconnecting' ? 'bg-review' : 'bg-draft')} aria-hidden />
      <span className="hidden 2xl:inline tabular">{label}</span>
      <span className="sr-only 2xl:hidden">{label}</span>
    </span>
  )
}

/** Petro-Pass "last synced": quiet when the daily report arrived, amber after 1 business day, red after 3. */
function FuelSyncChip({ className }: { className?: string }) {
  const s = useFuelStatus()
  if (!s.data) return null
  const days = s.data.staleDays
  const tone = days > 3 ? 'text-error' : days > 1 ? 'text-review' : 'text-fg-3'
  const label = days <= 0 ? 'Fuel synced today' : days === 1 ? 'Fuel synced yesterday' : `Fuel not synced · ${days} business days`
  return (
    <Link to="/fuel" className={cn('inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] hover:bg-muted', tone, className)} title={`Petro-Pass report: ${label.toLowerCase()}`}>
      <Fuel className="size-3.5" />
      <span className="hidden 2xl:inline">{label}</span>
      {days > 1 && <span className="2xl:hidden tabular">{days}d</span>}
    </Link>
  )
}

/** Shows only when a monthly scan limit is 80% used or more. */
function ScanLimitChip({ className }: { className?: string }) {
  const u = useUsage()
  if (!u.data) return null
  const worst = [
    { label: 'trip sheets', ...u.data.tripSheets },
    { label: 'work orders', ...u.data.workOrders },
  ].sort((a, b) => b.used / b.limit - a.used / a.limit)[0]!
  if (worst.used < worst.limit * 0.8) return null
  const out = worst.used >= worst.limit
  return (
    <Link to="/settings" className={cn('inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium whitespace-nowrap', out ? 'bg-error-bg text-error' : 'bg-review-bg text-review', className)} title="Monthly scan limits (Settings)">
      <ScanLine className="size-3.5" />
      {out ? `No ${worst.label} scans left` : `${worst.limit - worst.used} ${worst.label} scans left`}
    </Link>
  )
}

function BooksHealthPill({ className }: { className?: string }) {
  const h = useBooksHealth()
  if (h.isError) return null // live mode before the route exists: nothing to show
  if (!h.data) return <span className={cn('h-7 w-36 animate-pulse rounded-full bg-line', className)} />
  const share = h.data.verifiedShare
  const tone = share >= 0.95 ? 'bg-approved-bg text-approved' : share >= 0.85 ? 'bg-review-bg text-review' : 'bg-error-bg text-error'
  return (
    <Link
      to="/books-health"
      className={cn('inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap hover:ring-1 hover:ring-current', tone, className)}
      title="Books health: share of records verified, and open data-quality flags"
    >
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      <span className="tabular">{formatPercent(share)} verified</span>
      <span className="opacity-60">·</span>
      <span className="tabular">{h.data.openFlags} flags</span>
    </Link>
  )
}

export function TopBar({ onMenu, onSearch, onUpload }: { onMenu: () => void; onSearch: () => void; onUpload: () => void }) {
  const { theme, setTheme } = useTheme()
  const me = useMe()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  // Work orders carry no amounts (their cost is the linked POs), so the CAD/Original switch means nothing there.
  const showCurrency = !useRouterState({ select: (r) => r.location.pathname }).startsWith('/work-orders')

  /** Cloudflare Access owns the session: its logout path clears the CF_Authorization cookie on this domain. */
  const signOut = () => {
    if (import.meta.env.DEV) {
      toast('Sign-out works on the deployed site (Cloudflare Access)', { description: "Locally you're the dev user." })
      return
    }
    queryClient.clear()
    window.location.assign('/cdn-cgi/access/logout')
  }

  return (
    <header className="sticky top-0 z-40 flex h-13 shrink-0 items-center gap-2 border-b border-line bg-surface/90 px-3 backdrop-blur sm:px-4">
      <button type="button" onClick={onMenu} className="grid size-8 place-items-center rounded-lg hover:bg-muted lg:hidden" aria-label="Open navigation">
        <Menu className="size-4" />
      </button>

      {/* Global controls: inline on wide screens, in a popover on narrow ones */}
      <div className="hidden min-w-0 items-center gap-2 xl:flex [&>*]:shrink-0">
        <DateRangeControl />
        <UnitFilter />
        <KindToggle />
        {showCurrency && <CurrencyToggle />}
      </div>
      <div className="xl:hidden">
        <Popover open={filtersOpen} onOpenChange={setFiltersOpen}>
          <PopoverTrigger className="inline-flex h-8 items-center gap-1.5 rounded-control border border-line px-2.5 text-[13px] font-medium hover:bg-muted">
            <SlidersHorizontal className="size-3.5" /> Filters
          </PopoverTrigger>
          <PopoverContent className="w-[min(22rem,calc(100vw-1.5rem))] space-y-3 p-3">
            <DateRangeControl className="w-full" />
            <UnitFilter className="w-full" />
            <KindToggle />
            {showCurrency && <CurrencyToggle />}
          </PopoverContent>
        </Popover>
      </div>

      <div className="ml-auto flex items-center gap-2">
        <LiveIndicator />
        <ScanLimitChip className="hidden md:inline-flex" />
        <FuelSyncChip className="hidden md:inline-flex" />
        <BooksHealthPill className="hidden md:inline-flex" />
        <button
          type="button"
          onClick={onSearch}
          className="inline-flex h-8 items-center gap-2 rounded-control border border-line bg-surface px-2.5 text-[13px] text-fg-3 hover:bg-muted"
          aria-label="Search (Command K)"
        >
          <Search className="size-3.5" />
          <span className="hidden 2xl:inline">Search</span>
          <kbd className="hidden rounded border border-line px-1 font-mono text-[10px] 2xl:inline">⌘K</kbd>
        </button>
        <Button size="sm" onClick={onUpload}>
          <Plus className="size-4" />
          <span className="hidden sm:inline xl:hidden 2xl:inline">Add document</span>
        </Button>
        <ThemeSwitch theme={theme} onThemeChange={(next) => setTheme(next)} iconOnly label="Toggle dark mode" />
        {me.data ? (
          <UserMenu
            user={{ name: me.data.email.split('@')[0]!, email: me.data.email }}
            showTheme={false}
            items={[{ label: 'Settings', icon: <Settings size={16} />, onSelect: () => void navigate({ to: '/settings' }) }]}
            onSignOut={signOut}
          />
        ) : me.isError ? (
          <a href="/" className="inline-flex h-8 items-center gap-1.5 rounded-control border border-line px-2.5 text-[13px] font-medium hover:bg-muted">
            <LogIn className="size-3.5" /> Sign in
          </a>
        ) : (
          <span className="size-8 animate-pulse rounded-full bg-line" />
        )}
      </div>
    </header>
  )
}
