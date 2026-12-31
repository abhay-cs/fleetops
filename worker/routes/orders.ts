// Orders: dispatch works by the TMS order number. An order holds the customer(s) and the price; its trips are
// dispatch rows (truck, driver, from → to, driver pay, trip number), and one trip can belong to several orders. After every
// change recomputeShares writes each touched trip's money, so trip sheets and the monthly report read it as before.
import { Hono } from 'hono'
import { z } from 'zod'
import { diffTracked, dispatchNumber, dispatchProblem, driverPayFor, driverPayProblem, parseTripNumber, priceTotal, pricingProblem, trackedSnapshot, tripNumberProblem } from '../../shared/dispatch'
import { formatMinor } from '../../shared/format'
import { orderNumberProblem, percentToBp, sharesProblem } from '../../shared/orders'
import { MAX_ORDER_STOPS, orderPlaces, planTripStops, stopsText, tripFit } from '../../shared/stops'
import { RATE_TYPES, type Currency, type DispatchInput, type DriverPay, type Location, type OrderCustomerInput, type OrderInput, type OrderStop, type OrderTripInput, type PortOfEntry, type TripCandidate, type RateType, type UnitRef } from '../../shared/types'
import type { AppEnv } from '../auth/access'
import { isOrsProvider } from '../geo/ors'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { moneyFor } from '../lib/money'
import { deadMilesDeleteStmts, spotOf, syncDeadMiles } from '../dispatch/deadMiles'
import { loadDispatch, loadDispatchesByIds } from '../dispatch/rows'
import { driverRateStmts, isUniqueClash, loadLocation, loadPort, NEXT_SEQ_SQL, numberTaken, onApprovedSheet, routeFor, takenMessage } from '../dispatch/save'
import { listOrders, loadOrder, orderEditStmt, recomputeShares } from '../orders/repo'
import { loadTripStops, orderPlacesOf, routeThrough, syncTripStops, tripOrderIds, tripStopStmts } from '../orders/stops'
import { linkDispatchToEnvelope } from '../trips/autoLink'

export const orderRoutes = new Hono<AppEnv>()

const rateType = z.enum(RATE_TYPES as [RateType, ...RateType[]])
const cad = (m: number | null) => (m == null ? null : formatMinor(m))
const fail = (msg: string) => ({ error: msg })
const shareText = (bp: number | null) => (bp == null ? 'by miles' : `${(bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`)

const searchTerms = (q: string | undefined) =>
  (q ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)

// ------------------------------------------------------------------ read

orderRoutes.get('/orders', async (c) => {
  let orders = await listOrders(c.env.DB, searchTerms(c.req.query('q')))
  if (c.req.query('missing') === 'number') orders = orders.filter((o) => o.number == null)
  const status = c.req.query('status')
  return c.json(status === 'open' ? orders.filter((o) => o.status !== 'final') : status === 'final' ? orders.filter((o) => o.status === 'final') : orders)
})

orderRoutes.get('/orders/:id', async (c) => {
  const o = await loadOrder(c.env.DB, c.req.param('id'))
  return o ? c.json(o) : c.json(fail('Order not found.'), 404)
})

// ------------------------------------------------------------------ the order (number, places, dates, customers)

const OrderBody = z.object({
  number: z.string().max(40),
  originId: z.string().min(1).max(64),
  destinationId: z.string().min(1).max(64),
  portId: z.string().max(64).nullable(),
  pickupOn: z.string().max(10),
  deliveryOn: z.string().max(10).nullable(),
  customers: z
    .array(z.object({ id: z.string().max(64).nullable().optional(), customerId: z.string().min(1).max(64), rateType, unitPriceMinor: z.number().int(), currency: z.enum(['CAD', 'USD']) }))
    .min(1)
    .max(12),
  stops: z
    .array(z.object({ id: z.string().max(64).nullable().optional(), kind: z.enum(['pick', 'drop']), locationId: z.string().min(1).max(64), stopOn: z.string().max(10).nullable() }))
    .max(MAX_ORDER_STOPS - 2)
    .optional(),
})

interface PreparedOrder {
  input: OrderInput
  origin: Location
  destination: Location
  port: PortOfEntry | null
  plannedKm: number
  lines: { input: OrderCustomerInput; name: string; quantity: number; totalMinor: number }[]
  /** Stops between pickup and delivery, in order. */
  stops: Omit<OrderStop, 'id'>[]
}

