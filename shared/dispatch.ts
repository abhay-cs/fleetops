// Dispatch rules shared by the Worker and the SPA: lane keys, pricing, past-rate statistics, the driver → unit
// suggestion and the edit-log diff. Pure functions; money stays in integer minor units.
import { formatInt, formatMinor } from './format'
import {
  DISPATCH_TRACKED_FIELDS,
  type Currency,
  type Dispatch,
  type DispatchActual,
  type DispatchEditField,
  type DispatchInput,
  type DispatchPricing,
  type DispatchTrackedField,
  type DriverPay,
  type LaneStats,
  type LaneSummary,
  type Location,
  type PortOfEntry,
  RATE_TYPES,
  type Money,
  type RateType,
  type UnitRef,
} from './types'
import { perMile, plannedMiles } from './tripLink'
import { kmToMiles } from './units'

/** A lane is origin → destination through a port (or none). Same key for the route cache. */
export function laneKey(originId: string, destinationId: string, portId: string | null | undefined): string {
  return `${originId}>${destinationId}@${portId ?? '-'}`
}

/** The port field only appears when the route crosses the border. */
export function crossesBorder(a: Pick<Location, 'country'> | null | undefined, b: Pick<Location, 'country'> | null | undefined): boolean {
  return !!a && !!b && a.country !== b.country
}

/** The trip number: issued by dispatch, written on the envelope by the driver (6412). */
export function dispatchNumber(seq: number): string {
  return String(seq)
}

/**
 * Last / average / lowest / highest rate on a lane, in CAD minor units, plus $/mile planned and (from trips with a
 * linked envelope) actual. Rates without a CAD amount are skipped.
 */
export function laneStats(trips: { pickupOn: string; rate: Money; plannedKm: number | null; actual?: DispatchActual | null }[]): LaneStats {
  const priced = trips.filter((t) => t.rate.amountCadMinor != null).sort((a, b) => a.pickupOn.localeCompare(b.pickupOn))
  const none = { actualPerMileCadMinor: null, fuelPerMileCadMinor: null, marginPerMileCadMinor: null }
  if (!priced.length) return { trips: trips.length, last: null, lastRunOn: null, avgCadMinor: null, minCadMinor: null, maxCadMinor: null, perMileCadMinor: null, ...none }
  const cad = priced.map((t) => t.rate.amountCadMinor!)
  const avg = Math.round(cad.reduce((s, v) => s + v, 0) / cad.length)
  const last = priced[priced.length - 1]!
  const ran = priced.filter((t) => t.actual && t.actual.miles > 0)
  const miles = ran.reduce((s, t) => s + t.actual!.miles, 0)
  const total = (f: (t: (typeof ran)[number]) => number) => ran.reduce((s, t) => s + f(t), 0)
  return {
    trips: trips.length,
    last: last.rate,
    lastRunOn: last.pickupOn,
    avgCadMinor: avg,
    minCadMinor: Math.min(...cad),
    maxCadMinor: Math.max(...cad),
    perMileCadMinor: perMile(avg, plannedMiles(last.plannedKm)),
    actualPerMileCadMinor: perMile(total((t) => t.rate.amountCadMinor!), miles),
    fuelPerMileCadMinor: perMile(total((t) => t.actual!.fuelCadMinor), miles),
    marginPerMileCadMinor: ran.every((t) => t.actual!.marginCadMinor != null) ? perMile(total((t) => t.actual!.marginCadMinor!), miles) : null,
  }
}

/** The unit this driver took on their most recent dispatch. A suggestion only: there is no driver → unit assignment. */
export function suggestUnit(driverId: string, dispatches: Pick<Dispatch, 'driver' | 'unit' | 'pickupOn'>[]): { unit: UnitRef; lastUsedOn: string } | null {
  let best: Pick<Dispatch, 'unit' | 'pickupOn'> | null = null
  for (const d of dispatches) {
    if (d.driver?.id !== driverId || !d.unit) continue
    // Same pickup date: the later-created one wins (callers pass dispatches in creation order).
    if (!best || d.pickupOn >= best.pickupOn) best = d
  }
  return best ? { unit: best.unit!, lastUsedOn: best.pickupOn } : null
}

