// Persistent global controls (date range, unit, truck/trailer, CAD vs original) live in the URL, so a view can be
// shared, bookmarked and survives reload. Keys are retained across navigation by the root route middleware.
import { useNavigate, useSearch } from '@tanstack/react-router'
import { z } from 'zod'
import { isoDate } from '@shared/format'

const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export const globalSearchSchema = z.object({
  from: iso.optional().catch(undefined),
  to: iso.optional().catch(undefined),
  unit: z.string().optional().catch(undefined),
  kind: z.enum(['all', 'truck', 'trailer']).optional().catch(undefined),
  cur: z.enum(['cad', 'orig']).optional().catch(undefined),
})

export type GlobalSearch = z.infer<typeof globalSearchSchema>
export const GLOBAL_KEYS = ['from', 'to', 'unit', 'kind', 'cur'] as const

/**
 * What "cleared" looks like for each global key. retainSearchParams (root route) copies a key back from the current URL
 * whenever the next URL lacks it, so a cleared filter is written as this explicit value instead (and survives the
 * retain step), then stripDefaultGlobals removes it from the final URL.
 */
const CLEARED: Record<(typeof GLOBAL_KEYS)[number], string> = { from: '', to: '', unit: '', kind: 'all', cur: 'cad' }

/** Search middleware, listed before retainSearchParams so it sees the retained result: drops cleared global keys. */
export function stripDefaultGlobals({ search, next }: { search: Record<string, unknown>; next: (s: Record<string, unknown>) => Record<string, unknown> }) {
  const result = { ...next(search) }
  for (const k of GLOBAL_KEYS) if (result[k] === CLEARED[k]) delete result[k]
  return result
}

/** Default range: the last six calendar months including this one (month cadence). */
export function defaultRange(today = new Date()) {
  return {
    from: isoDate(new Date(today.getFullYear(), today.getMonth() - 5, 1)),
    to: isoDate(new Date(today.getFullYear(), today.getMonth() + 1, 0)),
  }
}

export interface GlobalFilters {
  from: string
  to: string
  unit: string | undefined
  kind: 'all' | 'truck' | 'trailer'
  cur: 'cad' | 'orig'
}

export function useGlobalFilters(): GlobalFilters & { set: (patch: Partial<GlobalSearch>) => void } {
  const search = useSearch({ strict: false }) as GlobalSearch
  const navigate = useNavigate()
  const range = defaultRange()
  return {
    from: search.from ?? range.from,
    to: search.to ?? range.to,
    unit: search.unit,
    kind: search.kind ?? 'all',
    cur: search.cur ?? 'cad',
    set: (patch) =>
      void navigate({
        to: '.',
        search: ((prev: Record<string, unknown>) => {
          const next: Record<string, unknown> = { ...prev, ...patch }
          // Clearing must be explicit, or retainSearchParams restores the old value (see CLEARED).
          for (const k of GLOBAL_KEYS) if (k in patch && (next[k] === undefined || next[k] === '')) next[k] = CLEARED[k]
          return next
        }) as never,
        replace: true,
      }),
  }
}

/** Query params sent to the API for the current global filters. */
export function scopeParams(f: GlobalFilters) {
  return { from: f.from, to: f.to, unit: f.unit, kind: f.kind === 'all' ? undefined : f.kind }
}
