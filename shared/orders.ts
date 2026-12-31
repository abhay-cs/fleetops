// Orders: the TMS order holds the customer(s) and the price; trips (dispatches) belong to it, and a trip can
// belong to several orders. Pure rules, shared by the Worker and the screens:
// - the order price is shared down to its trips (typed % first, the rest by planned miles),
// - a trip's costs are shared between the orders it carries (by each order's share of the trip),
// - an order's costs are shared between its customers (by price).
// Every split uses splitByWeight, so the parts always add back to the total to the cent.
import { kmToMiles } from './units'
import { splitByWeight } from './tripLink'
import type { Dispatch, DispatchCharge, FuelSource, Money, OrderCustomer, OrderCustomerSplit, OrderGap, OrderMoney, OrderStatus, OrderTrip, RouteStop } from './types'

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const allKnown = (xs: (number | null)[]): xs is number[] => xs.every((x) => x != null)

/** The order price in CAD: every customer's frozen CAD amount. Null while one has no CAD yet (no rate). */
export function orderPriceCad(customers: readonly Pick<OrderCustomer, 'rate'>[]): number | null {
  const cad = customers.map((c) => c.rate.amountCadMinor)
  return allKnown(cad) && cad.length ? sum(cad) : null
}

export interface ShareLink {
  shareBp: number | null
  plannedKm: number | null
}

/**
 * The order price shared to its trips: a typed share (basis points of the price) first, the rest by planned miles.
 * Trips with no distance yet share the rest equally when no trip has one.
 */
export function tripShares(totalMinor: number, links: readonly ShareLink[]): number[] {
  if (!links.length) return []
  const fixed = links.map((l) => (l.shareBp != null ? Math.round((totalMinor * l.shareBp) / 10_000) : null))
  const rest = Math.max(0, totalMinor - sum(fixed.filter((x): x is number => x != null)))
  const free = links.map((l, i) => (fixed[i] == null ? Math.max(0, Math.round(kmToMiles(l.plannedKm ?? 0))) : 0))
  const freeCount = fixed.filter((x) => x == null).length
  // No miles anywhere yet: the free trips share equally (splitByWeight treats all-zero weights as equal).
  const weights = sum(free) > 0 ? free : links.map((_, i) => (fixed[i] == null ? 1 : 0))
  const split = freeCount ? splitByWeight(rest, weights) : links.map(() => 0)
  return links.map((_, i) => fixed[i] ?? split[i]!)
}

/** Problem with the typed shares, or null. Typed shares can't add up to more than the whole price. */
export function sharesProblem(links: readonly Pick<ShareLink, 'shareBp'>[]): string | null {
  const typed = sum(links.map((l) => l.shareBp ?? 0))
  if (links.some((l) => l.shareBp != null && (l.shareBp < 0 || l.shareBp > 10_000))) return 'A share has to be between 0% and 100%.'
  if (typed > 10_000) return `The typed shares add up to ${(typed / 100).toFixed(2)}%, more than the whole price.`
  return null
}

/**
 * The money block written on a trip (dispatch) for what it earns: its share of each order it carries plus its extra money.
 * The only trip of one single-customer order with no extra money keeps that customer's block exactly (original currency,
 * rate, FX date), so trips saved before orders existed are unchanged.
 */
