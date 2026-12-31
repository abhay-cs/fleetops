// What saving a trip needs, shared by the dispatch routes and the order routes (a trip on an order is a dispatch row):
// truck routes cached per lane, place lookups, trip-number rules and "make this the driver's rate".
import { dispatchNumber } from '../../shared/dispatch'
import { createRouter, estimateProvider, staysInCanada, withFallback, type RouteStore } from '../../shared/routing'
import type { DriverPay, Location, PortOfEntry, RoutePlan } from '../../shared/types'
import { ORS_DOMESTIC_ROUTE_PROVIDER, ORS_ROUTE_PROVIDER, orsRouteProvider } from '../geo/ors'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { toLocation, type LocationRow } from './rows'

/**
 * route_cache in D1. With a real provider configured, a lane cached from another source (the straight-line estimate,
 * e.g. while ORS was down or before the key was set) counts as not cached, so it is routed properly next time.
 */
function d1RouteStore(db: D1Database, preferred: string | null): RouteStore {
  return {
    async get(key) {
      const r = await db
        .prepare(`SELECT key, km, minutes, line, provider, fetched_at AS fetchedAt FROM route_cache WHERE key = ?`)
        .bind(key)
        .first<{ key: string; km: number; minutes: number | null; line: string; provider: string; fetchedAt: string }>()
      if (!r || (preferred && r.provider !== preferred)) return undefined
      return { key: r.key, km: r.km, minutes: r.minutes, line: JSON.parse(r.line) as [number, number][], provider: r.provider, cached: true, fetchedAt: r.fetchedAt }
    },
    async set(key, plan) {
      await db
        .prepare(`INSERT OR REPLACE INTO route_cache (key, km, minutes, line, provider, fetched_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(key, plan.km, plan.minutes, JSON.stringify(plan.line), plan.provider, plan.fetchedAt)
        .run()
    },
  }
}

/**
 * Truck routes from OpenRouteService when ORS_API_KEY is set (estimate as a labelled fallback); estimate otherwise.
 * Canada-to-Canada lanes are routed without leaving Canada; a route cached before that rule (old label) is routed again.
 */
/** Drop cached routes that start or end at these places (their pin moved). Lane keys are `origin>destination@port…`. */
export function routeCacheClear(db: D1Database, locationIds: string[]): D1PreparedStatement[] {
  return locationIds.map((id) => db.prepare(`DELETE FROM route_cache WHERE instr(key, ?1 || '>') = 1 OR instr(key, '>' || ?1 || '@') > 0`).bind(id))
}

export function routeFor(env: Env, origin: Location, destination: Location, port: PortOfEntry | null): Promise<RoutePlan> {
  const provider = env.ORS_API_KEY
    ? withFallback(orsRouteProvider({ key: env.ORS_API_KEY }), estimateProvider, (err) =>
        console.error(JSON.stringify({ route: 'dispatch/route', fallback: 'estimate', error: err instanceof Error ? err.message : String(err) })),
      )
    : estimateProvider
  const preferred = env.ORS_API_KEY ? (staysInCanada(origin, destination) ? ORS_DOMESTIC_ROUTE_PROVIDER : ORS_ROUTE_PROVIDER) : null
  return createRouter(provider, d1RouteStore(env.DB, preferred))(origin, destination, port)
}

export async function loadLocation(db: D1Database, id: string | null | undefined): Promise<Location | null> {
  if (!id) return null
  const r = await db.prepare(`SELECT * FROM locations WHERE id = ?`).bind(id).first<LocationRow>()
  return r ? toLocation(r) : null
}

export async function loadPort(db: D1Database, id: string | null | undefined): Promise<PortOfEntry | null> {
  if (!id) return null
  return db.prepare(`SELECT id, name, lat, lon FROM ports_of_entry WHERE id = ? AND active = 1`).bind(id).first<PortOfEntry>()
}

export const isUniqueClash = (err: unknown) => err instanceof Error && /UNIQUE/i.test(err.message) && /seq/i.test(err.message)

/** Another dispatch already carries this trip number (a number is one trip, one envelope). */
export const numberTaken = async (db: D1Database, seq: number, exceptId: string | null) =>
  !!(await db.prepare(`SELECT 1 AS hit FROM dispatches WHERE seq = ? AND (? IS NULL OR id <> ?)`).bind(seq, exceptId, exceptId).first())
export const takenMessage = (seq: number) => `Trip ${dispatchNumber(seq)} is already used by another dispatch. Leave the number blank for the next one, or pick another.`

/** The next trip number: after the highest issued, or where Settings says to start. Used inside an INSERT. */
export const NEXT_SEQ_SQL = `(SELECT MAX(COALESCE(MAX(seq), 0) + 1, COALESCE((SELECT CAST(value AS INTEGER) FROM app_settings WHERE key = 'first_trip_number'), 1)) FROM dispatches)`

/** The trip is on an approved trip sheet: its number can't change and it can't be removed. */
export const onApprovedSheet = async (db: D1Database, dispatchId: string) =>
  !!(await db
    .prepare(`SELECT 1 AS hit FROM trip_dispatches td JOIN trips t ON t.id = td.trip_id WHERE td.dispatch_id = ? AND t.review_status = 'approved'`)
    .bind(dispatchId)
    .first())

/**
 * "Make this the driver's rate" ticked on the form: the per-mile pay becomes the driver's rate on the driver list, so the
 * next trip for them starts from it. Logged like an edit on the Drivers page.
 */
export function driverRateStmts(db: D1Database, p: { save: boolean; driver: { id: string; rate: number | null } | null; driverPay: DriverPay | null }, user: string): D1PreparedStatement[] {
  const d = p.driver
  if (!p.save || !d || p.driverPay?.type !== 'per_mile' || d.rate === p.driverPay.unitPriceMinor) return []
  const show = (v: number | null) => (v == null ? null : (v / 100).toFixed(2))
  return [
    db.prepare(`UPDATE drivers SET pay_per_mile_minor = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(p.driverPay.unitPriceMinor, d.id),
    db
      .prepare(`INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by) VALUES (?, NULL, 'drivers', ?, 'payPerMileMinor', ?, ?, ?)`)
      .bind(uuidv7(), d.id, show(d.rate), show(p.driverPay.unitPriceMinor), user),
    changeStmt(db, 'drivers', d.id),
  ]
}
