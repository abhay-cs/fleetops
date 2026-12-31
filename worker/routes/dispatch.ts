// Dispatch (dispatch-spec.md): customers, shared places, border crossings, planned routes and dispatch records with
// their edit history. Rules shared with the screens live in shared/dispatch.ts; arithmetic stays in code, money is
// converted once at save and frozen.
import { Hono } from 'hono'
import { z } from 'zod'
import {
  diffTracked,
  dispatchNumber,
  dispatchProblem,
  driverPayFor,
  driverPayProblem,
  groupLanes,
  placeName,
  priceTotal,
  parseTripNumber,
  pricingProblem,
  summarizeLane,
  trackedSnapshot,
  tripNumberProblem,
} from '../../shared/dispatch'
import { tripNumberQuery } from '../../shared/tripLink'
import {
  RATE_TYPES,
  type Customer,
  type Dispatch,
  type DispatchDetail,
  type DispatchEdit,
  type DispatchInput,
  type DispatchSearchHit,
  type DriverPay,
  type Location,
  type PortOfEntry,
  type RateType,
  type UnitRef,
} from '../../shared/types'
import type { AppEnv } from '../auth/access'
import { linkDispatchToEnvelope } from '../trips/autoLink'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { moneyFor } from '../lib/money'
import { isOrsProvider } from '../geo/ors'
import { loadDeadMiles, previewDeadMiles, setDeadMiles, spotOf, syncDeadMiles } from '../dispatch/deadMiles'
import { DISPATCH_SELECT, loadDispatch, toDispatch, toLocation, type DispatchRow, type LocationRow } from '../dispatch/rows'
import { driverRateStmts, isUniqueClash, loadLocation, loadPort, NEXT_SEQ_SQL, numberTaken, routeCacheClear, routeFor, takenMessage } from '../dispatch/save'
import { withTripLink, withTripLinks } from '../trips/dispatchActual'
import { fuelEstimatePerKm, orderRefsOf, recomputeShares } from '../orders/repo'
import { routeThrough, syncTripStops } from '../orders/stops'

export const dispatchRoutes = new Hono<AppEnv>()

/** What a search word is matched against: number, customer, driver, truck, places and crossing. */
const HAYSTACK = `lower('trip ' || d.seq || ' ' || c.name || ' ' || coalesce(dr.name, '') || ' ' || coalesce(u.unit_number, '') || ' ' ||
  o.city || ' ' || coalesce(o.label, '') || ' ' || t.city || ' ' || coalesce(t.label, '') || ' ' || coalesce(p.name, ''))`

