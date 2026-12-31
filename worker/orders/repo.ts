// Orders on D1 → the `Order` / `OrderDetail` the screens use, and the one writer of a trip's money: recomputeShares.
// A trip (dispatch) earns its share of every order it carries plus its extra money; that total goes on the dispatch row so
// trip sheets, legs, the monthly report and lanes keep reading dispatches as before (shared/orders.ts has the rules).
import { customerSplit, orderMoney, orderStatus, orderTrip, routeGaps, tripMoneyBlock, tripShares, type ShareLink } from '../../shared/orders'
import type { Currency, Dispatch, DispatchCharge, Employment, Money, Order, OrderCustomer, OrderDetail, OrderEdit, PortOfEntry, RateType } from '../../shared/types'
import { loadDeadMiles } from '../dispatch/deadMiles'
import { DISPATCH_SELECT, LOC_JSON, toDispatch, toLocation, type DispatchRow, type LocationRow } from '../dispatch/rows'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { withTripLinks } from '../trips/dispatchActual'
import { loadOrderStops, loadTripStops } from './stops'

/** Ids are bound in chunks so a statement stays under D1's 100-parameter limit. */
const CHUNK = 80
async function inChunks<T>(ids: readonly string[], run: (part: string[], marks: string) => Promise<T[]>): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK)
    out.push(...(await run(part, part.map(() => '?').join(','))))
  }
  return out
}
const uniq = <T,>(xs: readonly T[]) => [...new Set(xs)]

// ------------------------------------------------------------------ rows

interface OrderRow {
  id: string
  order_number: string | null
  port_id: string | null
  port_name: string | null
  port_lat: number | null
  port_lon: number | null
  pickup_on: string
  delivery_on: string | null
  created_by: string
  created_at: string
  updated_by: string
  updated_at: string
  origin: string
  destination: string
}

export const ORDER_SELECT = `SELECT o.*, p.name AS port_name, p.lat AS port_lat, p.lon AS port_lon, ${LOC_JSON('ol')} AS origin, ${LOC_JSON('dl')} AS destination
  FROM orders o
  JOIN locations ol ON ol.id = o.origin_id
  JOIN locations dl ON dl.id = o.destination_id
  LEFT JOIN ports_of_entry p ON p.id = o.port_id`

interface CustomerRow {
  id: string
  order_id: string
  customer_id: string
  customer_name: string
  position: number
  rate_type: RateType
  unit_price_minor: number
  quantity: number
  amount_original_minor: number
  currency_original: Currency
  currency_source: 'explicit' | 'assumed'
  amount_cad_minor: number | null
  fx_rate_micro: number | null
  fx_rate_date: string | null
  fx_provisional: number
}

interface LinkRow {
  order_id: string
  dispatch_id: string
  position: number
  share_bp: number | null
  share_cad_minor: number | null
  order_number: string | null
  order_created_at: string
}

interface ChargeRow {
  id: string
  dispatch_id: string
  kind: 'cost' | 'money'
  label: string
  amount_original_minor: number
  currency_original: Currency
  amount_cad_minor: number | null
  fx_rate_micro: number | null
  fx_rate_date: string | null
  fx_provisional: number
}

const moneyOf = (r: { amount_original_minor: number; currency_original: Currency; currency_source?: 'explicit' | 'assumed'; amount_cad_minor: number | null; fx_rate_micro: number | null; fx_rate_date: string | null; fx_provisional: number }): Money => ({
  amountOriginalMinor: r.amount_original_minor,
  currencyOriginal: r.currency_original,
  currencySource: r.currency_source ?? 'explicit',
  amountCadMinor: r.amount_cad_minor,
  fxRateMicro: r.fx_rate_micro,
  fxRateDate: r.fx_rate_date,
  fxProvisional: r.fx_provisional === 1,
})

const toCustomer = (r: CustomerRow): OrderCustomer => ({
  id: r.id,
  customer: { id: r.customer_id, name: r.customer_name },
  pricing: { type: r.rate_type, unitPriceMinor: r.unit_price_minor, quantity: r.quantity },
  rate: moneyOf(r),
})

