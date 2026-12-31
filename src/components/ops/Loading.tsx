import type { UseQueryResult } from '@tanstack/react-query'
import { CircleAlert, LockKeyhole, SearchX, WifiOff } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { Button } from '@/registry/components/button/button'
import { EmptyState } from '@/registry/components/empty-state/empty-state'
import { ApiError } from '~/lib/api'
import { cn } from '~/lib/utils'

/*
 * Loading and load-failure states. Every surface uses the same three phases:
 *   loading  → a skeleton shaped like the real content (fades in after 150 ms, so fast loads barely register)
 *   retrying → the same skeleton plus a quiet "Reconnecting…" line (queries retry with backoff, see main.tsx)
 *   failed   → a calm card that says what went wrong and offers one action
 * Cached data always wins: a failed background refresh never replaces rows already on screen.
 */

type AnyQuery = Pick<UseQueryResult<unknown>, 'data' | 'isPending' | 'isFetching' | 'isError' | 'error' | 'failureCount' | 'refetch'>

/** True while there is nothing to show yet and a fetch is (or will be) in flight, including retries and a manual retry. */
export function isWaiting(q: AnyQuery): boolean {
  return q.data === undefined && (q.isPending || q.isFetching)
}

/** True when every retry has failed and there is no cached data to fall back on. */
export function isFailed(q: AnyQuery): boolean {
  return q.data === undefined && q.isError && !q.isFetching
}

/** One placeholder block. `i` staggers the pulse so a stack of bones reads as one calm wave. */
export function Bone({ className, i = 0, style }: { className?: string; i?: number; style?: CSSProperties }) {
  return <span aria-hidden className={cn('fleet-bone', className)} style={{ '--i': i, ...style } as CSSProperties} />
}

/** Wraps a skeleton: announces the wait, fades in late, and adds a "Reconnecting…" line while retrying. */
export function Loading({ label, retrying, className, children }: { label: string; retrying?: boolean; className?: string; children: ReactNode }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className={cn('fleet-loading', className)}>
      {children}
      <p aria-live="polite" className="sr-only">{retrying ? 'Reconnecting' : ''}</p>
      {retrying && (
        <p aria-hidden className="fleet-reveal flex items-center justify-center gap-1.5 py-2 text-xs text-fg-3">
          <span className="size-3 animate-spin rounded-full border-[1.5px] border-line border-t-fg-3" />
          Reconnecting…
        </p>
      )}
    </div>
  )
}

function describe(error: unknown, what: string, record: boolean): { icon: ReactNode; title: string; description: string; signIn?: boolean } {
  if (error instanceof ApiError) {
    if (error.status === 401) return { icon: <LockKeyhole />, title: 'Your session expired', description: 'Sign in again to keep working. Nothing you saved is lost.', signIn: true }
    if (error.status === 404) {
      if (error.message && error.message !== 'not_found') return { icon: <SearchX />, title: 'Not found', description: error.message }
      return record
        ? { icon: <SearchX />, title: 'Not found', description: `This ${what} may have been removed, or the link is out of date.` }
        : { icon: <CircleAlert />, title: `${cap(what)} isn't available`, description: 'The server has no data for this yet. Try again; if it keeps happening, reload the page.' }
    }
    if (error.status >= 500 && (error.message.startsWith('Request failed') || error.message === 'internal_error'))
      return { icon: <WifiOff />, title: "Can't reach the server right now", description: 'We tried a few times. Check your connection, then try again.' }
    return { icon: <CircleAlert />, title: `${cap(what)} isn't available`, description: error.message }
  }
  return { icon: <WifiOff />, title: "Can't reach the server right now", description: 'We tried a few times. Check your connection, then try again.' }
}