/** Check an order and price its customers (per mile = price × the order's planned whole miles). A string is the reason to refuse. */
async function prepareOrder(env: Env, raw: unknown, exceptId: string | null): Promise<PreparedOrder | string> {
  const db = env.DB
  const body = OrderBody.safeParse(raw)
  if (!body.success) return 'Some fields are missing or not valid. Check the form and try again.'
  const input: OrderInput = { ...body.data, number: body.data.number.trim() }
  const numberIssue = orderNumberProblem(input.number)
  if (numberIssue) return numberIssue
  const clash = await db.prepare(`SELECT 1 AS hit FROM orders WHERE order_number = ? AND (? IS NULL OR id <> ?)`).bind(input.number, exceptId, exceptId).first()
  if (clash) return `Order ${input.number} already exists. Open it from the order list instead.`
  // The same checks as a dispatch for places, crossing and dates (price checked per customer below).
  const [origin, destination, port] = await Promise.all([loadLocation(db, input.originId), loadLocation(db, input.destinationId), loadPort(db, input.portId)])
  const probe: DispatchInput = { customerId: 'order', originId: input.originId, destinationId: input.destinationId, portId: input.portId, rateType: 'flat', unitPriceMinor: 1, currency: 'CAD', driverId: null, unitId: null, pickupOn: input.pickupOn, deliveryOn: input.deliveryOn }
  const problem = dispatchProblem(probe, { customer: true, origin, destination, port, driver: false, unit: false })
  if (problem) return problem
  input.portId = probe.portId
  // Stops in between: real places, never the same place twice in a row; dates (optional) inside pickup → delivery.
  const stops: Omit<OrderStop, 'id'>[] = []
  for (const s of input.stops ?? []) {
    const location = await loadLocation(db, s.locationId)
    if (!location) return 'Pick a place for every stop.'
    if (s.stopOn && !/^\d{4}-\d{2}-\d{2}$/.test(s.stopOn)) return 'A stop date is not valid.'
    if (s.stopOn && (s.stopOn < input.pickupOn || (input.deliveryOn && s.stopOn > input.deliveryOn))) return `The stop at ${location.city} is dated outside pickup → delivery.`
    stops.push({ kind: s.kind, location, stopOn: s.stopOn })
  }
  const route = [origin!, ...stops.map((s) => s.location), destination!]
  for (let i = 1; i < route.length; i++) if (route[i]!.id === route[i - 1]!.id) return `${route[i]!.city} is listed twice in a row. Remove one of the stops.`
  const plan = await routeThrough(env, route, probe.portId ? port : null)
  const ids = input.customers.map((x) => x.customerId)
  if (new Set(ids).size !== ids.length) return 'A customer is on the order twice. Put their price on one line.'
  const lines: PreparedOrder['lines'] = []
  for (const line of input.customers) {
    const cust = await db.prepare(`SELECT id, name FROM customers WHERE id = ?`).bind(line.customerId).first<{ id: string; name: string }>()
    if (!cust) return 'Pick the customer on every line.'
    const issue = pricingProblem(line.rateType, line.unitPriceMinor, plan.km)
    if (issue) return `${cust.name}: ${issue}`
    const priced = priceTotal(line.rateType, line.unitPriceMinor, plan.km)!
    lines.push({ input: line, name: cust.name, quantity: priced.quantity, totalMinor: priced.totalMinor })
  }
  return { input, origin: origin!, destination: destination!, port: probe.portId ? port : null, plannedKm: plan.km, lines, stops }
}

function stopInserts(db: D1Database, orderId: string, stops: PreparedOrder['stops']): D1PreparedStatement[] {
  return stops.map((s, i) => db.prepare(`INSERT INTO order_stops (id, order_id, position, kind, location_id, stop_on) VALUES (?, ?, ?, ?, ?, ?)`).bind(uuidv7(), orderId, i, s.kind, s.location.id, s.stopOn))
}

/** "Saint-Hubert → pick up Laval → Winnipeg", for the edit history. */
const orderRouteText = (origin: Location, stops: readonly Pick<OrderStop, 'kind' | 'location' | 'stopOn'>[], destination: Location) =>
  [origin.city, ...stops.map((s) => `${s.kind === 'pick' ? 'pick up' : 'drop'} ${s.location.city}${s.stopOn ? ` (${s.stopOn})` : ''}`), destination.city].join(' → ')

/** The first trip, among these orders' trips, that is on an approved trip sheet and takes its share of the price by miles. */
async function approvedMilesShared(db: D1Database, orderIds: readonly string[], exceptDispatchId: string | null): Promise<string | null> {
  if (!orderIds.length) return null
  const r = await db
    .prepare(
      `SELECT d.seq FROM order_trips ot JOIN dispatches d ON d.id = ot.dispatch_id JOIN trip_dispatches td ON td.dispatch_id = d.id JOIN trips t ON t.id = td.trip_id
        WHERE t.review_status = 'approved' AND ot.share_bp IS NULL AND ot.order_id IN (${orderIds.map(() => '?').join(',')}) AND (? IS NULL OR d.id <> ?) LIMIT 1`,
    )
    .bind(...orderIds, exceptDispatchId, exceptDispatchId)
    .first<{ seq: number }>()
  return r ? dispatchNumber(r.seq) : null
}

const customersText = (lines: { name: string; totalMinor: number; currency: Currency }[]) => lines.map((l) => `${l.name} ${l.currency === 'USD' ? 'US' : ''}${cad(l.totalMinor)}`).join(', ')