export type TrackedSnapshot = Record<DispatchTrackedField, string | null>

/** One edit-log row per tracked field whose value changed. Untracked fields (dates, rate type) are not logged. */
export function diffTracked(before: TrackedSnapshot, after: TrackedSnapshot): { field: DispatchTrackedField; oldValue: string | null; newValue: string | null }[] {
  return DISPATCH_TRACKED_FIELDS.filter((f) => (before[f] ?? null) !== (after[f] ?? null)).map((field) => ({ field, oldValue: before[field] ?? null, newValue: after[field] ?? null }))
}

/** Plausibility cap for one trip's rate ($50,000): above it is almost certainly a typo, so it is refused, not saved. */
export const MAX_RATE_MINOR = 5_000_000

/** "7123", "#7123", "Trip 7123" → 7123: what a dispatcher types for a trip number. Null when it isn't one. */
export function parseTripNumber(text: string): number | null {
  const t = text.replace(/^\s*(trip|t)?\s*#?\s*/i, '').trim()
  if (!/^\d{1,9}$/.test(t)) return null
  const n = Number(t)
  return n > 0 ? n : null
}

/** Plain-language problem with a typed trip number, or null (blank is fine: the next number is used). */
export function tripNumberProblem(text: string | null | undefined): string | null {
  if (!text?.trim()) return null
  return parseTripNumber(text) == null ? 'A trip number is digits only, like 7123.' : null
}

/** "1,250.50" / "$1250" / "1250.5" → 125050 minor units. Null when it isn't a plain positive amount. */
export function parseAmountInput(text: string): number | null {
  const t = text.replace(/[$,\s]/g, '')
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null
  const [whole, frac = ''] = t.split('.')
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'))
}

export const DISPATCH_FIELD_LABEL: Record<DispatchEditField, string> = {
  number: 'Trip number',
  rate: 'Price',
  currency: 'Currency',
  origin: 'Origin',
  destination: 'Destination',
  port: 'Port of entry',
  driver: 'Driver',
  driverPay: 'Driver pay',
  unit: 'Unit',
  stops: 'Stops',
  deadMiles: 'Dead miles',
}

/** "Cold storage 4, Winnipeg"; with no name, the street ("4100 Main St, Fargo"); with no street, "Fargo, ND". */
export function placeName(l: Pick<Location, 'label' | 'city' | 'region'> & { address?: string }): string {
  if (l.label) return `${l.label}, ${l.city}`
  const street = l.address?.split(',')[0]?.trim()
  return street && street.toLowerCase() !== l.city.toLowerCase() ? `${street}, ${l.city}` : `${l.city}, ${l.region}`
}
export const cityName = (l: Pick<Location, 'city' | 'region'>) => `${l.city}, ${l.region}`

// ---------------------------------------------------------------- pricing

/** What dispatchers call each way of pricing a load. */
export const RATE_TYPE_LABEL: Record<RateType, string> = { flat: 'Flat price', per_mile: 'Per mile' }

/**
 * What the price is multiplied by: 1 for a flat price, the planned road distance in whole miles (the way carriers
 * bill) for per mile. Null while the distance isn't known.
 */
export function pricingQuantity(type: RateType, plannedKm: number | null): number | null {
  if (type === 'flat') return 1
  return plannedKm == null ? null : Math.round(kmToMiles(plannedKm))
}

/** Total for the load in minor units: price × quantity. Null until it can be worked out. */
export function priceTotal(type: RateType, unitPriceMinor: number, plannedKm: number | null): { quantity: number; totalMinor: number } | null {
  const quantity = pricingQuantity(type, plannedKm)
  return quantity == null ? null : { quantity, totalMinor: unitPriceMinor * quantity }
}

/** Plain-language problem with the price, or null when it's fine. */
export function pricingProblem(type: RateType, unitPriceMinor: number | null, plannedKm: number | null): string | null {
  if (unitPriceMinor == null) return 'Enter the price.'
  if (unitPriceMinor <= 0) return 'The price can’t be zero.'
  const total = priceTotal(type, unitPriceMinor, plannedKm)
  if (total && total.totalMinor > MAX_RATE_MINOR) return `That comes to over ${formatMinor(MAX_RATE_MINOR)} for one trip: check the price.`
  return null
}

/** "$2.85 per mile", "$2,700.00 flat". */
export function unitPriceText(type: RateType, unitPriceMinor: number, currency: Currency): string {
  const price = `${formatMinor(unitPriceMinor, currency)}${currency === 'USD' ? ' USD' : ''}`
  return type === 'flat' ? `${price} flat` : `${price} per mile`
}

/** Driver pay for a dispatch (CAD): per mile × planned whole miles, or flat. Null while the distance isn't known. */
export function driverPayFor(type: RateType, unitPriceMinor: number, plannedKm: number | null): DriverPay | null {
  const t = priceTotal(type, unitPriceMinor, plannedKm)
  return t ? { type, unitPriceMinor, quantity: t.quantity, totalMinor: t.totalMinor } : null
}

/** Plain-language problem with the driver pay, or null when it's fine (blank is fine: it can be set later). */
export function driverPayProblem(type: RateType | null | undefined, unitPriceMinor: number | null | undefined, hasDriver: boolean, plannedKm: number | null): string | null {
  if (unitPriceMinor == null) return null
  if (!hasDriver) return 'Pick the driver before setting their pay.'
  if (!type || !RATE_TYPES.includes(type)) return 'Pick per mile or flat for the driver pay.'
  if (!Number.isInteger(unitPriceMinor) || unitPriceMinor <= 0) return 'Enter the driver pay.'
  if (type === 'per_mile' && unitPriceMinor > 2_000) return 'That’s over $20 a mile for the driver: check the rate.'
  const total = priceTotal(type, unitPriceMinor, plannedKm)
  if (total && total.totalMinor > MAX_RATE_MINOR) return `Driver pay comes to over ${formatMinor(MAX_RATE_MINOR)}: check it.`
  return null
}

/** "$0.60 per mile × 532 mi = $319.20", or "$400.00 flat". */
export function describeDriverPay(p: DriverPay): string {
  return p.type === 'flat' ? `${formatMinor(p.unitPriceMinor)} flat` : `${formatMinor(p.unitPriceMinor)} per mile × ${formatInt(p.quantity)} mi = ${formatMinor(p.totalMinor)}`
}

/** "$2.85 per mile × 532 mi", or "$2,700.00 flat". Used in the edit log and on the record page. */
export function describePricing(p: DispatchPricing, currency: Currency): string {
  const unit = unitPriceText(p.type, p.unitPriceMinor, currency)
  return p.type === 'flat' ? unit : `${unit} × ${formatInt(p.quantity)} mi`
}

// ---------------------------------------------------------------- lanes and input checks (shared by mock and Worker)

/** One lane's summary from its dispatches (any order): stats, CAD rate history oldest first, how it was last priced. */
export function summarizeLane(rows: Dispatch[]): LaneSummary {
  const views = [...rows].sort((a, b) => a.pickupOn.localeCompare(b.pickupOn))
  const last = views[views.length - 1]!
  return {
    key: laneKey(last.origin.id, last.destination.id, last.port?.id),
    origin: last.origin,
    destination: last.destination,
    port: last.port,
    plannedKm: last.plannedKm,
    stats: laneStats(views),
    history: views.filter((v) => v.rate.amountCadMinor != null).map((v) => ({ date: v.pickupOn, cadMinor: v.rate.amountCadMinor! })),
    lastPricing: { pricing: last.pricing, currency: last.rate.currencyOriginal ?? 'CAD' },
  }
}

/** Group dispatches into lanes, most recently run first. */
export function groupLanes(rows: Dispatch[]): LaneSummary[] {
  const groups = new Map<string, Dispatch[]>()
  for (const d of rows) {
    const k = laneKey(d.origin.id, d.destination.id, d.port?.id)
    groups.set(k, [...(groups.get(k) ?? []), d])
  }
  return [...groups.values()].map(summarizeLane).sort((a, b) => (b.stats.lastRunOn ?? '').localeCompare(a.stats.lastRunOn ?? ''))
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** What the checks need to know about the referenced rows (null = not found). */
export interface DispatchRefs {
  customer: boolean
  origin: Pick<Location, 'country'> | null
  destination: Pick<Location, 'country'> | null
  port: Pick<PortOfEntry, 'id'> | null
  driver: boolean
  unit: boolean
}

/**
 * Plain-language problem with a dispatch, or null. Also normalises the input: a crossing is dropped on a domestic
 * lane (the field is hidden there) and required on a cross-border one. The price is checked against the planned
 * distance separately (pricingProblem), once the route is known.
 */
export function dispatchProblem(input: DispatchInput, refs: DispatchRefs): string | null {
  if (!input.customerId || !refs.customer) return 'Pick a customer.'
  if (!input.originId || !refs.origin) return 'Pick where the load is picked up.'
  if (!input.destinationId || !refs.destination) return 'Pick where it is delivered.'
  if (input.originId === input.destinationId) return 'Pickup and delivery are the same place.'
  if (crossesBorder(refs.origin, refs.destination)) {
    if (!input.portId) return 'This lane crosses the border: pick the crossing.'
    if (!refs.port) return 'Unknown border crossing.'
  } else {
    input.portId = null
  }
  if (!RATE_TYPES.includes(input.rateType)) return 'Pick how the load is priced.'
  if (!Number.isInteger(input.unitPriceMinor) || input.unitPriceMinor <= 0) return 'Enter the price.'
  if (input.currency !== 'CAD' && input.currency !== 'USD') return 'Currency is CAD or USD.'
  if (!ISO_DAY.test(input.pickupOn ?? '')) return 'Enter the pickup date.'
  if (input.deliveryOn != null && !ISO_DAY.test(input.deliveryOn)) return 'The delivery date isn’t a date.'
  if (input.deliveryOn && input.deliveryOn < input.pickupOn) return 'Delivery is before pickup.'
  if (input.driverId && !refs.driver) return 'Unknown driver.'
  // Driver pay is optional; the total is checked once the distance is known (driverPayProblem with the planned km).
  if (input.driverPayMinor == null) input.driverPayType = null
  const payIssue = driverPayProblem(input.driverPayType, input.driverPayMinor, !!input.driverId, null)
  if (payIssue) return payIssue
  if (input.saveDriverRate && input.driverPayType !== 'per_mile') return 'Only a per-mile pay can be saved as the driver’s rate.'
  if (input.unitId && !refs.unit) return 'Unknown truck.'
  return null
}

/** The tracked fields as people read them, compared before and after an edit to write the edit history. */
export function trackedSnapshot(d: {
  number: string
  pricing: DispatchPricing
  currency: Currency
  origin: Pick<Location, 'label' | 'city' | 'region' | 'address'> | null
  destination: Pick<Location, 'label' | 'city' | 'region' | 'address'> | null
  port: { name: string } | null
  driver: { name: string } | null
  driverPay?: DriverPay | null
  unit: { unitNumber: string } | null
}): TrackedSnapshot {
  return {
    number: d.number,
    rate: describePricing(d.pricing, d.currency),
    currency: d.currency,
    origin: d.origin ? placeName(d.origin) : null,
    destination: d.destination ? placeName(d.destination) : null,
    port: d.port?.name ?? null,
    driver: d.driver?.name ?? null,
    driverPay: d.driverPay ? describeDriverPay(d.driverPay) : null,
    unit: d.unit?.unitNumber ?? null,
  }
}