const toCharge = (r: ChargeRow): DispatchCharge => ({ id: r.id, dispatchId: r.dispatch_id, kind: r.kind, label: r.label, money: moneyOf(r) })

// ------------------------------------------------------------------ loading

const customersOf = (db: D1Database, orderIds: readonly string[]) =>
  inChunks(orderIds, async (part, marks) => {
    const { results } = await db
      .prepare(`SELECT oc.*, c.name AS customer_name FROM order_customers oc JOIN customers c ON c.id = oc.customer_id WHERE oc.order_id IN (${marks}) ORDER BY oc.order_id, oc.position`)
      .bind(...part)
      .all<CustomerRow>()
    return results
  })

const LINK_SELECT = `SELECT ot.*, o.order_number, o.created_at AS order_created_at FROM order_trips ot JOIN orders o ON o.id = ot.order_id`

const linksOfOrders = (db: D1Database, orderIds: readonly string[]) =>
  inChunks(orderIds, async (part, marks) => (await db.prepare(`${LINK_SELECT} WHERE ot.order_id IN (${marks}) ORDER BY ot.order_id, ot.position`).bind(...part).all<LinkRow>()).results)

const linksOfTrips = (db: D1Database, dispatchIds: readonly string[]) =>
  inChunks(dispatchIds, async (part, marks) => (await db.prepare(`${LINK_SELECT} WHERE ot.dispatch_id IN (${marks}) ORDER BY o.created_at, ot.order_id`).bind(...part).all<LinkRow>()).results)

const chargesOf = (db: D1Database, dispatchIds: readonly string[]) =>
  inChunks(dispatchIds, async (part, marks) => (await db.prepare(`SELECT * FROM dispatch_charges WHERE dispatch_id IN (${marks}) ORDER BY created_at`).bind(...part).all<ChargeRow>()).results)

const dispatchesOf = (db: D1Database, ids: readonly string[]) =>
  inChunks(ids, async (part, marks) => (await db.prepare(`${DISPATCH_SELECT} WHERE d.id IN (${marks})`).bind(...part).all<DispatchRow>()).results.map(toDispatch))

const employmentOf = async (db: D1Database, driverIds: readonly string[]) =>
  new Map(
    (
      await inChunks(driverIds, async (part, marks) => (await db.prepare(`SELECT id, employment FROM drivers WHERE id IN (${marks})`).bind(...part).all<{ id: string; employment: Employment | null }>()).results)
    ).map((r) => [r.id, r.employment]),
  )

/**
 * Cents per km for fuel before a trip sheet is in: the fleet's average diesel price over the last 30 days of Petro-Pass
 * purchases ÷ the fleet km/L target (Settings). Null without recent purchases.
 */
export async function fuelEstimatePerKm(db: D1Database): Promise<number | null> {
  const [price, target] = await Promise.all([
    db
      .prepare(`SELECT SUM(amount_cad_minor) AS cad, SUM(litres) AS litres FROM fuel_purchases WHERE kind = 'diesel' AND amount_cad_minor IS NOT NULL AND local_date >= date('now', '-30 days')`)
      .first<{ cad: number | null; litres: number | null }>(),
    db.prepare(`SELECT value FROM app_settings WHERE key = 'fuel_target_km_per_l'`).first<{ value: string }>(),
  ])
  const kmPerL = Number(target?.value ?? 3) || 3
  if (!price?.cad || !price.litres) return null
  return price.cad / price.litres / kmPerL
}

