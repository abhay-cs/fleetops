// Dead miles on D1 (migration 0023): one row per trip whose truck had to drive there empty. The rules are in
// shared/deadMiles.ts; this file works the rows out again after a trip is saved or removed, routes the ones that changed, and
// loads them for the order, dispatch and trip-sheet screens. Their cost comes off the next trip's margin (shared/orders.ts
// before the trip sheet is in, shared/tripLink.ts after); nothing here touches a trip's price, share or driver pay.
import { deadMilesCost, deadMilesOf, deadRuns, worthShowing, type ChainTrip } from '../../shared/deadMiles'
import { placeName } from '../../shared/dispatch'
import type { DeadMiles, DeadMilesInput, Dispatch, Location } from '../../shared/types'
import { isOrsProvider } from '../geo/ors'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { addDays, localDay } from '../lib/time'
import { LOC_JSON, toLocation, type LocationRow } from './rows'
import { loadLocation, onApprovedSheet, routeFor } from './save'

/** Written as `updated_by` when no person asked for it. */
const NIGHTLY = 'system'

// ------------------------------------------------------------------ loading

interface LoadedRow {
  dispatch_id: string
  source: DeadMiles['source']
  km: number | null
  provider: string | null
  prev_id: string | null
  prev_seq: number | null
  prev_end: string | null
  rate: number | null
  from_loc: string | null
  to_loc: string
}

/** The dead miles before each of these trips. `fuelPerKm`: the fleet fuel estimate (cents per km), when the caller shows costs. */
export async function loadDeadMiles(db: D1Database, dispatchIds: readonly string[], fuelPerKm: number | null = null): Promise<Map<string, DeadMiles>> {
  const out = new Map<string, DeadMiles>()
  for (let i = 0; i < dispatchIds.length; i += 80) {
    const part = dispatchIds.slice(i, i + 80)
    const { results } = await db
      .prepare(
        `SELECT m.dispatch_id, m.source, m.km, m.provider, p.id AS prev_id, p.seq AS prev_seq, COALESCE(p.delivery_on, p.pickup_on) AS prev_end, dr.pay_per_mile_minor AS rate,
                CASE WHEN f.id IS NULL THEN NULL ELSE ${LOC_JSON('f')} END AS from_loc, ${LOC_JSON('t')} AS to_loc
           FROM dispatch_dead_miles m JOIN dispatches d ON d.id = m.dispatch_id JOIN locations t ON t.id = m.to_location_id
           LEFT JOIN locations f ON f.id = m.from_location_id LEFT JOIN dispatches p ON p.id = m.prev_dispatch_id LEFT JOIN drivers dr ON dr.id = d.driver_id
          WHERE m.dispatch_id IN (${part.map(() => '?').join(',')})`,
      )
      .bind(...part)
      .all<LoadedRow>()
    for (const r of results)
      out.set(
        r.dispatch_id,
        view({
          source: r.source,
          from: r.from_loc ? toLocation(JSON.parse(r.from_loc) as LocationRow) : null,
          to: toLocation(JSON.parse(r.to_loc) as LocationRow),
          km: r.km,
          provider: r.provider,
          prev: r.prev_id ? { id: r.prev_id, number: String(r.prev_seq), endedOn: r.prev_end! } : null,
          rate: r.rate,
          fuelPerKm,
        }),
      )
  }
  return out
}

function view(x: { source: DeadMiles['source']; from: Location | null; to: Location; km: number | null; provider: string | null; prev: DeadMiles['prev']; rate: number | null; fuelPerKm: number | null }): DeadMiles {
  const cost = x.km == null ? { fuelCadMinor: null, driverPayCadMinor: null } : deadMilesCost(x.km, x.fuelPerKm, x.rate)
  return { source: x.source, from: x.from, to: x.to, km: x.km, miles: x.km == null ? 0 : deadMilesOf(x.km), estimated: x.provider != null && !isOrsProvider(x.provider), prev: x.prev, ...cost }
}

/** The same dispatches with their dead miles filled in. */
export async function withDeadMiles(db: D1Database, dispatches: Dispatch[], fuelPerKm: number | null = null): Promise<Dispatch[]> {
  if (!dispatches.length) return dispatches
  const dead = await loadDeadMiles(db, dispatches.map((d) => d.id), fuelPerKm)
  return dead.size ? dispatches.map((d) => ({ ...d, deadMiles: dead.get(d.id) ?? null })) : dispatches
}

