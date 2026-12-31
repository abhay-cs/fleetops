// Stops on orders and trips (2026-12-09, migration 0022). An order's stops are typed on the order form; a trip's stops are
// worked out from the orders it carries (shared/stops.ts) and stored in dispatch_stops, with the trip's planned km routed
// leg by leg through them (each leg cached per lane in route_cache). A plain A → B order or trip has no rows: unchanged.
import { driverPayFor } from '../../shared/dispatch'
import { orderPlaces, planTripStops, stopsText, type TripOrderPlaces } from '../../shared/stops'
import type { Location, OrderStop, PortOfEntry, RoutePlan, StopKind, RouteStop } from '../../shared/types'
import { LOC_JSON, loadDispatch, toLocation, type LocationRow } from '../dispatch/rows'
import { onApprovedSheet, routeFor } from '../dispatch/save'
import { uuidv7 } from '../lib/ids'

const CHUNK = 80
async function inChunks<T>(ids: readonly string[], run: (part: string[], marks: string) => Promise<T[]>): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK)
    out.push(...(await run(part, part.map(() => '?').join(','))))
  }
  return out
}

// ------------------------------------------------------------------ loading

export async function loadOrderStops(db: D1Database, orderIds: readonly string[]): Promise<Map<string, OrderStop[]>> {
  const rows = await inChunks(orderIds, async (part, marks) =>
    (
      await db
        .prepare(`SELECT s.id, s.order_id, s.kind, s.stop_on, ${LOC_JSON('l')} AS loc FROM order_stops s JOIN locations l ON l.id = s.location_id WHERE s.order_id IN (${marks}) ORDER BY s.order_id, s.position`)
        .bind(...part)
        .all<{ id: string; order_id: string; kind: StopKind; stop_on: string | null; loc: string }>()
    ).results,
  )
  const out = new Map<string, OrderStop[]>()
  for (const r of rows) (out.get(r.order_id) ?? out.set(r.order_id, []).get(r.order_id)!).push({ id: r.id, kind: r.kind, location: toLocation(JSON.parse(r.loc) as LocationRow), stopOn: r.stop_on })
  return out
}

/** A trip's stored stops, grouped by place (several pick-ups and drops can happen at one stop). */
export async function loadTripStops(db: D1Database, dispatchIds: readonly string[]): Promise<Map<string, RouteStop[]>> {
  const rows = await inChunks(dispatchIds, async (part, marks) =>
    (
      await db
        .prepare(
          `SELECT s.dispatch_id, s.position, s.kind, s.order_id, o.order_number, ${LOC_JSON('l')} AS loc FROM dispatch_stops s JOIN locations l ON l.id = s.location_id
             LEFT JOIN orders o ON o.id = s.order_id WHERE s.dispatch_id IN (${marks}) ORDER BY s.dispatch_id, s.position`,
        )
        .bind(...part)
        .all<{ dispatch_id: string; position: number; kind: string; order_id: string | null; order_number: string | null; loc: string }>()
    ).results,
  )
  const out = new Map<string, RouteStop[]>()
  const lastPos = new Map<string, number>()
  for (const r of rows) {
    const list = out.get(r.dispatch_id) ?? out.set(r.dispatch_id, []).get(r.dispatch_id)!
    const location = toLocation(JSON.parse(r.loc) as LocationRow)
    const prev = list[list.length - 1]
    // Rows of one stop are written next to each other; a new place (or a "via" row) starts a new stop.
    const same = prev && prev.location.id === location.id && lastPos.get(r.dispatch_id) === r.position - 1 && r.kind !== 'via'
    const stop = same ? prev : (list.push({ location, events: [] }), list[list.length - 1]!)
    if (r.order_id && (r.kind === 'pick' || r.kind === 'drop')) stop.events.push({ kind: r.kind, orderId: r.order_id, orderNumber: r.order_number })
    lastPos.set(r.dispatch_id, r.position)
  }
  return out
}

// ------------------------------------------------------------------ routing through stops

/**
 * The route through every place, leg by leg (each leg cached like a plain lane). The crossing goes on the first leg that
 * changes country. Two places = exactly the plain route.
 */
export async function routeThrough(env: Env, places: readonly Location[], port: PortOfEntry | null): Promise<RoutePlan> {
  if (places.length <= 2) {
    const plan = await routeFor(env, places[0]!, places[places.length - 1]!, port)
    return { ...plan, legs: [{ fromId: places[0]!.id, toId: places[places.length - 1]!.id, km: plan.km }] }
  }
  let portLeft = port
  const legs: RoutePlan[] = []
  for (let i = 1; i < places.length; i++) {
    const a = places[i - 1]!
    const b = places[i]!
    const crossing = portLeft && a.country !== b.country ? portLeft : null
    if (crossing) portLeft = null
    // Sequential: the routing service has a per-minute limit, and most legs come from the cache anyway.
    legs.push(a.id === b.id ? { key: '', km: 0, minutes: 0, line: [], provider: 'same place', cached: true, fetchedAt: '' } : await routeFor(env, a, b, crossing))
  }
  const real = legs.filter((l) => l.provider !== 'same place')
  const estimate = real.find((l) => l.provider.startsWith('Estimate'))
  return {
    key: places.map((p) => p.id).join('>') + `@${port?.id ?? '-'}`,
    km: Math.round(legs.reduce((s, l) => s + l.km, 0) * 10) / 10,
    minutes: legs.some((l) => l.minutes == null) ? null : legs.reduce((s, l) => s + (l.minutes ?? 0), 0),
    line: legs.flatMap((l) => l.line),
    provider: (estimate ?? real[0])?.provider ?? 'Estimate (straight line × 1.2)',
    cached: real.every((l) => l.cached),
    fetchedAt: real.map((l) => l.fetchedAt).sort().at(-1) ?? new Date().toISOString(),
    legs: legs.map((l, i) => ({ fromId: places[i]!.id, toId: places[i + 1]!.id, km: l.km })),
  }
}