/** Orders with their money, status and (when asked) trips, split, gaps and edits. */
async function assemble(db: D1Database, rows: OrderRow[], detail: boolean): Promise<OrderDetail[]> {
  if (!rows.length) return []
  const orderIds = rows.map((r) => r.id)
  const [customerRows, myLinks, perKm] = await Promise.all([customersOf(db, orderIds), linksOfOrders(db, orderIds), fuelEstimatePerKm(db)])
  const tripIds = uniq(myLinks.map((l) => l.dispatch_id))
  const [allLinks, chargeRows, plain, orderStops, tripStops, dead] = await Promise.all([linksOfTrips(db, tripIds), chargesOf(db, tripIds), dispatchesOf(db, tripIds), loadOrderStops(db, orderIds), loadTripStops(db, tripIds), loadDeadMiles(db, tripIds, perKm)])
  const dispatches = new Map((await withTripLinks(db, plain)).map((d) => [d.id, d]))
  const employment = await employmentOf(db, uniq([...dispatches.values()].map((d) => d.driver?.id).filter((x): x is string => !!x)))

  const linksByTrip = new Map<string, LinkRow[]>()
  for (const l of allLinks) (linksByTrip.get(l.dispatch_id) ?? linksByTrip.set(l.dispatch_id, []).get(l.dispatch_id)!).push(l)
  const chargesByTrip = new Map<string, DispatchCharge[]>()
  for (const c of chargeRows) (chargesByTrip.get(c.dispatch_id) ?? chargesByTrip.set(c.dispatch_id, []).get(c.dispatch_id)!).push(toCharge(c))

  const edits = detail ? await loadEdits(db, orderIds) : new Map<string, OrderEdit[]>()

  return rows.map((r) => {
    const customers = customerRows.filter((c) => c.order_id === r.id).map(toCustomer)
    const links = myLinks.filter((l) => l.order_id === r.id)
    const trips = links
      .map((l) => {
        const d = dispatches.get(l.dispatch_id)
        if (!d) return null
        const all = linksByTrip.get(d.id) ?? [l]
        const others = all.filter((x) => x.order_id !== r.id)
        const withOrders: Dispatch = { ...d, deadMiles: dead.get(d.id) ?? null, orders: all.map((x) => ({ id: x.order_id, number: x.order_number })) }
        return orderTrip(
          {
            dispatch: withOrders,
            position: l.position,
            shareBp: l.share_bp,
            shareCadMinor: l.share_cad_minor,
            allShares: all.map((x) => x.share_cad_minor),
            myIndex: Math.max(0, all.findIndex((x) => x.order_id === r.id)),
            charges: chargesByTrip.get(d.id) ?? [],
            ownerOperator: !!d.driver && employment.get(d.driver.id) === 'owner_operator',
            otherOrders: others.map((x) => ({ id: x.order_id, number: x.order_number })),
            stops: tripStops.get(d.id) ?? [],
          },
          perKm,
        )
      })
      .filter((t): t is NonNullable<typeof t> => !!t)
    const money = orderMoney(customers, trips)
    const order: Order = {
      id: r.id,
      number: r.order_number,
      origin: toLocation(JSON.parse(r.origin) as LocationRow),
      destination: toLocation(JSON.parse(r.destination) as LocationRow),
      port: r.port_id ? ({ id: r.port_id, name: r.port_name!, lat: r.port_lat!, lon: r.port_lon! } satisfies PortOfEntry) : null,
      pickupOn: r.pickup_on,
      deliveryOn: r.delivery_on,
      customers,
      status: orderStatus(trips),
      money,
      tripCount: trips.length,
      sheetsIn: trips.filter((t) => t.dispatch.actual != null).length,
      tripNumbers: trips.map((t) => t.dispatch.number),
      stops: orderStops.get(r.id) ?? [],
      shared: trips.some((t) => t.otherOrders.length > 0),
      createdBy: r.created_by,
      createdAt: r.created_at,
      updatedBy: r.updated_by,
      updatedAt: r.updated_at,
    }
    return { ...order, trips, split: customerSplit(customers, money), gaps: routeGaps(trips), edits: edits.get(r.id) ?? [], fuelEstimatePerKmMinor: perKm }
  })
}

async function loadEdits(db: D1Database, orderIds: readonly string[]): Promise<Map<string, OrderEdit[]>> {
  const rows = await inChunks(orderIds, async (part, marks) =>
    (
      await db
        .prepare(`SELECT id, order_id AS orderId, field, old_value AS oldValue, new_value AS newValue, edited_by AS editedBy, edited_at AS editedAt FROM order_edits WHERE order_id IN (${marks}) ORDER BY edited_at DESC`)
        .bind(...part)
        .all<OrderEdit>()
    ).results,
  )
  const out = new Map<string, OrderEdit[]>()
  for (const e of rows) (out.get(e.orderId) ?? out.set(e.orderId, []).get(e.orderId)!).push(e)
  return out
}

