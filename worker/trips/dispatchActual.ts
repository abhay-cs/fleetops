// What a dispatch shows once paperwork exists: the envelope it is on (`tripSheetIds`) and what its leg actually was
// (`actual`: miles, fuel, tolls/other, margin). The legs come from the same shared model the trip screens use
// (shared/tripModel.ts legsOf), so the numbers on the dispatch page and on the trip review cannot differ.
import { dispatchActualOf } from '../../shared/tripLink'
import { legsOf, linkIndexOf, loadsOf, tripLabel } from '../../shared/tripModel'
import type { Dispatch, DispatchActual } from '../../shared/types'
import { buildTripWorld, loadTripRows } from './repo'

/** Ids bound in one statement stay under D1's 100-parameter limit; past this, load every linked trip instead. */
const MAX_BOUND_TRIPS = 90

/**
 * The same dispatches with `tripSheetIds` and `actual` filled in for the ones that are on an envelope. One query finds the
 * links; the trips are only loaded (once, together) when at least one dispatch in the list is linked.
 */
export async function withTripLinks(db: D1Database, dispatches: Dispatch[]): Promise<Dispatch[]> {
  if (!dispatches.length) return dispatches
  const { results } = await db.prepare(`SELECT dispatch_id, trip_id FROM trip_dispatches`).all<{ dispatch_id: string; trip_id: string }>()
  if (!results.length) return dispatches
  const tripOf = new Map(results.map((r) => [r.dispatch_id, r.trip_id]))
  const tripIds = [...new Set(dispatches.map((d) => tripOf.get(d.id)).filter((x): x is string => !!x))]
  if (!tripIds.length) return dispatches

  const trips =
    tripIds.length <= MAX_BOUND_TRIPS
      ? await loadTripRows(db, `WHERE t.id IN (${tripIds.map(() => '?').join(',')})`, tripIds)
      : await loadTripRows(db, `WHERE t.id IN (SELECT trip_id FROM trip_dispatches)`)
  const world = await buildTripWorld(db, trips)
  const links = linkIndexOf(trips)
  const actual = new Map<string, DispatchActual>()
  for (const t of trips) {
    const label = tripLabel(t, t.unitId ? world.unitNumber(t.unitId) : undefined)
    for (const leg of legsOf(t, loadsOf(t, world, links), world).legs) {
      if (leg.dispatchId) actual.set(leg.dispatchId, dispatchActualOf({ id: t.id, label, reviewStatus: t.reviewStatus, documentId: t.documentId }, leg))
    }
  }
  return dispatches.map((d) => {
    const tripId = tripOf.get(d.id)
    return tripId ? { ...d, tripSheetIds: [tripId], actual: actual.get(d.id) ?? null } : d
  })
}

export async function withTripLink(db: D1Database, dispatch: Dispatch): Promise<Dispatch> {
  return (await withTripLinks(db, [dispatch]))[0]!
}
