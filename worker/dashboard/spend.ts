// The record-based dashboard numbers (maintenance spend, work orders, per-unit spend, unpaid POs), worked out from rows the
// route already loaded. Pure on purpose: it takes rows and a scope, so every rule here is testable without a database.
// Money stays in integer minor units.
import { monthLabel } from '../../shared/format'
import { metrics } from '../../shared/metrics'
import type { MetricValue, PaymentStatus, ReviewStatus, UnitKind } from '../../shared/types'
import { addDays } from '../lib/time'

/** The global scope: date range, one unit, or trucks / trailers. */
export interface Scope {
  from: string
  to: string
  unit?: string
  kind: 'all' | UnitKind
}

export interface PoRow {
  date: string | null
  unitId: string | null
  cadMinor: number | null
  payment: PaymentStatus
  review: ReviewStatus
}

export interface WoRow {
  date: string | null
  unitIds: string[]
  cadMinor: number | null
  /** A purchase order points at this work order: the PO carries the cost, so the work order is not counted again. */
  hasPo: boolean
  review: ReviewStatus
}

export interface SpendInput {
  /** Filled purchase orders (blank pre-issued numbers and voided ones are left out by the caller). */
  pos: PoRow[]
  /** Work orders that are not rejected. */
  wos: WoRow[]
  /** Every unit's kind, to apply the truck / trailer scope. */
  kindOf: Map<string, UnitKind>
  /** Active units, for the per-unit average. */
  activeUnits: { id: string; kind: UnitKind }[]
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const inRange = (d: string | null, r: { from: string; to: string }) => d != null && d >= r.from && d <= r.to

// ------------------------------------------------------------------ dates (UTC calendar days, no time zones)

export function lastDayOf(ym: string): string {
  const [y, m] = ym.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
}

/** The `count` calendar months ending with the month of `toIso`, oldest first. */
export function monthsEndingAt(toIso: string, count: number): string[] {
  const [y, m] = toIso.split('-').map(Number) as [number, number]
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(y, m - 1 - (count - 1 - i), 1)).toISOString().slice(0, 7))
}

/** The same number of days straight before `r`. */
export function previousRange(r: { from: string; to: string }): { from: string; to: string } {
  const span = Math.round((Date.parse(`${r.to}T12:00:00Z`) - Date.parse(`${r.from}T12:00:00Z`)) / 86_400_000)
  const to = addDays(r.from, -1)
  return { from: addDays(to, -span), to }
}

/** The widest span of dates the numbers can read, so the route loads each table once. */
export function spendWindow(scope: Pick<Scope, 'from' | 'to'>): { from: string; to: string } {
  const months = monthsEndingAt(scope.to, 6)
  const prev = previousRange(scope)
  const from = [prev.from, scope.from, `${months[0]}-01`].sort()[0]!
  const to = [scope.to, lastDayOf(months[5]!)].sort().at(-1)!
  return { from, to }
}

// ------------------------------------------------------------------ scope rules

const poInScope = (p: PoRow, s: Scope, input: SpendInput) => {
  if (s.unit) return p.unitId === s.unit
  if (s.kind !== 'all') return p.unitId != null && input.kindOf.get(p.unitId) === s.kind
  return true
}

/** A work order with no unit yet (shop work, or a unit still being picked) shows under any truck / trailer filter. */
const woInScope = (w: WoRow, s: Scope, input: SpendInput) => {
  if (s.unit) return w.unitIds.includes(s.unit)
  if (s.kind !== 'all') return w.unitIds.length === 0 || w.unitIds.some((id) => input.kindOf.get(id) === s.kind)
  return true
}

interface SpendRow {
  unitId: string | null
  cadMinor: number
}

/**
 * Approved spend attributed to units, inside a date range. A purchase order counts for its unit. An approved work order
 * counts only when no PO points at it; one that covers several units splits evenly (whole cents, the remainder to the first).
 */