const cap = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}`

/**
 * Shown only after retries are exhausted. Calm, specific, one action; "Try again" swaps back to the skeleton.
 * `record` marks a single-record view (a unit, a document), where a 404 means the record itself is missing.
 */
export function LoadFailed({ query, what = 'data', record = false, className }: { query: AnyQuery; what?: string; record?: boolean; className?: string }) {
  const d = describe(query.error, what, record)
  return (
    <EmptyState
      className={cn('fleet-reveal', className)}
      icon={d.icon}
      title={d.title}
      description={d.description}
      action={
        d.signIn ? (
          <Button size="sm" onClick={() => window.location.reload()}>Sign in again</Button>
        ) : (
          <Button size="sm" variant="secondary" loading={query.isFetching} onClick={() => void query.refetch()}>Try again</Button>
        )
      }
    />
  )
}

/* ------------------------------------------------------------------ shaped skeletons (mirror the real layouts) */

/** Ranked list rows: number, severity dot, title + detail. Matches NeedsAttentionList. */
export function ListSkeleton({ rows = 6, numbered = true }: { rows?: number; numbered?: boolean }) {
  return (
    <ul className="divide-y divide-line-subtle">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex items-start gap-3 px-4 py-2.5">
          {numbered && <Bone i={i} className="mt-1 h-2.5 w-3" />}
          <Bone i={i} className="mt-0.5 size-4 rounded-full" />
          <span className="min-w-0 flex-1 space-y-1.5">
            <Bone i={i} className="h-3.5" style={{ width: `${46 + ((i * 17) % 34)}%` }} />
            <Bone i={i} className="h-2.5" style={{ width: `${62 + ((i * 23) % 30)}%` }} />
          </span>
        </li>
      ))}
    </ul>
  )
}

/** A KPI card's body: big number, delta line, sparkline. */
export function KpiSkeleton() {
  return (
    <div className="flex items-end justify-between gap-3">
      <div className="space-y-2">
        <Bone className="h-7 w-28" />
        <Bone i={1} className="h-2.5 w-36" />
      </div>
      <Bone i={2} className="mb-1 h-7 w-20" />
    </div>
  )
}

/** Chart placeholder at the real chart height: faint gridlines and ghost bars rising left to right. */
export function ChartSkeleton({ height = 240, bars = 12 }: { height?: number; bars?: number }) {
  return (
    <div className="flex gap-3" style={{ height }}>
      <div className="flex w-8 shrink-0 flex-col justify-between py-1">
        {Array.from({ length: 4 }, (_, i) => <Bone key={i} i={i} className="h-2 w-7" />)}
      </div>
      <div className="relative flex flex-1 flex-col">
        <div className="absolute inset-x-0 top-0 bottom-6 flex flex-col justify-between" aria-hidden>
          {Array.from({ length: 4 }, (_, i) => <span key={i} className="border-t border-dashed border-line-subtle" />)}
        </div>
        <div className="relative flex flex-1 items-end gap-[3%] pb-6">
          {Array.from({ length: bars }, (_, i) => (
            <Bone key={i} i={i} className="flex-1 rounded-t-md rounded-b-none" style={{ height: `${28 + ((i * 37) % 55)}%` }} />
          ))}
        </div>
      </div>
    </div>
  )
}

/** Donut placeholder: a ring at the real size plus legend rows. */
export function DonutSkeleton({ size = 180 }: { size?: number }) {
  return (
    <div className="flex flex-col items-center gap-4">
      <span className="relative block" style={{ width: size, height: size }}>
        <Bone className="absolute inset-0 rounded-full" />
        <span className="absolute rounded-full bg-surface" style={{ inset: size * 0.16 }} />
      </span>
      <div className="w-full space-y-2">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className="flex items-center gap-2">
            <Bone i={i + 1} className="size-2.5 rounded-full" />
            <Bone i={i + 1} className="h-2.5 flex-1" style={{ maxWidth: `${55 - i * 10}%` }} />
            <Bone i={i + 1} className="ml-auto h-2.5 w-12" />
          </div>
        ))}
      </div>
    </div>
  )
}

/** Horizontal bar rows with a label and value (segment comparisons, record-type breakdowns). */
export function BarsSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <ul className="space-y-4">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="space-y-1.5">
          <div className="flex justify-between">
            <Bone i={i} className="h-3 w-28" />
            <Bone i={i} className="h-3 w-16" />
          </div>
          <Bone i={i} className="h-2 rounded-full" style={{ width: `${90 - i * 22}%` }} />
          <Bone i={i} className="h-2 w-24" />
        </li>
      ))}
    </ul>
  )
}

/** Small stat tiles: label, value, hint. */
export function StatsSkeleton({ count = 5, className }: { count?: number; className?: string }) {
  return (
    <div className={cn('grid grid-cols-2 gap-3 md:grid-cols-5', className)}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-2 rounded-panel border border-line bg-surface p-3">
          <Bone i={i} className="h-2.5 w-20" />
          <Bone i={i} className="h-5 w-24" />
          <Bone i={i} className="h-2 w-16" />
        </div>
      ))}
    </div>
  )
}

/** Unit profile: header, stat tiles, tab bar, chart + donut panels. */
export function ProfileSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <Bone className="h-3.5 w-20" />
      {/* Same layout as UnitHeader: number and badges, then the facts card. */}
      <div className="flex items-center gap-2.5">
        <Bone i={1} className="h-8 w-28" />
        <Bone i={1} className="h-6 w-16 rounded-full" />
        <Bone i={2} className="h-6 w-32 rounded-full" />
      </div>
      <div className="grid grid-cols-2 gap-4 rounded-panel border border-line bg-surface px-4 py-3.5 sm:grid-cols-3 lg:grid-cols-6">
        {[16, 36, 24, 16, 14, 20].map((w, i) => (
          <div key={i} className="space-y-2">
            <Bone i={i} className="h-2.5 w-12" />
            <Bone i={i} className="h-3.5" style={{ width: `${w * 4}px` }} />
          </div>
        ))}
      </div>
      <StatsSkeleton />
      <div className="flex gap-2 overflow-hidden">
        {[72, 80, 52, 104, 120, 104].map((w, i) => <Bone key={i} i={i} className="h-8 shrink-0 rounded-control" style={{ width: w }} />)}
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="rounded-panel border border-line bg-surface p-4 xl:col-span-2">
          <Bone className="mb-1 h-3.5 w-32" />
          <Bone i={1} className="mb-4 h-2.5 w-56" />
          <ChartSkeleton height={220} />
        </div>
        <div className="flex flex-col items-center gap-4 rounded-panel border border-line bg-surface p-4">
          <Bone className="h-3.5 w-24 self-start" />
          <Bone i={2} className="size-40 rounded-full" />
        </div>
      </div>
    </div>
  )
}

/** Review screen: photo pane beside a column of labelled fields. */
export function ReviewSkeleton() {
  return (
    <div className="grid min-h-0 flex-1 grid-rows-[minmax(18rem,45vh)_1fr] gap-3 p-3 sm:p-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(26rem,1fr)] lg:grid-rows-1">
      <Bone className="h-full min-h-72 rounded-panel" />
      <div className="space-y-4 rounded-panel border border-line bg-surface p-4">
        {Array.from({ length: 7 }, (_, i) => (
          <div key={i} className="space-y-1.5">
            <Bone i={i} className="h-2.5 w-24" />
            <Bone i={i} className="h-9 w-full rounded-control" />
          </div>
        ))}
      </div>
    </div>
  )
}

/** A plain table: header strip plus rows of cells. */
export function TableSkeleton({ rows = 6, cols = 4 }: { rows?: number; cols?: number }) {
  return (
    <div className="overflow-hidden rounded-panel border border-line bg-surface">
      <div className="flex gap-4 bg-muted px-3 py-2.5">
        {Array.from({ length: cols }, (_, c) => <Bone key={c} className="h-2.5 w-16" />)}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex items-center gap-4 border-t border-line-subtle px-3 py-3">
          {Array.from({ length: cols }, (_, c) => <Bone key={c} i={r} className="h-3" style={{ width: c === 1 ? '34%' : `${12 + ((r + c * 3) % 5) * 3}%` }} />)}
        </div>
      ))}
    </div>
  )
}

/** Cards in a grid (vendor merge clusters, verify comparisons). */
export function CardsSkeleton({ count = 4, className }: { count?: number; className?: string }) {
  return (
    <div className={cn('grid gap-3 lg:grid-cols-2', className)}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-3 rounded-panel border border-line bg-surface p-4">
          <Bone i={i} className="h-3.5 w-40" />
          {Array.from({ length: 3 }, (_, j) => <Bone key={j} i={i + j} className="h-3" style={{ width: `${80 - j * 18}%` }} />)}
          <div className="flex gap-2 pt-1">
            <Bone i={i + 3} className="h-8 w-24 rounded-control" />
            <Bone i={i + 3} className="h-8 w-20 rounded-control" />
          </div>
        </div>
      ))}
    </div>
  )
}