// ------------------------------------------------------------------ working them out

interface TruckTrip extends ChainTrip {
  approved: number
}
interface StoredRow {
  dispatch_id: string
  prev_dispatch_id: string | null
  unit_id: string
  from_location_id: string | null
  to_location_id: string
  provider: string | null
  source: DeadMiles['source']
}

/** Trips are loaded well before and after the ones written, so the first one written still sees the trip before it. */
const MARGIN_DAYS = 60
const WRITE_AFTER_DAYS = 45

const truckTrips = async (db: D1Database, unitId: string, from: string, to: string) =>
  (
    await db
      .prepare(
        `SELECT d.id, d.seq, d.origin_id AS originId, d.destination_id AS destinationId, d.pickup_on AS pickupOn, d.delivery_on AS deliveryOn,
                EXISTS (SELECT 1 FROM trip_dispatches td JOIN trips t ON t.id = td.trip_id WHERE td.dispatch_id = d.id AND t.review_status = 'approved') AS approved
           FROM dispatches d WHERE d.unit_id = ? AND d.pickup_on BETWEEN ? AND ?`,
      )
      .bind(unitId, from, to)
      .all<TruckTrip>()
  ).results

async function routeKm(env: Env, fromId: string, toId: string) {
  const [from, to] = await Promise.all([loadLocation(env.DB, fromId), loadLocation(env.DB, toId)])
  return from && to ? routeFor(env, from, to, null) : null
}