// ------------------------------------------------------------------ a trip's stops from its orders

interface OrderHead {
  id: string
  order_number: string | null
  origin: string
  destination: string
}

/** The places of each order, oldest order first (the order a trip was made for comes first). */
export async function orderPlacesOf(db: D1Database, orderIds: readonly string[]): Promise<TripOrderPlaces[]> {
  if (!orderIds.length) return []
  const heads = await inChunks(orderIds, async (part, marks) =>
    (
      await db
        .prepare(
          `SELECT o.id, o.order_number, ${LOC_JSON('ol')} AS origin, ${LOC_JSON('dl')} AS destination FROM orders o JOIN locations ol ON ol.id = o.origin_id
             JOIN locations dl ON dl.id = o.destination_id WHERE o.id IN (${marks}) ORDER BY o.created_at, o.id`,
        )
        .bind(...part)
        .all<OrderHead>()
    ).results,
  )
  const stops = await loadOrderStops(db, orderIds)
  return heads.map((h) => ({
    id: h.id,
    number: h.order_number,
    places: orderPlaces({ origin: toLocation(JSON.parse(h.origin) as LocationRow), destination: toLocation(JSON.parse(h.destination) as LocationRow), stops: stops.get(h.id) ?? [] }),
  }))
}

export const tripOrderIds = async (db: D1Database, dispatchId: string) =>
  (await db.prepare(`SELECT order_id FROM order_trips WHERE dispatch_id = ?`).bind(dispatchId).all<{ order_id: string }>()).results.map((r) => r.order_id)

/** A trip only keeps rows when it stops somewhere between its ends or carries more than one order. */
const worthKeeping = (stops: RouteStop[], orderCount: number) => stops.length > 2 || orderCount > 1

/** Rows for the trip's stops (replacing what was there). */
export function tripStopStmts(db: D1Database, dispatchId: string, stops: RouteStop[], orderCount: number): D1PreparedStatement[] {
  const out = [db.prepare(`DELETE FROM dispatch_stops WHERE dispatch_id = ?`).bind(dispatchId)]
  if (!worthKeeping(stops, orderCount)) return out
  let pos = 0
  for (const s of stops) {
    const events = s.events.length ? s.events : [null]
    for (const e of events)
      out.push(db.prepare(`INSERT INTO dispatch_stops (dispatch_id, position, location_id, kind, order_id) VALUES (?, ?, ?, ?, ?)`).bind(dispatchId, pos++, s.location.id, e?.kind ?? 'via', e?.orderId ?? null))
  }
  return out
}

const sameStops = (a: RouteStop[], b: RouteStop[]) =>
  a.length === b.length && a.every((s, i) => s.location.id === b[i]!.location.id && JSON.stringify(s.events.map((e) => [e.kind, e.orderId])) === JSON.stringify(b[i]!.events.map((e) => [e.kind, e.orderId])))

/** Stop list for the edit log: "Saint-Hubert → Laval → Winnipeg"; a plain trip reads as its two ends. */
export const tripStopsText = (stops: RouteStop[], from: Location, to: Location) => stopsText(stops.length ? stops.map((s) => s.location) : [from, to])

/**
 * Work a trip's stops out again from the orders it carries now, and when they changed, re-route it through them and write
 * the stops, planned km and per-mile driver pay (logged). Callers re-share the orders' prices afterwards (recomputeShares).
 * Returns whether anything changed.
 */
export async function syncTripStops(env: Env, dispatchId: string, user: string): Promise<boolean> {
  const db = env.DB
  const d = await loadDispatch(db, dispatchId)
  // An approved trip sheet's numbers never change underneath it.
  if (!d || (await onApprovedSheet(db, dispatchId))) return false
  const orders = await orderPlacesOf(db, await tripOrderIds(db, dispatchId))
  const { stops } = planTripStops({ from: d.origin, to: d.destination }, orders)
  const before = (await loadTripStops(db, [dispatchId])).get(dispatchId) ?? []
  const keep = worthKeeping(stops, orders.length)
  const after = keep ? stops : []
  if (sameStops(before, after)) return false
  const placesBefore = before.length ? before.map((s) => s.location.id) : [d.origin.id, d.destination.id]
  const placesAfter = stops.map((s) => s.location.id)
  const reroute = placesBefore.join('>') !== placesAfter.join('>')
  const km = reroute ? (await routeThrough(env, stops.map((s) => s.location), d.port)).km : d.plannedKm
  const pay = d.driverPay?.type === 'per_mile' && reroute ? driverPayFor('per_mile', d.driverPay.unitPriceMinor, km) : null
  await db.batch([
    ...tripStopStmts(db, dispatchId, stops, orders.length),
    ...(reroute
      ? [
          db
            .prepare(`UPDATE dispatches SET planned_km = ?, driver_pay_quantity = COALESCE(?, driver_pay_quantity), driver_pay_minor = COALESCE(?, driver_pay_minor), updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`)
            .bind(km, pay?.quantity ?? null, pay?.totalMinor ?? null, user, dispatchId),
          db
            .prepare(`INSERT INTO dispatch_edits (id, dispatch_id, field, old_value, new_value, edited_by) VALUES (?, ?, 'stops', ?, ?, ?)`)
            .bind(uuidv7(), dispatchId, tripStopsText(before, d.origin, d.destination), tripStopsText(stops, d.origin, d.destination), user),
        ]
      : []),
  ])
  return true
}