function approvedSpend(input: SpendInput, r: { from: string; to: string }): SpendRow[] {
  const rows: SpendRow[] = []
  for (const p of input.pos) {
    if (p.review === 'approved' && p.cadMinor != null && inRange(p.date, r)) rows.push({ unitId: p.unitId, cadMinor: p.cadMinor })
  }
  for (const w of input.wos) {
    if (w.review !== 'approved' || w.cadMinor == null || w.hasPo || !inRange(w.date, r)) continue
    const n = Math.max(1, w.unitIds.length)
    const share = Math.floor(w.cadMinor / n)
    const remainder = w.cadMinor - share * n
    ;(w.unitIds.length ? w.unitIds : [null]).forEach((unitId, i) => rows.push({ unitId, cadMinor: share + (i === 0 ? remainder : 0) }))
  }
  return rows
}

/** Approved repairs and parts charged to trucks inside a scope (what comes off a trip's margin). */
export function truckRepairs(input: SpendInput, s: Scope): number {
  return sum(approvedSpend(input, s).filter((r) => r.unitId && input.kindOf.get(r.unitId) === 'truck' && (!s.unit || r.unitId === s.unit)).map((r) => r.cadMinor))
}

function scopedSpend(input: SpendInput, s: Scope): SpendRow[] {
  const rows = approvedSpend(input, s)
  if (s.unit) return rows.filter((r) => r.unitId === s.unit)
  if (s.kind !== 'all') return rows.filter((r) => r.unitId && input.kindOf.get(r.unitId) === s.kind)
  return rows
}

// ------------------------------------------------------------------ the numbers

/** Why a trip-based number has no value yet. Replaced by real numbers once approved trips exist. */
export const NO_TRIPS_NOTE = 'Starts once trip sheets are approved.'

export function computeSpendMetrics(input: SpendInput, scope: Scope): MetricValue[] {
  const months = monthsEndingAt(scope.to, 6)
  const prev = { ...scope, ...previousRange(scope) }
  const monthScope = (ym: string): Scope => ({ ...scope, from: `${ym}-01`, to: lastDayOf(ym) })

  const excludedWo = input.wos.filter((w) => w.review !== 'approved' && woInScope(w, scope, input)).length
  const excludedPo = input.pos.filter((p) => p.review !== 'approved' && poInScope(p, scope, input)).length
  const approvedRows = scopedSpend(input, scope).length

  const spend = (s: Scope) => sum(scopedSpend(input, s).map((r) => r.cadMinor))
  const woCount = (s: Scope) => input.wos.filter((w) => w.review === 'approved' && inRange(w.date, s) && woInScope(w, s, input)).length
  const perUnit = (s: Scope) => {
    const n = input.activeUnits.filter((u) => (s.unit ? u.id === s.unit : s.kind === 'all' || u.kind === s.kind)).length
    return n ? Math.round(sum(scopedSpend(input, s).filter((r) => r.unitId).map((r) => r.cadMinor)) / n) : 0
  }
  const due = (s: Scope) =>
    sum(input.pos.filter((p) => p.review === 'approved' && p.payment === 'due' && inRange(p.date, s) && poInScope(p, s, input)).map((p) => p.cadMinor ?? 0))

  const build = (id: string, fn: (s: Scope) => number, excludedRows: number): MetricValue => ({
    id,
    value: fn(scope),
    previous: fn(prev),
    trend: months.map((m) => fn(monthScope(m))),
    trendLabels: months.map(monthLabel),
    approvedRows,
    excludedRows,
  })
  // Trip-based numbers need approved trip sheets. Until those tables are in use there is nothing to add up: say so, never a zero.
  const noTrips = (id: string): MetricValue => ({ id, value: null, previous: null, trend: [], trendLabels: [], approvedRows: 0, excludedRows: 0, note: NO_TRIPS_NOTE })

  return [
    noTrips(metrics.earnings.id),
    noTrips(metrics.margin.id),
    noTrips(metrics.fuelPerMile.id),
    build(metrics.spendTotal.id, spend, excludedWo + excludedPo),
    build(metrics.workOrders.id, woCount, excludedWo),
    build(metrics.perUnit.id, perUnit, excludedWo + excludedPo),
    build(metrics.poDue.id, due, excludedPo),
  ]
}