export function tripMoneyBlock(parts: {
  /** One entry per order the trip is on. */
  orders: { customers: { rate: Money; pricing: { type: string; unitPriceMinor: number; quantity: number } }[]; tripCount: number; shareCadMinor: number | null; links: readonly ShareLink[]; index: number }[]
  extraMoneyCadMinor: number
}): { rate: Money; pricing: { type: 'flat' | 'per_mile'; unitPriceMinor: number; quantity: number } } {
  const only = parts.orders.length === 1 ? parts.orders[0]! : null
  if (only && only.tripCount === 1 && only.customers.length === 1 && parts.extraMoneyCadMinor === 0) {
    const c = only.customers[0]!
    return { rate: { ...c.rate }, pricing: { type: c.pricing.type === 'per_mile' ? 'per_mile' : 'flat', unitPriceMinor: c.pricing.unitPriceMinor, quantity: c.pricing.quantity } }
  }
  // One currency across every customer of every order: keep the share in that currency too.
  const currencies = new Set(parts.orders.flatMap((o) => o.customers.map((c) => c.rate.currencyOriginal)))
  const shares = parts.orders.map((o) => o.shareCadMinor)
  const cad = allKnown(shares) ? sum(shares) + parts.extraMoneyCadMinor : null
  if (currencies.size === 1 && currencies.has('USD') && parts.extraMoneyCadMinor === 0) {
    const original = sum(
      parts.orders.map((o) => {
        const total = sum(o.customers.map((c) => c.rate.amountOriginalMinor ?? 0))
        return tripShares(total, o.links)[o.index] ?? 0
      }),
    )
    const rates = parts.orders.flatMap((o) => o.customers.map((c) => c.rate))
    return {
      rate: {
        amountOriginalMinor: original,
        currencyOriginal: 'USD',
        currencySource: rates.some((r) => r.currencySource === 'assumed') ? 'assumed' : 'explicit',
        amountCadMinor: cad,
        fxRateMicro: cad != null && original > 0 ? Math.round((cad * 1_000_000) / original) : null,
        fxRateDate: rates.map((r) => r.fxRateDate).filter((d): d is string => !!d).sort().at(-1) ?? null,
        fxProvisional: rates.some((r) => r.fxProvisional),
      },
      pricing: { type: 'flat', unitPriceMinor: original, quantity: 1 },
    }
  }
  return {
    rate: { amountOriginalMinor: cad ?? 0, currencyOriginal: 'CAD', currencySource: 'explicit', amountCadMinor: cad, fxRateMicro: cad == null ? null : 1_000_000, fxRateDate: null, fxProvisional: false },
    pricing: { type: 'flat', unitPriceMinor: cad ?? 0, quantity: 1 },
  }
}

export interface OrderTripInputs {
  dispatch: Dispatch
  position: number
  shareBp: number | null
  /** This order's share of the price (stored on the link). */
  shareCadMinor: number | null
  /** Every order's share of this trip, this order's included (for sharing the trip's costs). */
  allShares: (number | null)[]
  /** Index of this order in allShares. */
  myIndex: number
  charges: DispatchCharge[]
  ownerOperator: boolean
  otherOrders: { id: string; number: string | null }[]
  stops?: RouteStop[]
}

/** This order's part of an amount that belongs to the whole trip, shared by each order's share of the trip. */
function partOf(amount: number, t: Pick<OrderTripInputs, 'allShares' | 'myIndex'>): number {
  if (t.allShares.length <= 1) return amount
  const w = t.allShares.map((s) => Math.max(0, s ?? 0))
  return splitByWeight(amount, w)[t.myIndex] ?? 0
}

/** A trip's money for one order. Fuel: the trip sheet's card purchases once linked, else planned km × the estimate. */
export function orderTrip(t: OrderTripInputs, fuelEstimatePerKmMinor: number | null): OrderTrip {
  const d = t.dispatch
  const fuelFromCard = d.actual != null
  const fuelWhole = fuelFromCard ? d.actual!.fuelCadMinor : d.plannedKm != null && fuelEstimatePerKmMinor != null ? Math.round(d.plannedKm * fuelEstimatePerKmMinor) : 0
  const fuelSource: FuelSource = fuelFromCard ? 'card' : d.plannedKm != null && fuelEstimatePerKmMinor != null ? 'estimate' : 'none'
  const chargeCad = (kind: 'cost' | 'money') => sum(t.charges.filter((c) => c.kind === kind).map((c) => c.money.amountCadMinor ?? 0))
  const driverPay = d.driverPay ? partOf(d.driverPay.totalMinor, t) : null
  const fuel = partOf(fuelWhole, t)
  const tollsOther = partOf(d.actual?.tollsOtherCadMinor ?? 0, t)
  const charges = partOf(chargeCad('cost'), t)
  const extraMoney = partOf(chargeCad('money'), t)
  // Dead miles to this trip. What the trip sheet shows
  // once it shows them; until then, or when they were driven on the envelope before, the planned estimate.
  const planned = d.deadMiles && d.deadMiles.source !== 'none' ? (d.deadMiles.fuelCadMinor ?? 0) + (d.deadMiles.driverPayCadMinor ?? 0) : null
  const deadActual = d.actual?.deadMilesCadMinor ?? null
  const deadMilesSource: FuelSource = deadActual != null ? 'card' : planned != null ? 'estimate' : 'none'
  const deadMiles = partOf(deadActual ?? planned ?? 0, t)
  const deadPayWhole = deadActual != null ? d.actual!.deadMilesPayCadMinor : (d.deadMiles?.driverPayCadMinor ?? null)
  const cost = (driverPay ?? 0) + fuel + tollsOther + charges + deadMiles
  return {
    dispatch: d,
    position: t.position,
    shareBp: t.shareBp,
    shareCadMinor: t.shareCadMinor,
    extraMoneyCadMinor: extraMoney,
    driverPayCadMinor: driverPay,
    fuelCadMinor: fuel,
    fuelSource,
    tollsOtherCadMinor: tollsOther,
    chargesCadMinor: charges,
    deadMilesCadMinor: deadMiles,
    deadMilesPayCadMinor: deadPayWhole == null ? null : Math.min(deadMiles, partOf(deadPayWhole, t)),
    deadMilesSource,
    costCadMinor: cost,
    marginCadMinor: t.shareCadMinor == null ? null : t.shareCadMinor + extraMoney - cost,
    ownerOperator: t.ownerOperator,
    otherOrders: t.otherOrders,
    charges: t.charges,
    stops: t.stops ?? [],
  }
}