const upsert = (db: D1Database, r: { dispatchId: string; prevId: string | null; unitId: string; fromId: string | null; toId: string; km: number | null; provider: string | null; source: DeadMiles['source'] }, user: string) =>
  db
    .prepare(
      `INSERT INTO dispatch_dead_miles (dispatch_id, prev_dispatch_id, unit_id, from_location_id, to_location_id, km, provider, source, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (dispatch_id) DO UPDATE SET prev_dispatch_id = excluded.prev_dispatch_id, unit_id = excluded.unit_id, from_location_id = excluded.from_location_id,
         to_location_id = excluded.to_location_id, km = excluded.km, provider = excluded.provider, source = excluded.source, updated_by = excluded.updated_by,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    )
    .bind(r.dispatchId, r.prevId, r.unitId, r.fromId, r.toId, r.km, r.provider, r.source, user)

/** One truck's trips around these dates. Rows on approved trip sheets never change; what a person set stays for that truck. */
async function syncTruck(env: Env, unitId: string, dates: readonly string[], user: string): Promise<void> {
  const db = env.DB
  const sorted = [...dates].sort()
  const first = sorted[0]!
  const last = sorted[sorted.length - 1]!
  const all = await truckTrips(db, unitId, addDays(first, -MARGIN_DAYS), addDays(last, MARGIN_DAYS))
  const runs = new Map(deadRuns(all).map((r) => [r.dispatchId, r]))
  const mine = all.filter((t) => t.pickupOn >= addDays(first, -1) && t.pickupOn <= addDays(last, WRITE_AFTER_DAYS))
  const stored = new Map<string, StoredRow>()
  for (let i = 0; i < mine.length; i += 80) {
    const part = mine.slice(i, i + 80)
    const { results } = await db.prepare(`SELECT * FROM dispatch_dead_miles WHERE dispatch_id IN (${part.map(() => '?').join(',')})`).bind(...part.map((t) => t.id)).all<StoredRow>()
    for (const r of results) stored.set(r.dispatch_id, r)
  }
  const stmts: D1PreparedStatement[] = []
  for (const t of mine) {
    if (t.approved) continue
    const row = stored.get(t.id)
    const byPerson = row && row.unit_id === unitId && row.source !== 'auto' ? row : null
    if (byPerson?.source === 'none') continue
    const run = runs.get(t.id)
    const fromId = byPerson ? byPerson.from_location_id : (run?.fromId ?? null)
    const prevId = byPerson ? null : (run?.prevDispatchId ?? null)
    if (!fromId || fromId === t.originId) {
      if (row) stmts.push(db.prepare(`DELETE FROM dispatch_dead_miles WHERE dispatch_id = ?`).bind(t.id))
      continue
    }
    // Same drive as before, measured on real roads (or no road service to ask): nothing to do.
    const samePlaces = row && row.unit_id === unitId && row.from_location_id === fromId && row.to_location_id === t.originId
    if (samePlaces && row.prev_dispatch_id === prevId && (!env.ORS_API_KEY || isOrsProvider(row.provider ?? ''))) continue
    const plan = await routeKm(env, fromId, t.originId)
    if (!plan) continue
    if (!byPerson && !worthShowing(plan.km)) {
      if (row) stmts.push(db.prepare(`DELETE FROM dispatch_dead_miles WHERE dispatch_id = ?`).bind(t.id))
      continue
    }
    // The road service being down never replaces a real distance for the same drive.
    if (samePlaces && row.prev_dispatch_id === prevId && !isOrsProvider(plan.provider)) continue
    stmts.push(upsert(db, { dispatchId: t.id, prevId, unitId, fromId, toId: t.originId, km: plan.km, provider: plan.provider, source: byPerson ? 'typed' : 'auto' }, user))
  }
  if (!stmts.length) return
  stmts.push(changeStmt(db, 'dispatch'))
  for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90))
}

/** What decides a trip's place in its truck's chain; pass the trip before and after an edit. */
export type TruckSpot = { unitId: string | null; pickupOn: string; deliveryOn: string | null }
export const spotOf = (d: Pick<Dispatch, 'unit' | 'pickupOn' | 'deliveryOn'>): TruckSpot => ({ unitId: d.unit?.id ?? null, pickupOn: d.pickupOn, deliveryOn: d.deliveryOn })

/**
 * After a trip was saved or removed: work the dead miles out again for the truck(s) it was and is on. The trip is already
 * saved, so trouble here is logged and left for the nightly run instead of failing the save.
 */
export async function syncDeadMiles(env: Env, spots: readonly TruckSpot[], user: string): Promise<void> {
  try {
    // A trip whose truck was taken off, or changed, has nothing to do with the old truck's chain any more.
    await env.DB.prepare(
      `DELETE FROM dispatch_dead_miles WHERE EXISTS (SELECT 1 FROM dispatches d WHERE d.id = dispatch_id AND d.unit_id IS NOT dispatch_dead_miles.unit_id)
         AND NOT EXISTS (SELECT 1 FROM trip_dispatches td JOIN trips t ON t.id = td.trip_id WHERE td.dispatch_id = dispatch_dead_miles.dispatch_id AND t.review_status = 'approved')`,
    ).run()
    const byTruck = new Map<string, string[]>()
    for (const s of spots) if (s.unitId) byTruck.set(s.unitId, [...(byTruck.get(s.unitId) ?? []), s.pickupOn, ...(s.deliveryOn ? [s.deliveryOn] : [])])
    for (const [unitId, dates] of byTruck) await syncTruck(env, unitId, dates, user)
  } catch (err) {
    console.error(JSON.stringify({ job: 'dead_miles', error: err instanceof Error ? err.message : String(err) }))
  }
}

/** Nightly: every truck with a trip in the last 30 days or ahead. Fills in older trips and swaps estimates for real routes. */
export async function syncRecentDeadMiles(env: Env, today = localDay(Date.now())): Promise<number> {
  const { results } = await env.DB.prepare(`SELECT unit_id AS unitId, MIN(pickup_on) AS first, MAX(pickup_on) AS last FROM dispatches WHERE unit_id IS NOT NULL AND pickup_on >= ? GROUP BY unit_id`)
    .bind(addDays(today, -30))
    .all<{ unitId: string; first: string; last: string }>()
  for (const r of results) await syncDeadMiles(env, [{ unitId: r.unitId, pickupOn: r.first, deliveryOn: r.last }], NIGHTLY)
  return results.length
}

/** Statements to run before a trip is deleted. The trips after it are worked out again by syncDeadMiles. */
export const deadMilesDeleteStmts = (db: D1Database, dispatchId: string) => [db.prepare(`DELETE FROM dispatch_dead_miles WHERE dispatch_id = ?1 OR prev_dispatch_id = ?1`).bind(dispatchId)]

// ------------------------------------------------------------------ the forms

/** What a trip would get if it were saved like this (shown while the form is filled in). Null = no dead miles. */
export async function previewDeadMiles(
  env: Env,
  q: { unitId: string; originId: string; destinationId: string | null; pickupOn: string; deliveryOn: string | null; dispatchId: string | null; driverId: string | null; fromId: string | null },
  fuelPerKm: number | null,
): Promise<DeadMiles | null> {
  const db = env.DB
  const trips = (await truckTrips(db, q.unitId, addDays(q.pickupOn, -MARGIN_DAYS), addDays(q.pickupOn, MARGIN_DAYS))) as ChainTrip[]
  const self = trips.find((t) => t.id === q.dispatchId)
  const id = q.dispatchId ?? 'new'
  const chain = [...trips.filter((t) => t !== self), { id, seq: self?.seq ?? Number.MAX_SAFE_INTEGER, originId: q.originId, destinationId: q.destinationId ?? '', pickupOn: q.pickupOn, deliveryOn: q.deliveryOn }]
  const run = q.fromId ? null : deadRuns(chain).find((r) => r.dispatchId === id)
  const fromId = q.fromId ?? run?.fromId
  if (!fromId || fromId === q.originId) return null
  const [from, to, driver] = await Promise.all([
    loadLocation(db, fromId),
    loadLocation(db, q.originId),
    q.driverId ? db.prepare(`SELECT pay_per_mile_minor AS rate FROM drivers WHERE id = ?`).bind(q.driverId).first<{ rate: number | null }>() : null,
  ])
  if (!from || !to) return null
  const plan = await routeFor(env, from, to, null)
  if (run && !worthShowing(plan.km)) return null
  const prev = run ? trips.find((t) => t.id === run.prevDispatchId)! : null
  return view({ source: run ? 'auto' : 'typed', from, to, km: plan.km, provider: plan.provider, prev: prev ? { id: prev.id, number: String(prev.seq), endedOn: prev.deliveryOn ?? prev.pickupOn } : null, rate: driver?.rate ?? null, fuelPerKm })
}

const describe = (m: DeadMiles | undefined) => (!m ? null : m.source === 'none' ? 'None' : `${m.from ? placeName(m.from) : '?'} → ${placeName(m.to)}, ${m.miles} mi${m.source === 'auto' ? ' (automatic)' : ''}`)

/** A person's correction: where the truck came from, no dead miles, or back to automatic. A string is a reason to refuse. */
export async function setDeadMiles(env: Env, d: Dispatch, input: DeadMilesInput, user: string): Promise<string | null> {
  const db = env.DB
  if (!d.unit) return 'Pick the truck for this trip first.'
  if (await onApprovedSheet(db, d.id)) return `Trip ${d.number} is on an approved trip sheet, so its dead miles can't change. Send the trip sheet back to review first.`
  const before = (await loadDeadMiles(db, [d.id])).get(d.id)
  if (input.source === 'typed') {
    if (!input.fromId || !(await loadLocation(db, input.fromId))) return 'Pick where the truck came from.'
    if (input.fromId === d.origin.id) return 'That is where this trip starts. Choose “No dead miles” instead.'
    const plan = (await routeKm(env, input.fromId, d.origin.id))!
    await upsert(db, { dispatchId: d.id, prevId: null, unitId: d.unit.id, fromId: input.fromId, toId: d.origin.id, km: plan.km, provider: plan.provider, source: 'typed' }, user).run()
  } else if (input.source === 'none') {
    await upsert(db, { dispatchId: d.id, prevId: null, unitId: d.unit.id, fromId: null, toId: d.origin.id, km: null, provider: null, source: 'none' }, user).run()
  } else {
    await db.prepare(`DELETE FROM dispatch_dead_miles WHERE dispatch_id = ?`).bind(d.id).run()
    await syncDeadMiles(env, [spotOf(d)], user)
  }
  const [oldText, newText] = [describe(before), describe((await loadDeadMiles(db, [d.id])).get(d.id))]
  await db.batch([
    ...(oldText !== newText ? [db.prepare(`INSERT INTO dispatch_edits (id, dispatch_id, field, old_value, new_value, edited_by) VALUES (?, ?, 'deadMiles', ?, ?, ?)`).bind(uuidv7(), d.id, oldText, newText, user)] : []),
    changeStmt(db, 'dispatch', d.id),
  ])
  return null
}
