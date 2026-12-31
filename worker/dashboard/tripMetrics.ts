// The trip-based dashboard cards (earnings, margin, fuel cost per mile) from approved trip sheets: a trip counts on its end date; earnings are the linked dispatches' prices, fuel
// is what the truck's purchases cost, and repairs on trucks come off the margin. Money stays in integer minor units.
import { monthLabel } from '../../shared/format'
import { metrics } from '../../shared/metrics'
import { loadsOf, tripAllocation, tripEarnings, tripMatchesScope, tripMiles, type TripRow } from '../../shared/tripModel'
import type { MetricValue } from '../../shared/types'
import { buildTripWorld, loadTripRows } from '../trips/repo'
import { lastDayOf, monthsEndingAt, previousRange, truckRepairs, type Scope, type SpendInput } from './spend'

interface TripFacts {
  trip: TripRow
  earnings: number
  fuel: number
  tollsOther: number
  miles: number
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const inRange = (d: string, r: { from: string; to: string }) => d >= r.from && d <= r.to

/** Earnings, margin and fuel per mile, or null when no trip has been approved yet (then the cards say so, never a zero). */
export async function computeTripMetrics(db: D1Database, input: SpendInput, scope: Scope): Promise<MetricValue[] | null> {
  const trips = await loadTripRows(db)
  const approved = trips.filter((t) => t.reviewStatus === 'approved' && t.unitId)
  if (!approved.length) return null
  const world = await buildTripWorld(db, trips)
  const facts: TripFacts[] = approved.map((trip) => {
    const truck = tripAllocation(trip, world).get(trip.unitId!)
    return { trip, earnings: tripEarnings(trip, loadsOf(trip, world)) ?? 0, fuel: truck?.fuelCadMinor ?? 0, tollsOther: (truck?.tollsCadMinor ?? 0) + (truck?.otherCadMinor ?? 0), miles: tripMiles(trip) ?? 0 }
  })
  const inScope = (s: Scope) => (s.kind === 'trailer' ? [] : facts.filter((f) => inRange(f.trip.endDate, s) && tripMatchesScope(f.trip, s)))
  const totals = (s: Scope) => {
    const rows = inScope(s)
    const earnings = sum(rows.map((f) => f.earnings))
    const fuel = sum(rows.map((f) => f.fuel))
    const miles = sum(rows.map((f) => f.miles))
    return { earnings, margin: earnings - fuel - sum(rows.map((f) => f.tollsOther)) - truckRepairs(input, s), fuelPerMile: miles ? fuel / miles : 0 }
  }
  const months = monthsEndingAt(scope.to, 6)
  const prev = { ...scope, ...previousRange(scope) }
  const monthScope = (ym: string): Scope => ({ ...scope, from: `${ym}-01`, to: lastDayOf(ym) })
  const excluded = trips.filter((t) => t.reviewStatus !== 'approved' && tripMatchesScope(t, scope)).length
  const approvedRows = inScope(scope).length
  const build = (id: string, key: 'earnings' | 'margin' | 'fuelPerMile'): MetricValue => ({
    id,
    value: totals(scope)[key],
    previous: totals(prev)[key],
    trend: months.map((m) => totals(monthScope(m))[key]),
    trendLabels: months.map(monthLabel),
    approvedRows,
    excludedRows: excluded,
  })
  return [build(metrics.earnings.id, 'earnings'), build(metrics.margin.id, 'margin'), build(metrics.fuelPerMile.id, 'fuelPerMile')]
}