/** Search words: lower-case, at most 6 (each one is a bound parameter). */
const searchTerms = (q: string | undefined) =>
  (q ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const day = (v: string | undefined, fallback: string) => (v && ISO_DAY.test(v) ? v : fallback)

// ------------------------------------------------------------------ routing (one distance(), cached in D1)

// ------------------------------------------------------------------ customers

const CUSTOMER_SQL = `SELECT c.id, c.name, c.default_currency AS defaultCurrency, c.default_rate_type AS defaultRateType,
       (SELECT COUNT(*) FROM dispatches d WHERE d.customer_id = c.id) AS tripCount,
       (SELECT MAX(d.pickup_on) FROM dispatches d WHERE d.customer_id = c.id) AS lastRunOn
  FROM customers c`

dispatchRoutes.get('/customers', async (c) => {
  const q = c.req.query('q')?.trim().toLowerCase() || null
  const { results } = await c.env.DB.prepare(
    `${CUSTOMER_SQL} WHERE (?1 IS NULL OR instr(lower(c.name), ?1) > 0) ORDER BY lastRunOn IS NULL, lastRunOn DESC, lower(c.name) LIMIT 1000`,
  )
    .bind(q)
    .all<Customer>()
  return c.json(results)
})

const NewCustomer = z.object({
  name: z.string().max(120),
  defaultCurrency: z.enum(['CAD', 'USD']).default('CAD'),
  defaultRateType: z.enum(RATE_TYPES as [RateType, ...RateType[]]).default('flat'),
})

dispatchRoutes.post('/customers', async (c) => {
  const body = NewCustomer.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send the customer’s name, currency and how they usually pay.' }, 422)
  const name = body.data.name.replace(/\s+/g, ' ').trim()
  if (name.length < 2) return c.json({ error: 'Enter the customer’s name.' }, 422)
  const db = c.env.DB
  const dupe = await db.prepare(`SELECT name FROM customers WHERE lower(name) = lower(?)`).bind(name).first<{ name: string }>()
  if (dupe) return c.json({ error: `${dupe.name} already exists.` }, 409)
  const id = uuidv7()
  await db.batch([
    db.prepare(`INSERT INTO customers (id, name, default_currency, default_rate_type) VALUES (?, ?, ?, ?)`).bind(id, name, body.data.defaultCurrency, body.data.defaultRateType),
    changeStmt(db, 'dispatch', id),
  ])
  return c.json(await db.prepare(`${CUSTOMER_SQL} WHERE c.id = ?`).bind(id).first<Customer>(), 201)
})

/** Lanes this customer ran in the date range, most recent first. */
dispatchRoutes.get('/customers/:id/lanes', async (c) => {
  const { results } = await c.env.DB.prepare(`${DISPATCH_SELECT} WHERE d.customer_id = ? AND d.pickup_on BETWEEN ? AND ? LIMIT 5000`)
    .bind(c.req.param('id'), day(c.req.query('from'), '0000-01-01'), day(c.req.query('to'), '9999-12-31'))
    .all<DispatchRow>()
  return c.json(groupLanes(await withTripLinks(c.env.DB, results.map(toDispatch))))
})

// ------------------------------------------------------------------ places, crossings, routes

/** The customer's places first (most used first), then every other place, by city. */
dispatchRoutes.get('/locations', async (c) => {
  const customer = c.req.query('customer') || null
  const { results } = await c.env.DB.prepare(
    `SELECT l.*, (SELECT COUNT(*) FROM dispatches d WHERE ?1 IS NOT NULL AND d.customer_id = ?1 AND (d.origin_id = l.id OR d.destination_id = l.id)) AS uses
       FROM locations l ORDER BY uses DESC, lower(l.city), lower(coalesce(l.label, l.address)) LIMIT 5000`,
  )
    .bind(customer)
    .all<LocationRow & { uses: number }>()
  return c.json({ customer: results.filter((l) => l.uses > 0).map(toLocation), all: results.filter((l) => l.uses === 0).map(toLocation) })
})

const NewLocation = z.object({
  label: z.string().max(120).nullish(),
  address: z.string().min(3).max(300),
  city: z.string().min(1).max(120),
  region: z.string().min(2).max(10),
  country: z.enum(['CA', 'US']),
  // Canada and the continental US / Alaska: anything else is a geocoding mistake.
  lat: z.number().min(14).max(84),
  lon: z.number().min(-180).max(-50),
  placeId: z.string().max(300).nullish(),
  precision: z.enum(['address', 'street', 'city']).nullish(),
  source: z.enum(['geocodio', 'photon', 'ors', 'town']).nullish(),
})

/** Save a picked address as a place. The same place picked again returns the saved one. */
dispatchRoutes.post('/locations', async (c) => {
  const body = NewLocation.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Pick an address from the suggestions.' }, 422)
  const l = body.data
  const label = l.label?.replace(/\s+/g, ' ').trim() || null
  const address = l.address.replace(/\s+/g, ' ').trim()
  const db = c.env.DB
  const existing = await db
    .prepare(`SELECT * FROM locations WHERE (?1 IS NOT NULL AND place_id = ?1) OR (lower(address) = lower(?2) AND lower(coalesce(label, '')) = lower(coalesce(?3, ''))) LIMIT 1`)
    .bind(l.placeId ?? null, address, label)
    .first<LocationRow>()
  if (existing) {
    // A place first saved with only a town pin (the map couldn't find the address then) takes the better pin when the
    // same Google place comes back placed on the house or street. Its cached routes go, so the next route uses the new
    // pin; dispatch distances and prices stay as saved until a dispatch is saved again.
    const better = l.precision === 'address' || l.precision === 'street'
    if (better && existing.precision === 'city' && l.placeId && existing.place_id === l.placeId) {
      await db.batch([
        db
          .prepare(`UPDATE locations SET lat = ?, lon = ?, city = ?, precision = ?, coord_source = ? WHERE id = ?`)
          .bind(l.lat, l.lon, l.city.trim(), l.precision, l.source ?? 'photon', existing.id),
        ...routeCacheClear(db, [existing.id]),
        changeStmt(db, 'dispatch', existing.id),
      ])
      const row = await db.prepare(`SELECT * FROM locations WHERE id = ?`).bind(existing.id).first<LocationRow>()
      return c.json(toLocation(row!))
    }
    return c.json(toLocation(existing))
  }
  const id = uuidv7()
  await db.batch([
    db
      .prepare(`INSERT INTO locations (id, label, address, city, region, country, lat, lon, place_id, precision, coord_source, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, label, address, l.city.trim(), l.region.trim().toUpperCase(), l.country, l.lat, l.lon, l.placeId ?? null, l.precision ?? null, l.source ?? (l.placeId ? 'photon' : 'manual'), c.get('user').email),
    changeStmt(db, 'dispatch', id),
  ])
  const row = await db.prepare(`SELECT * FROM locations WHERE id = ?`).bind(id).first<LocationRow>()
  return c.json(toLocation(row!), 201)
})

dispatchRoutes.get('/ports', async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT id, name, lat, lon FROM ports_of_entry WHERE active = 1 ORDER BY lon`).all<PortOfEntry>()
  return c.json(results)
})

dispatchRoutes.get('/route', async (c) => {
  const db = c.env.DB
  const [origin, destination, port] = await Promise.all([loadLocation(db, c.req.query('origin')), loadLocation(db, c.req.query('destination')), loadPort(db, c.req.query('port'))])
  if (!origin || !destination) return c.json({ error: 'Unknown origin or destination.' }, 422)
  // Stops in between (an order with stops): routed leg by leg.
  const viaIds = (c.req.query('via') ?? '').split(',').filter(Boolean).slice(0, 23)
  if (!viaIds.length) return c.json(await routeFor(c.env, origin, destination, port))
  const via = await Promise.all(viaIds.map((v) => loadLocation(db, v)))
  if (via.some((v) => !v)) return c.json({ error: 'Unknown stop.' }, 422)
  return c.json(await routeThrough(c.env, [origin, ...(via as Location[]), destination], port))
})

// ------------------------------------------------------------------ dispatches

dispatchRoutes.get('/dispatches', async (c) => {
  const q = c.req.query()
  const where = ['d.pickup_on BETWEEN ? AND ?']
  const binds: (string | number)[] = [day(q.from, '0000-01-01'), day(q.to, '9999-12-31')]
  const add = (clause: string, ...values: (string | number)[]) => {
    where.push(clause)
    binds.push(...values)
  }
  if (q.unit) add('d.unit_id = ?', q.unit)
  if (q.customer) add('d.customer_id = ?', q.customer)
  if (q.lane) {
    // laneKey: "<origin>>destination@<port or ->"
    const m = /^(.+)>(.+)@(.+)$/.exec(q.lane)
    if (m) {
      add('d.origin_id = ? AND d.destination_id = ?', m[1]!, m[2]!)
      if (m[3] === '-') add('d.port_id IS NULL')
      else add('d.port_id = ?', m[3]!)
    }
  }
  const rmin = Number(q.rmin)
  const rmax = Number(q.rmax)
  if (q.rmin && Number.isFinite(rmin)) add('d.amount_cad_minor >= ?', Math.round(rmin * 100))
  if (q.rmax && Number.isFinite(rmax)) add('d.amount_cad_minor <= ?', Math.round(rmax * 100))
  const tripNo = tripNumberQuery(q.q)
  if (tripNo != null) add('d.seq = ?', tripNo)
  else for (const t of searchTerms(q.q)) add(`instr(${HAYSTACK}, ?) > 0`, t)
  const { results } = await c.env.DB.prepare(`${DISPATCH_SELECT} WHERE ${where.join(' AND ')} ORDER BY d.pickup_on DESC, d.seq DESC LIMIT 2000`)
    .bind(...binds)
    .all<DispatchRow>()
  return c.json(await withTripLinks(c.env.DB, results.map(toDispatch)))
})

// Static paths before /dispatches/:id.

/** Past rates on one lane (all dates), for this customer when given. */
dispatchRoutes.get('/dispatches/lane', async (c) => {
  const q = c.req.query()
  if (!q.origin || !q.destination) return c.json({ lane: null })
  const { results } = await c.env.DB.prepare(
    // Trips that stop somewhere in between (multi-stop or a load picked up on the way) aren't A → B rates.
    `${DISPATCH_SELECT} WHERE d.origin_id = ? AND d.destination_id = ? AND (d.port_id = ?3 OR (?3 IS NULL AND d.port_id IS NULL)) AND (?4 IS NULL OR d.customer_id = ?4)
       AND NOT EXISTS (SELECT 1 FROM dispatch_stops s WHERE s.dispatch_id = d.id AND s.location_id NOT IN (d.origin_id, d.destination_id)) LIMIT 2000`,
  )
    .bind(q.origin, q.destination, q.port || null, q.customer || null)
    .all<DispatchRow>()
  return c.json({ lane: results.length ? summarizeLane(await withTripLinks(c.env.DB, results.map(toDispatch))) : null })
})

/** The truck this driver took on their most recent dispatch. A suggestion only: drivers aren't assigned to trucks. */
dispatchRoutes.get('/dispatches/suggest-unit', async (c) => {
  const driver = c.req.query('driver')
  if (!driver) return c.json({ suggestion: null })
  const r = await c.env.DB.prepare(
    `SELECT u.id, u.unit_number AS unitNumber, u.kind, d.pickup_on AS lastUsedOn
       FROM dispatches d JOIN units u ON u.id = d.unit_id
      WHERE d.driver_id = ? ORDER BY d.pickup_on DESC, d.seq DESC LIMIT 1`,
  )
    .bind(driver)
    .first<UnitRef & { lastUsedOn: string }>()
  return c.json({ suggestion: r ? { unit: { id: r.id, unitNumber: r.unitNumber, kind: r.kind }, lastUsedOn: r.lastUsedOn } : null })
})

async function loadDetail(db: D1Database, id: string): Promise<DispatchDetail | null> {
  const found = await loadDispatch(db, id)
  if (!found) return null
  const d = await withTripLink(db, found)
  const [{ results }, orders, dead] = await Promise.all([
    db
      .prepare(`SELECT id, dispatch_id AS dispatchId, field, old_value AS oldValue, new_value AS newValue, edited_by AS editedBy, edited_at AS editedAt FROM dispatch_edits WHERE dispatch_id = ? ORDER BY edited_at DESC`)
      .bind(id)
      .all<DispatchEdit>(),
    orderRefsOf(db, [id]),
    fuelEstimatePerKm(db).then((perKm) => loadDeadMiles(db, [id], perKm)),
  ])
  return { ...d, deadMiles: dead.get(id) ?? null, orders: orders.get(id) ?? [], edits: results }
}

dispatchRoutes.get('/dispatches/:id', async (c) => {
  const detail = await loadDetail(c.env.DB, c.req.param('id'))
  return detail ? c.json(detail) : c.json({ error: 'Dispatch not found.' }, 404)
})

// ------------------------------------------------------------------ dead miles

/** The dead miles a trip would get, while its form is filled in. `from`: the place a person says the truck came from. */
dispatchRoutes.get('/dead-miles/preview', async (c) => {
  const q = c.req.query()
  if (!q.unit || !q.origin || !ISO_DAY.test(q.pickup ?? '')) return c.json({ deadMiles: null })
  const deadMiles = await previewDeadMiles(
    c.env,
    { unitId: q.unit, originId: q.origin, destinationId: q.destination || null, pickupOn: q.pickup!, deliveryOn: ISO_DAY.test(q.delivery ?? '') ? q.delivery! : null, dispatchId: q.trip || null, driverId: q.driver || null, fromId: q.from || null },
    await fuelEstimatePerKm(c.env.DB),
  )
  return c.json({ deadMiles })
})

const DeadMilesBody = z.object({ source: z.enum(['auto', 'typed', 'none']), fromId: z.string().max(64).nullable().optional() })

dispatchRoutes.put('/dispatches/:id/dead-miles', async (c) => {
  const db = c.env.DB
  const d = await loadDispatch(db, c.req.param('id'))
  if (!d) return c.json({ error: 'Dispatch not found.' }, 404)
  const body = DeadMilesBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Pick where the truck came from, or no dead miles.' }, 422)
  const problem = await setDeadMiles(c.env, d, body.data, c.get('user').email)
  return problem ? c.json({ error: problem }, 422) : c.json(await loadDetail(db, d.id))
})

const DispatchBody = z.object({
  customerId: z.string().min(1).max(64),
  originId: z.string().min(1).max(64),
  destinationId: z.string().min(1).max(64),
  portId: z.string().max(64).nullable(),
  rateType: z.enum(RATE_TYPES as [RateType, ...RateType[]]),
  unitPriceMinor: z.number().int(),
  currency: z.enum(['CAD', 'USD']),
  driverId: z.string().max(64).nullable(),
  driverPayType: z.enum(RATE_TYPES as [RateType, ...RateType[]]).nullable().optional(),
  driverPayMinor: z.number().int().nullable().optional(),
  saveDriverRate: z.boolean().optional(),
  unitId: z.string().max(64).nullable(),
  pickupOn: z.string().max(10),
  deliveryOn: z.string().max(10).nullable(),
  tripNumber: z.string().max(20).nullable().optional(),
})

interface Refs {
  customer: { id: string; name: string } | null
  origin: Location | null
  destination: Location | null
  port: PortOfEntry | null
  driver: { id: string; name: string; rate: number | null } | null
  unit: UnitRef | null
}

async function loadRefs(db: D1Database, input: DispatchInput): Promise<Refs> {
  const [customer, origin, destination, port, driver, unit] = await Promise.all([
    db.prepare(`SELECT id, name FROM customers WHERE id = ?`).bind(input.customerId).first<{ id: string; name: string }>(),
    loadLocation(db, input.originId),
    loadLocation(db, input.destinationId),
    loadPort(db, input.portId),
    input.driverId ? db.prepare(`SELECT id, name, pay_per_mile_minor AS rate FROM drivers WHERE id = ?`).bind(input.driverId).first<{ id: string; name: string; rate: number | null }>() : null,
    input.unitId ? db.prepare(`SELECT id, unit_number AS unitNumber, kind FROM units WHERE id = ?`).bind(input.unitId).first<UnitRef>() : null,
  ])
  return { customer, origin, destination, port, driver, unit }
}

/** `seq`: the trip number typed on the form, or null (a new dispatch then gets the next one, an edit keeps its own). */
type Prepared = { input: DispatchInput; refs: Refs; plannedKm: number; quantity: number; totalMinor: number; driverPay: DriverPay | null; seq: number | null }

/**
 * Check the request, route it and work the total out. A string is a plain-language reason to refuse.
 * Truck routes are cached per lane and don't change, so an edit normally keeps the same distance and price.
 */
async function prepare(env: Env, raw: unknown, current?: Dispatch): Promise<Prepared | string> {
  const db = env.DB
  const body = DispatchBody.safeParse(raw)
  if (!body.success) return 'Some fields are missing or not valid. Check the form and try again.'
  const input: DispatchInput = { ...body.data }
  const numberIssue = tripNumberProblem(input.tripNumber)
  if (numberIssue) return numberIssue
  const seq = input.tripNumber?.trim() ? parseTripNumber(input.tripNumber) : null
  const refs = await loadRefs(db, input)
  const problem = dispatchProblem(input, {
    customer: !!refs.customer,
    origin: refs.origin,
    destination: refs.destination,
    port: refs.port,
    driver: !!refs.driver,
    unit: !!refs.unit,
  })
  if (problem) return problem
  const port = input.portId ? refs.port : null
  const sameLane = current && current.plannedKm != null && current.origin.id === input.originId && current.destination.id === input.destinationId && (current.port?.id ?? null) === (port?.id ?? null)
  const plan = await routeFor(env, refs.origin!, refs.destination!, port)
  // A real truck route always wins (it upgrades a dispatch first priced on the estimate). On the same lane, an
  // estimate never replaces the saved distance: the route service being down must not move a price.
  const plannedKm = sameLane && !isOrsProvider(plan.provider) ? current.plannedKm! : plan.km
  const priceIssue = pricingProblem(input.rateType, input.unitPriceMinor, plannedKm)
  if (priceIssue) return priceIssue
  const priced = priceTotal(input.rateType, input.unitPriceMinor, plannedKm)
  if (!priced) return 'The total can’t be worked out: the distance is missing.'
  // Driver pay (optional): per mile × the same planned miles as the price, or flat.
  const payIssue = driverPayProblem(input.driverPayType, input.driverPayMinor, !!refs.driver, plannedKm)
  if (payIssue) return payIssue
  const driverPay = input.driverPayMinor != null && input.driverPayType ? driverPayFor(input.driverPayType, input.driverPayMinor, plannedKm) : null
  return { input, refs: { ...refs, port }, plannedKm, quantity: priced.quantity, totalMinor: priced.totalMinor, driverPay, seq }
}

const snapshotOf = (p: Prepared, number: string) =>
  trackedSnapshot({
    number,
    pricing: { type: p.input.rateType, unitPriceMinor: p.input.unitPriceMinor, quantity: p.quantity },
    currency: p.input.currency,
    origin: p.refs.origin,
    destination: p.refs.destination,
    port: p.refs.port,
    driver: p.refs.driver,
    driverPay: p.driverPay,
    unit: p.refs.unit,
  })

const saveDriverRateStmts = (db: D1Database, p: Prepared, user: string) => driverRateStmts(db, { save: !!p.input.saveDriverRate, driver: p.refs.driver, driverPay: p.driverPay }, user)

dispatchRoutes.post('/dispatches', async (c) => {
  const db = c.env.DB
  const p = await prepare(c.env, await c.req.json().catch(() => null))
  if (typeof p === 'string') return c.json({ error: p }, 422)
  const { input } = p
  const money = await moneyFor(db, p.totalMinor, input.currency, 'explicit', input.pickupOn)
  const user = c.get('user').email
  const id = uuidv7()
  if (p.seq != null && (await numberTaken(db, p.seq, null))) return c.json({ error: takenMessage(p.seq) }, 422)
  // A typed number is used as is; otherwise the next one after the highest issued (or where Settings says to start).
  const seqSql = p.seq != null ? String(p.seq) : NEXT_SEQ_SQL
  const insert = () =>
    db.batch([
      db
        .prepare(
          `INSERT INTO dispatches (id, seq, customer_id, origin_id, destination_id, port_id, planned_km, rate_type, unit_price_minor, quantity,
             amount_original_minor, currency_original, currency_source, amount_cad_minor, fx_rate_micro, fx_rate_date, fx_provisional,
             driver_id, unit_id, pickup_on, delivery_on, created_by, updated_by, driver_pay_type, driver_pay_unit_minor, driver_pay_quantity, driver_pay_minor)
           VALUES (?1, ${seqSql}, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'explicit', ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?20, ?21, ?22, ?23, ?24)`,
        )
        .bind(
          id,
          input.customerId,
          input.originId,
          input.destinationId,
          input.portId,
          p.plannedKm,
          input.rateType,
          input.unitPriceMinor,
          p.quantity,
          p.totalMinor,
          input.currency,
          money.amountCadMinor,
          money.fxRateMicro,
          money.fxRateDate,
          money.fxProvisional ? 1 : 0,
          input.driverId,
          input.unitId,
          input.pickupOn,
          input.deliveryOn,
          user,
          p.driverPay?.type ?? null,
          p.driverPay?.unitPriceMinor ?? null,
          p.driverPay?.quantity ?? null,
          p.driverPay?.totalMinor ?? null,
        ),
      // Every trip belongs to an order: one typed here gets its own, without a TMS number yet.
      db
        .prepare(`INSERT INTO orders (id, order_number, origin_id, destination_id, port_id, pickup_on, delivery_on, created_by, updated_by) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(`ord-${id}`, input.originId, input.destinationId, input.portId, input.pickupOn, input.deliveryOn, user, user),
      db
        .prepare(
          `INSERT INTO order_customers (id, order_id, customer_id, position, rate_type, unit_price_minor, quantity, amount_original_minor, currency_original,
             currency_source, amount_cad_minor, fx_rate_micro, fx_rate_date, fx_provisional) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, 'explicit', ?, ?, ?, ?)`,
        )
        .bind(`oc-${id}`, `ord-${id}`, input.customerId, input.rateType, input.unitPriceMinor, p.quantity, p.totalMinor, input.currency, money.amountCadMinor, money.fxRateMicro, money.fxRateDate, money.fxProvisional ? 1 : 0),
      db.prepare(`INSERT INTO order_trips (order_id, dispatch_id, position, share_bp, share_cad_minor) VALUES (?, ?, 0, NULL, ?)`).bind(`ord-${id}`, id, money.amountCadMinor),
      changeStmt(db, 'dispatch', id),
      ...saveDriverRateStmts(db, p, user),
    ])
  try {
    await insert()
  } catch (err) {
    // Two dispatchers saving in the same instant can draw the same D-number; the second simply takes the next one.
    if (!isUniqueClash(err)) throw err
    // A typed number taken a moment ago is refused; an automatic one simply takes the next.
    if (p.seq != null) return c.json({ error: takenMessage(p.seq) }, 422)
    await insert()
  }
  // Its envelope may already be in (the driver handed it in before dispatch was typed up): link it by trip number.
  await linkDispatchToEnvelope(db, id)
  await syncDeadMiles(c.env, [input], user)
  return c.json(await loadDispatch(db, id), 201)
})

/**
 * After an edit on the old dispatch form: a trip that is its order's only trip with one customer is that order, so the
 * order follows it (price, customer, places, dates). Otherwise the order's price stands and the trip's share is written back.
 */
async function syncOrderFromDispatch(db: D1Database, id: string, user: string) {
  const { results } = await db.prepare(`SELECT order_id FROM order_trips WHERE dispatch_id = ?`).bind(id).all<{ order_id: string }>()
  const orderIds = results.map((r) => r.order_id)
  if (orderIds.length === 1) {
    const oid = orderIds[0]!
    const counts = await db
      .prepare(`SELECT (SELECT COUNT(*) FROM order_trips WHERE order_id = ?1) AS trips, (SELECT COUNT(*) FROM order_customers WHERE order_id = ?1) AS customers`)
      .bind(oid)
      .first<{ trips: number; customers: number }>()
    if (counts?.trips === 1 && counts.customers === 1) {
      await db.batch([
        db
          .prepare(
            `UPDATE order_customers SET customer_id = d.customer_id, rate_type = d.rate_type, unit_price_minor = d.unit_price_minor, quantity = d.quantity,
               amount_original_minor = d.amount_original_minor, currency_original = d.currency_original, currency_source = d.currency_source,
               amount_cad_minor = d.amount_cad_minor, fx_rate_micro = d.fx_rate_micro, fx_rate_date = d.fx_rate_date, fx_provisional = d.fx_provisional
               FROM (SELECT * FROM dispatches WHERE id = ?1) AS d WHERE order_customers.order_id = ?2`,
          )
          .bind(id, oid),
        db
          .prepare(
            `UPDATE orders SET origin_id = d.origin_id, destination_id = d.destination_id, port_id = d.port_id, pickup_on = d.pickup_on, delivery_on = d.delivery_on,
               updated_by = ?3, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM (SELECT * FROM dispatches WHERE id = ?1) AS d WHERE orders.id = ?2`,
          )
          .bind(id, oid, user),
      ])
    }
  }
  await recomputeShares(db, orderIds, user)
}

dispatchRoutes.put('/dispatches/:id', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const current = await loadDispatch(db, id)
  if (!current) return c.json({ error: 'Dispatch not found.' }, 404)
  const p = await prepare(c.env, await c.req.json().catch(() => null), current)
  if (typeof p === 'string') return c.json({ error: p }, 422)
  const { input } = p

  // Frozen CAD amount: convert again only when the total, the currency or the pickup date changed.
  const sameMoney = current.rate.amountOriginalMinor === p.totalMinor && current.rate.currencyOriginal === input.currency && current.pickupOn === input.pickupOn
  const money = sameMoney ? current.rate : await moneyFor(db, p.totalMinor, input.currency, 'explicit', input.pickupOn)

  // A new trip number: free, and not on an approved trip sheet (approved envelopes don't change).
  const seq = p.seq ?? Number(current.number)
  const renumbered = String(seq) !== current.number
  if (renumbered) {
    if (await numberTaken(db, seq, id)) return c.json({ error: takenMessage(seq) }, 422)
    const approved = await db
      .prepare(`SELECT 1 AS hit FROM trip_dispatches td JOIN trips t ON t.id = td.trip_id WHERE td.dispatch_id = ? AND t.review_status = 'approved'`)
      .bind(id)
      .first()
    if (approved) return c.json({ error: `Trip ${current.number} is on an approved trip sheet, so its number can't change. Send the trip sheet back to review first.` }, 422)
  }

  const before = trackedSnapshot({
    number: current.number,
    pricing: current.pricing,
    currency: current.rate.currencyOriginal ?? 'CAD',
    origin: current.origin,
    destination: current.destination,
    port: current.port,
    driver: current.driver,
    driverPay: current.driverPay,
    unit: current.unit,
  })
  const changes = diffTracked(before, snapshotOf(p, dispatchNumber(seq)))
  const user = c.get('user').email
  const hadStops = !!(await db.prepare(`SELECT 1 AS hit FROM dispatch_stops WHERE dispatch_id = ? LIMIT 1`).bind(id).first())
  await db.batch([
    db
      .prepare(
        `UPDATE dispatches SET customer_id = ?, origin_id = ?, destination_id = ?, port_id = ?, planned_km = ?, rate_type = ?, unit_price_minor = ?,
           quantity = ?, amount_original_minor = ?, currency_original = ?, amount_cad_minor = ?, fx_rate_micro = ?, fx_rate_date = ?,
           fx_provisional = ?, driver_id = ?, unit_id = ?, pickup_on = ?, delivery_on = ?, updated_by = ?,
           driver_pay_type = ?, driver_pay_unit_minor = ?, driver_pay_quantity = ?, driver_pay_minor = ?, seq = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      )
      .bind(
        input.customerId,
        input.originId,
        input.destinationId,
        input.portId,
        p.plannedKm,
        input.rateType,
        input.unitPriceMinor,
        p.quantity,
        p.totalMinor,
        input.currency,
        money.amountCadMinor,
        money.fxRateMicro,
        money.fxRateDate,
        money.fxProvisional ? 1 : 0,
        input.driverId,
        input.unitId,
        input.pickupOn,
        input.deliveryOn,
        user,
        p.driverPay?.type ?? null,
        p.driverPay?.unitPriceMinor ?? null,
        p.driverPay?.quantity ?? null,
        p.driverPay?.totalMinor ?? null,
        seq,
        id,
      ),
    // The envelope it was linked to by the old number no longer carries this number; the new number links below.
    ...(renumbered ? [db.prepare(`DELETE FROM trip_dispatches WHERE dispatch_id = ? AND linked_by = 'trip_number'`).bind(id), changeStmt(db, 'trips')] : []),
    ...changes.map((ch) =>
      db.prepare(`INSERT INTO dispatch_edits (id, dispatch_id, field, old_value, new_value, edited_by) VALUES (?, ?, ?, ?, ?, ?)`).bind(uuidv7(), id, ch.field, ch.oldValue, ch.newValue, user),
    ),
    changeStmt(db, 'dispatch', id),
    ...saveDriverRateStmts(db, p, user),
    // A trip with stops: worked out again below from its orders, through its (maybe new) ends.
    ...(hadStops ? [db.prepare(`DELETE FROM dispatch_stops WHERE dispatch_id = ?`).bind(id)] : []),
  ])
  if (hadStops) await syncTripStops(c.env, id, user)
  await syncOrderFromDispatch(db, id, user)
  await linkDispatchToEnvelope(db, id) // the envelope with its (new) number; also links dispatches typed up before auto-linking existed
  await syncDeadMiles(c.env, [spotOf(current), input], user)
  return c.json(await loadDetail(db, id))
})

// ------------------------------------------------------------------ ⌘K inside Dispatch

/** Customers, drivers, trucks, places, crossings and past dispatches only (strict scope). */
dispatchRoutes.get('/dispatch/search', async (c) => {
  const terms = searchTerms(c.req.query('q'))
  if (!terms.length) return c.json([])
  const db = c.env.DB
  const like = (col: string) => terms.map(() => `instr(lower(${col}), ?) > 0`).join(' AND ')
  const [customers, drivers, units, places, ports, dispatches, orders] = await Promise.all([
    db.prepare(`${CUSTOMER_SQL} WHERE ${like('c.name')} ORDER BY lastRunOn IS NULL, lastRunOn DESC LIMIT 5`).bind(...terms).all<Customer>(),
    db.prepare(`SELECT id, name FROM drivers WHERE status = 'active' AND ${like('name')} ORDER BY lower(name) LIMIT 4`).bind(...terms).all<{ id: string; name: string }>(),
    db.prepare(`SELECT id, unit_number AS unitNumber FROM units WHERE status = 'active' AND kind = 'truck' AND ${like('unit_number')} ORDER BY unit_number LIMIT 4`).bind(...terms).all<{ id: string; unitNumber: string }>(),
    db
      .prepare(`SELECT * FROM locations WHERE ${like(`city || ' ' || coalesce(label, '') || ' ' || address`)} ORDER BY lower(city) LIMIT 4`)
      .bind(...terms)
      .all<LocationRow>(),
    db.prepare(`SELECT id, name FROM ports_of_entry WHERE active = 1 AND ${like('name')} LIMIT 3`).bind(...terms).all<{ id: string; name: string }>(),
    db
      .prepare(`${DISPATCH_SELECT} WHERE ${terms.map(() => `instr(${HAYSTACK}, ?) > 0`).join(' AND ')} ORDER BY d.pickup_on DESC, d.seq DESC LIMIT 6`)
      .bind(...terms)
      .all<DispatchRow>(),
    db
      .prepare(
        `SELECT o.id, o.order_number AS number, o.pickup_on AS pickupOn, ol.city AS fromCity, dl.city AS toCity,
                (SELECT group_concat(c.name, ', ') FROM order_customers oc JOIN customers c ON c.id = oc.customer_id WHERE oc.order_id = o.id) AS customers
           FROM orders o JOIN locations ol ON ol.id = o.origin_id JOIN locations dl ON dl.id = o.destination_id
          WHERE o.order_number IS NOT NULL AND ${like('o.order_number')} ORDER BY o.pickup_on DESC LIMIT 4`,
      )
      .bind(...terms)
      .all<{ id: string; number: string; pickupOn: string; fromCity: string; toCity: string; customers: string | null }>(),
  ])
  const hits: DispatchSearchHit[] = [
    ...orders.results.map((o) => ({ type: 'order' as const, id: o.id, label: `Order ${o.number}${o.customers ? ` · ${o.customers}` : ''}`, sub: `${o.pickupOn} · ${o.fromCity} → ${o.toCity}`, to: '/orders/$orderId', params: { orderId: o.id } })),
    ...customers.results.map((x) => ({ type: 'customer' as const, id: x.id, label: x.name, sub: `${x.tripCount} dispatches${x.lastRunOn ? ` · last ${x.lastRunOn}` : ''}`, to: '/dispatch', search: { customer: x.id } })),
    ...drivers.results.map((x) => ({ type: 'driver' as const, id: x.id, label: x.name, sub: 'Driver · show their dispatches', to: '/dispatch', search: { q: x.name } })),
    ...units.results.map((x) => ({ type: 'unit' as const, id: x.id, label: `Unit ${x.unitNumber}`, sub: 'Truck · show its dispatches', to: '/dispatch', search: { q: x.unitNumber } })),
    ...places.results.map((l) => ({ type: 'location' as const, id: l.id, label: placeName(toLocation(l)), sub: l.address, to: '/dispatch', search: { q: l.city } })),
    ...ports.results.map((x) => ({ type: 'port' as const, id: x.id, label: x.name, sub: 'Port of entry', to: '/dispatch', search: { q: x.name.split(' ')[0]! } })),
    ...dispatches.results.map(toDispatch).map((d) => ({
      type: 'dispatch' as const,
      id: d.id,
      label: `Trip ${d.number} · ${d.customer.name}`,
      sub: `${d.pickupOn} · ${d.origin.city} → ${d.destination.city}${d.unit ? ` · ${d.unit.unitNumber}` : ''}`,
      to: '/dispatch/$dispatchId',
      params: { dispatchId: d.id },
    })),
  ]
  return c.json(hits)
})