orderRoutes.post('/orders', async (c) => {
  const db = c.env.DB
  const p = await prepareOrder(c.env, await c.req.json().catch(() => null), null)
  if (typeof p === 'string') return c.json(fail(p), 422)
  const user = c.get('user').email
  const id = uuidv7()
  const { input } = p
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(`INSERT INTO orders (id, order_number, origin_id, destination_id, port_id, pickup_on, delivery_on, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, input.number, input.originId, input.destinationId, input.portId, input.pickupOn, input.deliveryOn, user, user),
  ]
  for (const [i, l] of p.lines.entries()) {
    const m = await moneyFor(db, l.totalMinor, l.input.currency, 'explicit', input.pickupOn)
    stmts.push(customerInsert(db, uuidv7(), id, i, l, m))
  }
  stmts.push(...stopInserts(db, id, p.stops))
  stmts.push(orderEditStmt(db, id, 'created', null, `Order ${input.number}: ${customersText(p.lines.map((l) => ({ name: l.name, totalMinor: l.totalMinor, currency: l.input.currency })))}`, user), changeStmt(db, 'dispatch', id))
  try {
    await db.batch(stmts)
  } catch (err) {
    if (err instanceof Error && /UNIQUE/i.test(err.message)) return c.json(fail(`Order ${input.number} already exists.`), 422)
    throw err
  }
  return c.json(await loadOrder(db, id), 201)
})

function customerInsert(db: D1Database, lineId: string, orderId: string, position: number, l: PreparedOrder['lines'][number], m: Awaited<ReturnType<typeof moneyFor>>) {
  return db
    .prepare(
      `INSERT INTO order_customers (id, order_id, customer_id, position, rate_type, unit_price_minor, quantity, amount_original_minor, currency_original,
         currency_source, amount_cad_minor, fx_rate_micro, fx_rate_date, fx_provisional) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'explicit', ?, ?, ?, ?)`,
    )
    .bind(lineId, orderId, l.input.customerId, position, l.input.rateType, l.input.unitPriceMinor, l.quantity, l.totalMinor, l.input.currency, m.amountCadMinor, m.fxRateMicro, m.fxRateDate, m.fxProvisional ? 1 : 0)
}

orderRoutes.patch('/orders/:id', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const current = await loadOrder(db, id)
  if (!current) return c.json(fail('Order not found.'), 404)
  const p = await prepareOrder(c.env, await c.req.json().catch(() => null), id)
  if (typeof p === 'string') return c.json(fail(p), 422)
  const user = c.get('user').email
  const { input } = p
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(`UPDATE orders SET order_number = ?, origin_id = ?, destination_id = ?, port_id = ?, pickup_on = ?, delivery_on = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`)
      .bind(input.number, input.originId, input.destinationId, input.portId, input.pickupOn, input.deliveryOn, user, id),
  ]
  // Customer lines: kept by id; the frozen CAD changes only when the amount, currency or pickup date changed.
  const kept = new Set<string>()
  const sameLane =
    current.origin.id === input.originId &&
    current.destination.id === input.destinationId &&
    (current.port?.id ?? null) === (input.portId ?? null) &&
    current.stops.map((x) => x.location.id).join('>') === p.stops.map((x) => x.location.id).join('>')
  for (const [i, l] of p.lines.entries()) {
    const old = l.input.id ? current.customers.find((x) => x.id === l.input.id) : undefined
    // An unchanged per-mile price on the same lane keeps its saved miles: a new route lookup must not move a price.
    if (old && sameLane && old.pricing.type === l.input.rateType && old.pricing.unitPriceMinor === l.input.unitPriceMinor && old.rate.currencyOriginal === l.input.currency) {
      l.quantity = old.pricing.quantity
      l.totalMinor = old.rate.amountOriginalMinor ?? l.totalMinor
    }
    const same = old && old.rate.amountOriginalMinor === l.totalMinor && old.rate.currencyOriginal === l.input.currency && current.pickupOn === input.pickupOn
    const m = same ? old.rate : await moneyFor(db, l.totalMinor, l.input.currency, 'explicit', input.pickupOn)
    if (old) {
      kept.add(old.id)
      stmts.push(
        db
          .prepare(
            `UPDATE order_customers SET customer_id = ?, position = ?, rate_type = ?, unit_price_minor = ?, quantity = ?, amount_original_minor = ?, currency_original = ?,
               amount_cad_minor = ?, fx_rate_micro = ?, fx_rate_date = ?, fx_provisional = ? WHERE id = ? AND order_id = ?`,
          )
          .bind(l.input.customerId, i, l.input.rateType, l.input.unitPriceMinor, l.quantity, l.totalMinor, l.input.currency, m.amountCadMinor, m.fxRateMicro, m.fxRateDate, m.fxProvisional ? 1 : 0, old.id, id),
      )
    } else stmts.push(customerInsert(db, uuidv7(), id, i, l, m))
  }
  for (const old of current.customers) if (!kept.has(old.id)) stmts.push(db.prepare(`DELETE FROM order_customers WHERE id = ?`).bind(old.id))

  // Edit history, in the words people read.
  const was = (current.number ?? null) as string | null
  if (was !== input.number) stmts.push(orderEditStmt(db, id, 'number', was, input.number, user))
  const before = customersText(current.customers.map((x) => ({ name: x.customer.name, totalMinor: x.rate.amountOriginalMinor ?? 0, currency: x.rate.currencyOriginal ?? 'CAD' })))
  const after = customersText(p.lines.map((l) => ({ name: l.name, totalMinor: l.totalMinor, currency: l.input.currency })))
  if (before !== after) stmts.push(orderEditStmt(db, id, 'customers', before, after, user))
  if (current.origin.id !== input.originId) stmts.push(orderEditStmt(db, id, 'origin', current.origin.city, p.origin.city, user))
  if (current.destination.id !== input.destinationId) stmts.push(orderEditStmt(db, id, 'destination', current.destination.city, p.destination.city, user))
  if (current.pickupOn !== input.pickupOn) stmts.push(orderEditStmt(db, id, 'pickup', current.pickupOn, input.pickupOn, user))
  // Stops: replaced as a whole; logged as the route before → after.
  const stopsBefore = orderRouteText(current.origin, current.stops, current.destination)
  const stopsAfter = orderRouteText(p.origin, p.stops, p.destination)
  const stopsChanged = current.stops.map((s) => `${s.kind}:${s.location.id}:${s.stopOn ?? ''}`).join('|') !== p.stops.map((s) => `${s.kind}:${s.location.id}:${s.stopOn ?? ''}`).join('|')
  if (stopsChanged) {
    const placesChanged = current.stops.map((s) => s.location.id).join('|') !== p.stops.map((s) => s.location.id).join('|')
    const locked = placesChanged ? current.trips.find((t) => t.dispatch.actual?.reviewStatus === 'approved') : undefined
    if (locked) return c.json(fail(`Trip ${locked.dispatch.number} is on an approved trip sheet, so this order’s stops can’t change. Send the trip sheet back to review first.`), 422)
    stmts.push(db.prepare(`DELETE FROM order_stops WHERE order_id = ?`).bind(id), ...stopInserts(db, id, p.stops), orderEditStmt(db, id, 'stops', stopsBefore, stopsAfter, user))
  }
  stmts.push(changeStmt(db, 'dispatch', id))
  try {
    await db.batch(stmts)
  } catch (err) {
    if (err instanceof Error && /UNIQUE/i.test(err.message)) return c.json(fail(`Order ${input.number} already exists.`), 422)
    throw err
  }
  // The order's trips go through its places: work their stops (and miles) out again, then re-share every order they carry.
  const touched = new Set([id])
  if (stopsChanged || current.origin.id !== input.originId || current.destination.id !== input.destinationId) {
    for (const t of current.trips) if (await syncTripStops(c.env, t.dispatch.id, user)) for (const o of await tripOrderIds(db, t.dispatch.id)) touched.add(o)
  }
  await recomputeShares(db, [...touched], user)
  return c.json(await loadOrder(db, id))
})

// ------------------------------------------------------------------ trips on an order

const TripBody = z.object({
  originId: z.string().min(1).max(64),
  destinationId: z.string().min(1).max(64),
  portId: z.string().max(64).nullable().optional(),
  tripNumber: z.string().max(20).nullable().optional(),
  driverId: z.string().max(64).nullable(),
  unitId: z.string().max(64).nullable(),
  pickupOn: z.string().max(10),
  deliveryOn: z.string().max(10).nullable(),
  driverPayType: rateType.nullable().optional(),
  driverPayMinor: z.number().int().nullable().optional(),
  saveDriverRate: z.boolean().optional(),
  sharePercent: z.number().min(0).max(100).nullable().optional(),
  afterDispatchId: z.string().max(64).nullable().optional(),
})

interface PreparedTrip {
  input: OrderTripInput & { afterDispatchId?: string | null }
  origin: Location
  destination: Location
  port: PortOfEntry | null
  driver: { id: string; name: string; rate: number | null } | null
  unit: UnitRef | null
  plannedKm: number
  driverPay: DriverPay | null
  seq: number | null
  shareBp: number | null
  /** The trip's stops (from first, to last), worked out from the orders it carries. */
  stops: ReturnType<typeof planTripStops>['stops']
  orderCount: number
}

async function prepareTrip(env: Env, raw: unknown, current: Awaited<ReturnType<typeof loadDispatch>> | null, orderIds: readonly string[]): Promise<PreparedTrip | string> {
  const db = env.DB
  const body = TripBody.safeParse(raw)
  if (!body.success) return 'Some fields are missing or not valid. Check the form and try again.'
  const input = { ...body.data, portId: body.data.portId ?? null }
  const numberIssue = tripNumberProblem(input.tripNumber)
  if (numberIssue) return numberIssue
  const seq = input.tripNumber?.trim() ? parseTripNumber(input.tripNumber) : null
  const [origin, destination, port, driver, unit] = await Promise.all([
    loadLocation(db, input.originId),
    loadLocation(db, input.destinationId),
    loadPort(db, input.portId),
    input.driverId ? db.prepare(`SELECT id, name, pay_per_mile_minor AS rate FROM drivers WHERE id = ?`).bind(input.driverId).first<{ id: string; name: string; rate: number | null }>() : null,
    input.unitId ? db.prepare(`SELECT id, unit_number AS unitNumber, kind FROM units WHERE id = ?`).bind(input.unitId).first<UnitRef>() : null,
  ])
  const probe: DispatchInput = { customerId: 'order', originId: input.originId, destinationId: input.destinationId, portId: input.portId, rateType: 'flat', unitPriceMinor: 1, currency: 'CAD', driverId: input.driverId, unitId: input.unitId, pickupOn: input.pickupOn, deliveryOn: input.deliveryOn, driverPayType: input.driverPayType, driverPayMinor: input.driverPayMinor, saveDriverRate: input.saveDriverRate }
  const problem = dispatchProblem(probe, { customer: true, origin, destination, port, driver: !!driver, unit: !!unit })
  if (problem) return problem
  const p2 = probe.portId ? port : null
  const sameLane = current && current.plannedKm != null && current.origin.id === input.originId && current.destination.id === input.destinationId && (current.port?.id ?? null) === (p2?.id ?? null)
  const orders = await orderPlacesOf(db, orderIds)
  const { stops } = planTripStops({ from: origin!, to: destination! }, orders)
  const through = stops.length > 2
  const plan = through ? await routeThrough(env, stops.map((s) => s.location), p2) : await routeFor(env, origin!, destination!, p2)
  const before = current ? (await loadTripStops(db, [current.id])).get(current.id) ?? [] : []
  const sameStops = before.length <= 2 && !through
  const plannedKm = sameLane && sameStops && !isOrsProvider(plan.provider) ? current.plannedKm! : plan.km
  const payIssue = driverPayProblem(probe.driverPayType, probe.driverPayMinor, !!driver, plannedKm)
  if (payIssue) return payIssue
  const driverPay = probe.driverPayMinor != null && probe.driverPayType ? driverPayFor(probe.driverPayType, probe.driverPayMinor, plannedKm) : null
  return { input: { ...input, portId: probe.portId }, origin: origin!, destination: destination!, port: p2, driver, unit, plannedKm, driverPay, seq, shareBp: percentToBp(input.sharePercent ?? null), stops, orderCount: orders.length }
}

/** The typed shares on this order (with one link changed or added) must not add up to more than the whole price. */
async function sharesIssue(db: D1Database, orderId: string, dispatchId: string | null, shareBp: number | null): Promise<string | null> {
  const { results } = await db.prepare(`SELECT dispatch_id, share_bp FROM order_trips WHERE order_id = ?`).bind(orderId).all<{ dispatch_id: string; share_bp: number | null }>()
  const links = results.filter((r) => r.dispatch_id !== dispatchId).map((r) => ({ shareBp: r.share_bp }))
  links.push({ shareBp })
  return sharesProblem(links)
}

orderRoutes.post('/orders/:id/trips', async (c) => {
  const db = c.env.DB
  const orderId = c.req.param('id')
  const order = await loadOrder(db, orderId)
  if (!order) return c.json(fail('Order not found.'), 404)
  const p = await prepareTrip(c.env, await c.req.json().catch(() => null), null, [orderId])
  if (typeof p === 'string') return c.json(fail(p), 422)
  const share = await sharesIssue(db, orderId, null, p.shareBp)
  if (share) return c.json(fail(share), 422)
  // Another trip re-shares the order's price by miles, which would change an approved trip sheet's numbers.
  // (Even a typed share takes from what the by-miles trips share.)
  const lockedTrip = p.shareBp === 0 ? null : await approvedMilesShared(db, [orderId], null)
  if (lockedTrip) return c.json(fail(`Trip ${lockedTrip} of this order is on an approved trip sheet, and another trip would change its share of the price. Send that trip sheet back to review first.`), 422)
  if (p.seq != null && (await numberTaken(db, p.seq, null))) return c.json(fail(takenMessage(p.seq)), 422)
  const user = c.get('user').email
  const id = uuidv7()
  const { input } = p
  // Position: right after the trip it was added next to, else at the end.
  const after = input.afterDispatchId ? order.trips.find((t) => t.dispatch.id === input.afterDispatchId) : undefined
  const position = after ? after.position + 1 : order.trips.reduce((m, t) => Math.max(m, t.position + 1), 0)
  const seqSql = p.seq != null ? String(p.seq) : NEXT_SEQ_SQL
  const insert = () =>
    db.batch([
      ...(after ? [db.prepare(`UPDATE order_trips SET position = position + 1 WHERE order_id = ? AND position >= ?`).bind(orderId, position)] : []),
      db
        .prepare(
          `INSERT INTO dispatches (id, seq, customer_id, origin_id, destination_id, port_id, planned_km, rate_type, unit_price_minor, quantity,
             amount_original_minor, currency_original, currency_source, amount_cad_minor, fx_rate_micro, fx_rate_date, fx_provisional,
             driver_id, unit_id, pickup_on, delivery_on, created_by, updated_by, driver_pay_type, driver_pay_unit_minor, driver_pay_quantity, driver_pay_minor)
           VALUES (?1, ${seqSql}, ?2, ?3, ?4, ?5, ?6, 'flat', 0, 1, 0, 'CAD', 'explicit', 0, 1000000, NULL, 0, ?7, ?8, ?9, ?10, ?11, ?11, ?12, ?13, ?14, ?15)`,
        )
        .bind(id, order.customers[0]!.customer.id, input.originId, input.destinationId, input.portId, p.plannedKm, input.driverId, input.unitId, input.pickupOn, input.deliveryOn, user, p.driverPay?.type ?? null, p.driverPay?.unitPriceMinor ?? null, p.driverPay?.quantity ?? null, p.driverPay?.totalMinor ?? null),
      db.prepare(`INSERT INTO order_trips (order_id, dispatch_id, position, share_bp) VALUES (?, ?, ?, ?)`).bind(orderId, id, position, p.shareBp),
      ...tripStopStmts(db, id, p.stops, p.orderCount),
      orderEditStmt(db, orderId, 'trip added', null, stopsText(p.stops.map((s) => s.location)), user),
      changeStmt(db, 'dispatch', id),
      ...driverRateStmts(db, { save: !!input.saveDriverRate, driver: p.driver, driverPay: p.driverPay }, user),
    ])
  try {
    await insert()
  } catch (err) {
    if (!isUniqueClash(err)) throw err
    if (p.seq != null) return c.json(fail(takenMessage(p.seq)), 422)
    await insert()
  }
  await recomputeShares(db, [orderId], user)
  await linkDispatchToEnvelope(db, id)
  await syncDeadMiles(c.env, [input], user)
  return c.json(await loadOrder(db, orderId), 201)
})

orderRoutes.patch('/orders/:id/trips/:dispatchId', async (c) => {
  const db = c.env.DB
  const orderId = c.req.param('id')
  const dispatchId = c.req.param('dispatchId')
  const link = await db.prepare(`SELECT share_bp FROM order_trips WHERE order_id = ? AND dispatch_id = ?`).bind(orderId, dispatchId).first<{ share_bp: number | null }>()
  const current = link ? await loadDispatch(db, dispatchId) : null
  if (!current) return c.json(fail('That trip isn’t on this order.'), 404)
  const p = await prepareTrip(c.env, await c.req.json().catch(() => null), current, await tripOrderIds(db, dispatchId))
  if (typeof p === 'string') return c.json(fail(p), 422)
  const share = await sharesIssue(db, orderId, dispatchId, p.shareBp)
  if (share) return c.json(fail(share), 422)
  const seq = p.seq ?? Number(current.number)
  const renumbered = String(seq) !== current.number
  if (renumbered) {
    if (await numberTaken(db, seq, dispatchId)) return c.json(fail(takenMessage(seq)), 422)
    if (await onApprovedSheet(db, dispatchId)) return c.json(fail(`Trip ${current.number} is on an approved trip sheet, so its number can't change. Send the trip sheet back to review first.`), 422)
  }
  const user = c.get('user').email
  const { input } = p
  const before = trackedSnapshot({ number: current.number, pricing: current.pricing, currency: current.rate.currencyOriginal ?? 'CAD', origin: current.origin, destination: current.destination, port: current.port, driver: current.driver, driverPay: current.driverPay, unit: current.unit })
  const afterSnap = trackedSnapshot({ number: dispatchNumber(seq), pricing: current.pricing, currency: current.rate.currencyOriginal ?? 'CAD', origin: p.origin, destination: p.destination, port: p.port, driver: p.driver, driverPay: p.driverPay, unit: p.unit })
  await db.batch([
    db
      .prepare(
        `UPDATE dispatches SET origin_id = ?, destination_id = ?, port_id = ?, planned_km = ?, driver_id = ?, unit_id = ?, pickup_on = ?, delivery_on = ?, updated_by = ?,
           driver_pay_type = ?, driver_pay_unit_minor = ?, driver_pay_quantity = ?, driver_pay_minor = ?, seq = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
      )
      .bind(input.originId, input.destinationId, input.portId, p.plannedKm, input.driverId, input.unitId, input.pickupOn, input.deliveryOn, user, p.driverPay?.type ?? null, p.driverPay?.unitPriceMinor ?? null, p.driverPay?.quantity ?? null, p.driverPay?.totalMinor ?? null, seq, dispatchId),
    db.prepare(`UPDATE order_trips SET share_bp = ? WHERE order_id = ? AND dispatch_id = ?`).bind(p.shareBp, orderId, dispatchId),
    ...tripStopStmts(db, dispatchId, p.stops, p.orderCount),
    ...((link!.share_bp ?? null) !== p.shareBp ? [orderEditStmt(db, orderId, 'share', `Trip ${current.number}: ${shareText(link!.share_bp)}`, `Trip ${dispatchNumber(seq)}: ${shareText(p.shareBp)}`, user)] : []),
    ...(renumbered ? [db.prepare(`DELETE FROM trip_dispatches WHERE dispatch_id = ? AND linked_by = 'trip_number'`).bind(dispatchId), changeStmt(db, 'trips')] : []),
    ...diffTracked(before, afterSnap).map((ch) =>
      db.prepare(`INSERT INTO dispatch_edits (id, dispatch_id, field, old_value, new_value, edited_by) VALUES (?, ?, ?, ?, ?, ?)`).bind(uuidv7(), dispatchId, ch.field, ch.oldValue, ch.newValue, user),
    ),
    changeStmt(db, 'dispatch', dispatchId),
    ...driverRateStmts(db, { save: !!input.saveDriverRate, driver: p.driver, driverPay: p.driverPay }, user),
  ])
  // A trip's miles move the shares of every order it carries.
  const { results } = await db.prepare(`SELECT order_id FROM order_trips WHERE dispatch_id = ?`).bind(dispatchId).all<{ order_id: string }>()
  await recomputeShares(db, results.map((r) => r.order_id), user)
  await linkDispatchToEnvelope(db, dispatchId)
  await syncDeadMiles(c.env, [spotOf(current), input], user)
  return c.json(await loadOrder(db, orderId))
})

/** Take a trip off an order. A trip on no other order is deleted; one on an approved trip sheet can't be removed. */
orderRoutes.delete('/orders/:id/trips/:dispatchId', async (c) => {
  const db = c.env.DB
  const orderId = c.req.param('id')
  const dispatchId = c.req.param('dispatchId')
  const d = await loadDispatch(db, dispatchId)
  const link = await db.prepare(`SELECT 1 AS hit FROM order_trips WHERE order_id = ? AND dispatch_id = ?`).bind(orderId, dispatchId).first()
  if (!d || !link) return c.json(fail('That trip isn’t on this order.'), 404)
  if (await onApprovedSheet(db, dispatchId)) return c.json(fail(`Trip ${d.number} is on an approved trip sheet, so it can't be removed. Send the trip sheet back to review first.`), 422)
  const others = await db.prepare(`SELECT COUNT(*) AS n FROM order_trips WHERE dispatch_id = ? AND order_id <> ?`).bind(dispatchId, orderId).first<{ n: number }>()
  const user = c.get('user').email
  const stmts: D1PreparedStatement[] = [db.prepare(`DELETE FROM order_trips WHERE order_id = ? AND dispatch_id = ?`).bind(orderId, dispatchId), orderEditStmt(db, orderId, 'trip removed', `Trip ${d.number}: ${d.origin.city} → ${d.destination.city}`, null, user)]
  if (!others?.n) {
    stmts.push(
      ...deadMilesDeleteStmts(db, dispatchId),
      db.prepare(`DELETE FROM dispatch_stops WHERE dispatch_id = ?`).bind(dispatchId),
      db.prepare(`DELETE FROM trip_dispatches WHERE dispatch_id = ?`).bind(dispatchId),
      db.prepare(`DELETE FROM dispatch_charges WHERE dispatch_id = ?`).bind(dispatchId),
      db.prepare(`DELETE FROM dispatch_edits WHERE dispatch_id = ?`).bind(dispatchId),
      db.prepare(`DELETE FROM dispatches WHERE id = ?`).bind(dispatchId),
      changeStmt(db, 'trips'),
    )
  }
  stmts.push(changeStmt(db, 'dispatch', dispatchId))
  await db.batch(stmts)
  // The trip stays on its other orders: this order's pick-ups and drops come off it.
  if (others?.n) await syncTripStops(c.env, dispatchId, user)
  const { results } = await db.prepare(`SELECT order_id FROM order_trips WHERE dispatch_id = ?`).bind(dispatchId).all<{ order_id: string }>()
  await recomputeShares(db, [orderId, ...results.map((r) => r.order_id)], user)
  if (!others?.n) await syncDeadMiles(c.env, [spotOf(d)], user)
  return c.json(await loadOrder(db, orderId))
})

/** Put an existing trip on this order too (a truck carrying freight for more than one order). */
orderRoutes.post('/orders/:id/trips/link', async (c) => {
  const db = c.env.DB
  const orderId = c.req.param('id')
  const order = await loadOrder(db, orderId)
  if (!order) return c.json(fail('Order not found.'), 404)
  const body = z.object({ tripNumber: z.string().max(20) }).safeParse(await c.req.json().catch(() => null))
  const seq = body.success ? parseTripNumber(body.data.tripNumber) : null
  if (seq == null) return c.json(fail('Type the trip number to add.'), 422)
  const d = await db.prepare(`SELECT id FROM dispatches WHERE seq = ?`).bind(seq).first<{ id: string }>()
  if (!d) return c.json(fail(`No trip ${seq}.`), 422)
  if (order.trips.some((t) => t.dispatch.id === d.id)) return c.json(fail(`Trip ${seq} is already on this order.`), 422)
  // Adding an order re-shares the trip's money, which would change an approved trip sheet's numbers.
  if (await onApprovedSheet(db, d.id)) return c.json(fail(`Trip ${seq} is on an approved trip sheet, so no order can be added to it. Send the trip sheet back to review first.`), 422)
  // The trip's miles (and so the shares of every order on it) change: none of those orders' other trips may be approved.
  const carried = await tripOrderIds(db, d.id)
  const lockedTrip = await approvedMilesShared(db, [orderId, ...carried], d.id)
  if (lockedTrip) return c.json(fail(`Trip ${lockedTrip} is on an approved trip sheet, and adding this order would change its share of the price. Send that trip sheet back to review first.`), 422)
  const user = c.get('user').email
  const position = order.trips.reduce((m, t) => Math.max(m, t.position + 1), 0)
  await db.batch([
    db.prepare(`INSERT INTO order_trips (order_id, dispatch_id, position, share_bp) VALUES (?, ?, ?, NULL)`).bind(orderId, d.id, position),
    orderEditStmt(db, orderId, 'trip added', null, `Trip ${seq} (shared with another order)`, user),
    changeStmt(db, 'dispatch', d.id),
  ])
  // This order's pick-ups and drops go on the trip; its miles follow.
  await syncTripStops(c.env, d.id, user)
  const { results } = await db.prepare(`SELECT order_id FROM order_trips WHERE dispatch_id = ?`).bind(d.id).all<{ order_id: string }>()
  await recomputeShares(db, results.map((r) => r.order_id), user)
  return c.json(await loadOrder(db, orderId))
})

/** Trips already going around this order's dates, best fit first (Use a trip from another order). */
orderRoutes.get('/orders/:id/trip-candidates', async (c) => {
  const db = c.env.DB
  const order = await loadOrder(db, c.req.param('id'))
  if (!order) return c.json(fail('Order not found.'), 404)
  const day = (iso: string, add: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + add * 86_400_000).toISOString().slice(0, 10)
  const mine = new Set(order.trips.map((t) => t.dispatch.id))
  const { results: idRows } = await db
    .prepare(`SELECT id FROM dispatches WHERE pickup_on BETWEEN ? AND ? ORDER BY pickup_on LIMIT 80`)
    .bind(day(order.pickupOn, -14), day(order.deliveryOn ?? order.pickupOn, 14))
    .all<{ id: string }>()
  const ids = idRows.map((r) => r.id).filter((id) => !mine.has(id))
  if (!ids.length) return c.json([] satisfies TripCandidate[])
  const marks = ids.map(() => '?').join(',')
  const [dispatches, storedStops, links, approved] = await Promise.all([
    loadDispatchesByIds(db, ids),
    loadTripStops(db, ids),
    db.prepare(`SELECT ot.dispatch_id, ot.order_id, o.order_number FROM order_trips ot JOIN orders o ON o.id = ot.order_id WHERE ot.dispatch_id IN (${marks}) ORDER BY o.created_at`).bind(...ids).all<{ dispatch_id: string; order_id: string; order_number: string | null }>(),
    db.prepare(`SELECT DISTINCT td.dispatch_id FROM trip_dispatches td JOIN trips t ON t.id = td.trip_id WHERE t.review_status = 'approved' AND td.dispatch_id IN (${marks})`).bind(...ids).all<{ dispatch_id: string }>(),
  ])
  const locked = new Set(approved.results.map((r) => r.dispatch_id))
  const places = new Map((await orderPlacesOf(db, [...new Set(links.results.map((l) => l.order_id))])).map((o) => [o.id, o]))
  const self = { id: order.id, number: order.number, places: orderPlaces(order) }
  const out: (TripCandidate & { score: number; extraKm: number })[] = []
  for (const d of dispatches) {
    const carried = links.results.filter((l) => l.dispatch_id === d.id)
    const now = (storedStops.get(d.id) ?? []).map((s) => s.location)
    const stops = now.length ? now : [d.origin, d.destination]
    const plan = planTripStops({ from: d.origin, to: d.destination }, [...carried.map((l) => places.get(l.order_id)).filter((x) => !!x), self])
    const fit = tripFit({ places: self.places, pickupOn: order.pickupOn, deliveryOn: order.deliveryOn }, { stops, pickupOn: d.pickupOn, deliveryOn: d.deliveryOn }, plan.stops.map((s) => s.location))
    out.push({
      dispatch: { id: d.id, number: d.number, origin: d.origin, destination: d.destination, unit: d.unit, driver: d.driver, pickupOn: d.pickupOn, deliveryOn: d.deliveryOn, plannedKm: d.plannedKm },
      orders: carried.map((l) => ({ id: l.order_id, number: l.order_number })),
      stops,
      stopsAfter: plan.stops,
      leftOff: plan.leftOff.filter((x) => x.orderId === order.id).map((x) => ({ kind: x.kind, location: x.location })),
      kmAfter: d.plannedKm == null ? null : Math.round(d.plannedKm + fit.extraKm),
      locked: locked.has(d.id),
      why: fit.why,
      good: fit.good,
      score: fit.score,
      extraKm: fit.extraKm,
    })
  }
  out.sort((a, b) => Number(a.locked) - Number(b.locked) || b.score - a.score || a.extraKm - b.extraKm || a.dispatch.pickupOn.localeCompare(b.dispatch.pickupOn))
  return c.json(out.slice(0, 25).map(({ score: _s, extraKm: _e, ...x }) => x) satisfies TripCandidate[])
})

// ------------------------------------------------------------------ extra costs and money on a trip

const ChargeBody = z.object({ kind: z.enum(['cost', 'money']), label: z.string().trim().min(1).max(80), amountMinor: z.number().int().min(0).max(5_000_000), currency: z.enum(['CAD', 'USD']) })

async function chargeTripOrders(db: D1Database, dispatchId: string) {
  const { results } = await db.prepare(`SELECT order_id FROM order_trips WHERE dispatch_id = ?`).bind(dispatchId).all<{ order_id: string }>()
  return results.map((r) => r.order_id)
}

orderRoutes.post('/orders/:id/trips/:dispatchId/charges', async (c) => {
  const db = c.env.DB
  const orderId = c.req.param('id')
  const dispatchId = c.req.param('dispatchId')
  const d = await loadDispatch(db, dispatchId)
  const link = await db.prepare(`SELECT 1 AS hit FROM order_trips WHERE order_id = ? AND dispatch_id = ?`).bind(orderId, dispatchId).first()
  if (!d || !link) return c.json(fail('That trip isn’t on this order.'), 404)
  const body = ChargeBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json(fail('Give the cost a name and an amount.'), 422)
  const user = c.get('user').email
  const m = await moneyFor(db, body.data.amountMinor, body.data.currency, 'explicit', d.pickupOn)
  await db.batch([
    db
      .prepare(`INSERT INTO dispatch_charges (id, dispatch_id, kind, label, amount_original_minor, currency_original, amount_cad_minor, fx_rate_micro, fx_rate_date, fx_provisional, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(uuidv7(), dispatchId, body.data.kind, body.data.label, body.data.amountMinor, body.data.currency, m.amountCadMinor, m.fxRateMicro, m.fxRateDate, m.fxProvisional ? 1 : 0, user),
    orderEditStmt(db, orderId, body.data.kind === 'cost' ? 'extra cost' : 'extra money', null, `Trip ${d.number}: ${body.data.label} ${cad(body.data.amountMinor)}${body.data.currency === 'USD' ? ' USD' : ''}`, user),
    changeStmt(db, 'dispatch', dispatchId),
  ])
  await recomputeShares(db, await chargeTripOrders(db, dispatchId), user)
  return c.json(await loadOrder(db, orderId), 201)
})

orderRoutes.patch('/orders/:id/charges/:chargeId', async (c) => {
  const db = c.env.DB
  const orderId = c.req.param('id')
  const ch = await db.prepare(`SELECT dc.id, dc.dispatch_id, dc.label, dc.amount_original_minor AS amount, d.pickup_on AS pickupOn FROM dispatch_charges dc JOIN dispatches d ON d.id = dc.dispatch_id JOIN order_trips ot ON ot.dispatch_id = dc.dispatch_id AND ot.order_id = ? WHERE dc.id = ?`).bind(orderId, c.req.param('chargeId')).first<{ id: string; dispatch_id: string; label: string; amount: number; pickupOn: string }>()
  if (!ch) return c.json(fail('That cost isn’t on this order.'), 404)
  const body = ChargeBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json(fail('Give the cost a name and an amount.'), 422)
  const user = c.get('user').email
  const m = await moneyFor(db, body.data.amountMinor, body.data.currency, 'explicit', ch.pickupOn)
  await db.batch([
    db
      .prepare(`UPDATE dispatch_charges SET kind = ?, label = ?, amount_original_minor = ?, currency_original = ?, amount_cad_minor = ?, fx_rate_micro = ?, fx_rate_date = ?, fx_provisional = ? WHERE id = ?`)
      .bind(body.data.kind, body.data.label, body.data.amountMinor, body.data.currency, m.amountCadMinor, m.fxRateMicro, m.fxRateDate, m.fxProvisional ? 1 : 0, ch.id),
    orderEditStmt(db, orderId, 'extra charge', `${ch.label} ${cad(ch.amount)}`, `${body.data.label} ${cad(body.data.amountMinor)}`, user),
    changeStmt(db, 'dispatch', ch.dispatch_id),
  ])
  await recomputeShares(db, await chargeTripOrders(db, ch.dispatch_id), user)
  return c.json(await loadOrder(db, orderId))
})

orderRoutes.delete('/orders/:id/charges/:chargeId', async (c) => {
  const db = c.env.DB
  const orderId = c.req.param('id')
  const ch = await db.prepare(`SELECT dc.id, dc.dispatch_id, dc.label, dc.amount_original_minor AS amount FROM dispatch_charges dc JOIN order_trips ot ON ot.dispatch_id = dc.dispatch_id AND ot.order_id = ? WHERE dc.id = ?`).bind(orderId, c.req.param('chargeId')).first<{ id: string; dispatch_id: string; label: string; amount: number }>()
  if (!ch) return c.json(fail('That cost isn’t on this order.'), 404)
  const user = c.get('user').email
  await db.batch([db.prepare(`DELETE FROM dispatch_charges WHERE id = ?`).bind(ch.id), orderEditStmt(db, orderId, 'extra charge', `${ch.label} ${cad(ch.amount)}`, null, user), changeStmt(db, 'dispatch', ch.dispatch_id)])
  await recomputeShares(db, await chargeTripOrders(db, ch.dispatch_id), user)
  return c.json(await loadOrder(db, orderId))
})