export async function loadOrder(db: D1Database, id: string): Promise<OrderDetail | null> {
  const row = await db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).bind(id).first<OrderRow>()
  return row ? ((await assemble(db, [row], true))[0] ?? null) : null
}

/** The order list: newest pickup first, matching every search word against number, customers, trip numbers and places. */
export async function listOrders(db: D1Database, terms: string[], limit = 200): Promise<Order[]> {
  const haystack = `lower(coalesce(o.order_number, '') || ' ' || ol.city || ' ' || dl.city || ' ' ||
    coalesce((SELECT group_concat(c.name, ' ') FROM order_customers oc JOIN customers c ON c.id = oc.customer_id WHERE oc.order_id = o.id), '') || ' ' ||
    coalesce((SELECT group_concat('trip ' || d.seq, ' ') FROM order_trips ot JOIN dispatches d ON d.id = ot.dispatch_id WHERE ot.order_id = o.id), ''))`
  const where = terms.length ? `WHERE ${terms.map(() => `instr(${haystack}, ?) > 0`).join(' AND ')}` : ''
  const { results } = await db.prepare(`${ORDER_SELECT} ${where} ORDER BY o.pickup_on DESC, o.created_at DESC LIMIT ${Math.min(500, Math.max(1, limit))}`).bind(...terms).all<OrderRow>()
  return (await assemble(db, results, false)).map(({ trips: _t, split: _s, gaps: _g, edits: _e, fuelEstimatePerKmMinor: _f, ...o }) => o)
}

/** The orders a trip belongs to (for the dispatch page's "Part of order 89129"). */
export async function orderRefsOf(db: D1Database, dispatchIds: readonly string[]): Promise<Map<string, { id: string; number: string | null }[]>> {
  const out = new Map<string, { id: string; number: string | null }[]>()
  for (const l of await linksOfTrips(db, dispatchIds)) (out.get(l.dispatch_id) ?? out.set(l.dispatch_id, []).get(l.dispatch_id)!).push({ id: l.order_id, number: l.order_number })
  return out
}

// ------------------------------------------------------------------ the one writer of a trip's money

const fmtCad = (m: number | null) => (m == null ? null : `CAD ${(m / 100).toFixed(2)}`)

/**
 * Share each order's price to its trips and write each touched trip's money block (its shares + extra money), and its
 * customer (the first customer of its oldest order, so lanes keep grouping). Logs a 'rate' edit when a trip's CAD changes.
 */