const sheetIn = (d: Dispatch) => d.actual != null
const sheetApproved = (d: Dispatch) => d.actual?.reviewStatus === 'approved'

/** Worked out from the trips and their sheets, never typed. */
export function orderStatus(trips: readonly Pick<OrderTrip, 'dispatch'>[]): OrderStatus {
  if (!trips.length) return 'needs_trip'
  const ds = trips.map((t) => t.dispatch)
  if (ds.every(sheetApproved)) return 'final'
  if (ds.every(sheetIn)) return 'sheets_in'
  if (ds.some(sheetIn)) return 'moving'
  return 'planned'
}

export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  needs_trip: 'Needs a trip',
  planned: 'Planned',
  moving: 'Moving',
  sheets_in: 'Sheets in',
  final: 'Final',
}

export function orderMoney(customers: readonly Pick<OrderCustomer, 'rate'>[], trips: readonly OrderTrip[]): OrderMoney {
  const price = orderPriceCad(customers)
  const extra = sum(trips.map((t) => t.extraMoneyCadMinor))
  const cost = sum(trips.map((t) => t.costCadMinor))
  const revenue = price == null ? null : price + extra
  return {
    priceCadMinor: price,
    extraMoneyCadMinor: extra,
    revenueCadMinor: revenue,
    costCadMinor: cost,
    marginCadMinor: revenue == null ? null : revenue - cost,
    final: trips.length > 0 && trips.every((t) => sheetApproved(t.dispatch)),
  }
}

/** Who paid what: the order's costs (and any extra money) shared by each customer's share of the price. */
export function customerSplit(customers: readonly OrderCustomer[], money: OrderMoney): OrderCustomerSplit[] {
  const weights = customers.map((c) => Math.max(0, c.rate.amountCadMinor ?? 0))
  const costs = splitByWeight(money.costCadMinor, weights)
  const extra = splitByWeight(money.extraMoneyCadMinor, weights)
  return customers.map((c, i) => {
    const revenue = c.rate.amountCadMinor == null ? null : c.rate.amountCadMinor + extra[i]!
    return {
      customerLineId: c.id,
      customer: c.customer,
      rate: c.rate,
      revenueCadMinor: revenue,
      costShareCadMinor: costs[i]!,
      marginCadMinor: revenue == null ? null : revenue - costs[i]!,
    }
  })
}

/** Places where the next trip doesn't start where the previous one ended. */
export function routeGaps(trips: readonly Pick<OrderTrip, 'dispatch'>[]): OrderGap[] {
  const out: OrderGap[] = []
  for (let i = 1; i < trips.length; i++) {
    const prev = trips[i - 1]!.dispatch
    const next = trips[i]!.dispatch
    if (prev.destination.id !== next.origin.id) out.push({ afterDispatchId: prev.id, from: prev.destination, to: next.origin })
  }
  return out
}

/** Problem with an order number as typed, or null. TMS numbers are digits, sometimes with a letter prefix or dash. */
export function orderNumberProblem(text: string | null | undefined): string | null {
  const v = (text ?? '').trim()
  if (!v) return 'Enter the TMS order number.'
  if (v.length > 20) return 'That order number is too long.'
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(v)) return 'Use letters, digits and dashes only (as in TMS).'
  return null
}

/** A percent as typed (0–100, two decimals) → basis points. Null for blank. */
export function percentToBp(p: number | null | undefined): number | null {
  if (p == null || Number.isNaN(p)) return null
  return Math.round(p * 100)
}
