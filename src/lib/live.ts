// Live updates: ask the Worker "what changed since my cursor?" every 10 s (only while the tab is visible) and refresh
// just the panels tied to those topics. invalidateQueries refetches only queries on screen; placeholder data keeps
// the old numbers visible while the new ones load, so nothing flashes.
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useSyncExternalStore } from 'react'
import { api } from './api'

export interface ChangesResponse {
  cursor: number
  topics: string[]
  resync?: boolean
}

export const POLL_MS = 10_000

/** Topic (from the Worker's change_log) → query-key prefixes to refresh. */
export const TOPIC_KEYS: Record<string, readonly string[]> = {
  work_orders: ['work-orders', 'unit', 'attention', 'metrics', 'books-health', 'fleet', 'unit-monthly', 'fleet-monthly'],
  purchase_orders: ['purchase-orders', 'unit', 'attention', 'metrics', 'books-health', 'fleet', 'vendors', 'unit-monthly', 'fleet-monthly'],
  documents: ['documents', 'document', 'attention', 'usage'],
  flags: ['attention', 'books-health', 'work-orders', 'purchase-orders', 'document', 'unit', 'trips', 'unit-monthly'],
  units: ['units', 'unit-options', 'unit', 'samsara-matches', 'samsara-status'],
  trips: ['trips', 'document', 'unit-monthly', 'fleet-monthly', 'attention', 'books-health', 'metrics'],
  fuel: ['fuel-purchases', 'fuel-status', 'fuel-cards', 'trips', 'unit-monthly', 'fleet-monthly', 'attention', 'books-health'],
  drivers: ['drivers', 'trips'],
  mechanics: ['mechanics', 'work-orders', 'document', 'attention', 'books-health'],
  live: ['fleet-live', 'unit-telemetry'],
  telematics: ['fleet-telematics', 'unit-telemetry', 'unit'],
  samsara: ['samsara-status', 'samsara-matches', 'attention'],
  vendors: ['vendors', 'vendor-clusters'],
  fx: ['fx'],
  dispatch: ['dispatches', 'dispatch', 'customers', 'customer-lanes', 'locations', 'lane', 'dispatch-search', 'orders', 'order', 'orders-setting'],
}

export function keysForTopics(topics: readonly string[]): string[] {
  return [...new Set(topics.flatMap((t) => TOPIC_KEYS[t] ?? []))]
}

/** Refresh what a change response says changed. Unknown topics are ignored; resync refreshes everything on screen. */
export async function applyChanges(qc: QueryClient, r: ChangesResponse): Promise<string[]> {
  if (r.resync) {
    await qc.invalidateQueries()
    return ['*']
  }
  const keys = keysForTopics(r.topics)
  await Promise.all(keys.map((k) => qc.invalidateQueries({ queryKey: [k] })))
  return keys
}

// ------------------------------------------------------------------ status for the top-bar indicator

export interface LiveStatus {
  state: 'connecting' | 'live' | 'reconnecting'
  lastChecked: number | null
}
let status: LiveStatus = { state: 'connecting', lastChecked: null }
const listeners = new Set<() => void>()
function setStatus(next: LiveStatus) {
  status = next
  listeners.forEach((l) => l())
}
export function useLiveStatus(): LiveStatus {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => status,
    () => status,
  )
}

/** Mount once (AppShell). */
export function useLiveUpdates() {
  const qc = useQueryClient()
  useEffect(() => {
    let cursor: number | null = null
    let failures = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let inflight = false
    let stopped = false

    const check = async () => {
      if (inflight || document.visibilityState !== 'visible') return
      inflight = true
      try {
        const r = await api<ChangesResponse>('/api/changes', { params: cursor == null ? undefined : { since: cursor } })
        if (cursor != null) await applyChanges(qc, r)
        cursor = r.cursor
        failures = 0
        setStatus({ state: 'live', lastChecked: Date.now() })
      } catch {
        failures += 1
        if (failures >= 2) setStatus({ state: 'reconnecting', lastChecked: status.lastChecked })
      } finally {
        inflight = false
      }
    }
    const loop = async () => {
      await check()
      if (!stopped) timer = setTimeout(loop, POLL_MS)
    }
    // Coming back to the tab: check right away instead of waiting for the next tick.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      clearTimeout(timer)
      void loop()
    }
    void loop()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [qc])
}