export async function recomputeShares(db: D1Database, orderIds: readonly string[], user: string): Promise<void> {
  if (!orderIds.length) return
  // The trips of these orders, every order those trips carry, and every trip of those orders (their miles share the price).
  const firstLinks = await linksOfOrders(db, uniq(orderIds))
  const tripIds = uniq(firstLinks.map((l) => l.dispatch_id))
  const tripLinks = tripIds.length ? await linksOfTrips(db, tripIds) : []
  const allOrderIds = uniq([...orderIds, ...tripLinks.map((l) => l.order_id)])
  const [orderLinks, customerRows] = await Promise.all([linksOfOrders(db, allOrderIds), customersOf(db, allOrderIds)])
  const kmRows = await inChunks(uniq(orderLinks.map((l) => l.dispatch_id)), async (part, marks) =>
    (await db.prepare(`SELECT id, planned_km AS km, amount_cad_minor AS cad FROM dispatches WHERE id IN (${marks})`).bind(...part).all<{ id: string; km: number | null; cad: number | null }>()).results,
  )
  const km = new Map(kmRows.map((r) => [r.id, r.km]))
  const oldCad = new Map(kmRows.map((r) => [r.id, r.cad]))
  const chargeRows = await chargesOf(db, tripIds)

  // Each order's shares, in CAD.
  const shareOf = new Map<string, number | null>() // `${order}|${dispatch}` → CAD share
  const orderInfo = new Map<string, { customers: OrderCustomer[]; links: LinkRow[]; shareLinks: ShareLink[] }>()
  for (const oid of allOrderIds) {
    const links = orderLinks.filter((l) => l.order_id === oid).sort((a, b) => a.position - b.position)
    const customers = customerRows.filter((c) => c.order_id === oid).map(toCustomer)
    const shareLinks = links.map((l) => ({ shareBp: l.share_bp, plannedKm: km.get(l.dispatch_id) ?? null }))
    const cad = customers.map((c) => c.rate.amountCadMinor)
    const total = cad.length && cad.every((x) => x != null) ? cad.reduce((a, b) => a! + b!, 0)! : null
    const parts = total == null ? links.map(() => null) : tripShares(total, shareLinks)
    links.forEach((l, i) => shareOf.set(`${oid}|${l.dispatch_id}`, parts[i] ?? null))
    orderInfo.set(oid, { customers, links, shareLinks })
  }

  const stmts: D1PreparedStatement[] = []
  for (const l of orderLinks) stmts.push(db.prepare(`UPDATE order_trips SET share_cad_minor = ? WHERE order_id = ? AND dispatch_id = ?`).bind(shareOf.get(`${l.order_id}|${l.dispatch_id}`) ?? null, l.order_id, l.dispatch_id))

  for (const tid of tripIds) {
    const mine = tripLinks.filter((l) => l.dispatch_id === tid)
    if (!mine.length) continue
    const extra = chargeRows.filter((c) => c.dispatch_id === tid && c.kind === 'money').reduce((s, c) => s + (c.amount_cad_minor ?? 0), 0)
    const block = tripMoneyBlock({
      orders: mine.map((l) => {
        const info = orderInfo.get(l.order_id)!
        return { customers: info.customers, tripCount: info.links.length, shareCadMinor: shareOf.get(`${l.order_id}|${tid}`) ?? null, links: info.shareLinks, index: info.links.findIndex((x) => x.dispatch_id === tid) }
      }),
      extraMoneyCadMinor: extra,
    })
    const firstCustomer = orderInfo.get(mine[0]!.order_id)!.customers[0]
    const r = block.rate
    stmts.push(
      db
        .prepare(
          `UPDATE dispatches SET rate_type = ?, unit_price_minor = ?, quantity = ?, amount_original_minor = ?, currency_original = ?, currency_source = ?,
             amount_cad_minor = ?, fx_rate_micro = ?, fx_rate_date = ?, fx_provisional = ?, customer_id = COALESCE(?, customer_id) WHERE id = ?`,
        )
        .bind(block.pricing.type, block.pricing.unitPriceMinor, block.pricing.quantity, r.amountOriginalMinor ?? 0, r.currencyOriginal ?? 'CAD', r.currencySource ?? 'explicit', r.amountCadMinor, r.fxRateMicro, r.fxRateDate, r.fxProvisional ? 1 : 0, firstCustomer?.customer.id ?? null, tid),
    )
    if ((oldCad.get(tid) ?? null) !== r.amountCadMinor)
      stmts.push(db.prepare(`INSERT INTO dispatch_edits (id, dispatch_id, field, old_value, new_value, edited_by) VALUES (?, ?, 'rate', ?, ?, ?)`).bind(uuidv7(), tid, fmtCad(oldCad.get(tid) ?? null), fmtCad(r.amountCadMinor), user))
  }
  stmts.push(changeStmt(db, 'dispatch'))
  for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90))
}

export function orderEditStmt(db: D1Database, orderId: string, field: string, oldValue: string | null, newValue: string | null, user: string): D1PreparedStatement {
  return db.prepare(`INSERT INTO order_edits (id, order_id, field, old_value, new_value, edited_by) VALUES (?, ?, ?, ?, ?, ?)`).bind(uuidv7(), orderId, field, oldValue, newValue, user)
}
