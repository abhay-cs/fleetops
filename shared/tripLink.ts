// Trip envelope ↔ dispatch linking, used by the Worker and the screens. Pure functions; money in integer minor
// units. A dispatch's trip number is what the driver writes on the envelope, so an exact number is the strong link;
// truck, dates, driver and stop cities only suggest. Legs: one per linked dispatch plus the empty miles.
import { explainEmpty } from './deadMiles'
import { placeName } from './dispatch'
import type { Dispatch, DispatchActual, LoadSuggestion, ReviewStatus, TripDriverPay, TripLegView, TripLoad } from './types'
import { kmToMiles } from './units'

/** Money per mile in minor units, or null when there are no miles to divide by. */
export function perMile(totalMinor: number | null | undefined, miles: number | null | undefined): number | null {
  return totalMinor == null || !miles || miles <= 0 ? null : totalMinor / miles
}

/** Planned miles from the planned road km, whole miles (how carriers bill). */
export const plannedMiles = (km: number | null | undefined) => (km == null ? null : Math.round(kmToMiles(km)))

const norm = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
/** "6412", "#6412", "Trip 6412" all compare as 6412. */
export const sameTripNumber = (a: string, b: string) => {
  const x = a.replace(/^\s*(trip|t)?\s*#?\s*/i, '').trim()
  const y = b.replace(/^\s*(trip|t)?\s*#?\s*/i, '').trim()
  return !!x && x === y
}

/** A link between an envelope and a dispatch, and how it was made. */
export interface TripLinkRef {
  dispatchId: string
  number: string
  linkedBy: 'trip_number' | 'confirmed'
}

/**
 * Auto-linking by exact trip number, after the trip numbers on an envelope change. Links a person
 * confirmed are never touched; a link made by trip number goes when its number is no longer on the envelope; a dispatch
 * whose number is on the envelope and that no other envelope carries (`free`) is added. Truck-and-date guesses are not
 * links: they stay suggestions for a person to confirm.
 */
export function relinkByNumber(tripNumbers: string[], links: TripLinkRef[], free: { id: string; number: string }[]): { add: string[]; drop: string[] } {
  const onEnvelope = (n: string) => tripNumbers.some((x) => sameTripNumber(x, n))
  const drop = links.filter((l) => l.linkedBy === 'trip_number' && !onEnvelope(l.number)).map((l) => l.dispatchId)
  const linked = new Set(links.map((l) => l.dispatchId))
  const add = free.filter((d) => !linked.has(d.id) && onEnvelope(d.number)).map((d) => d.id)
  return { add, drop }
}

/**
 * A dispatch saved after its envelope came in: the one envelope still open for review that carries its number, or null
 * when none does or several do (then a person picks from the suggestions).
 */
export function envelopeForDispatch(number: string, trips: { id: string; tripNumbers: string[]; approved: boolean }[]): string | null {
  const hits = trips.filter((t) => !t.approved && t.tripNumbers.some((n) => sameTripNumber(n, number)))
  return hits.length === 1 ? hits[0]!.id : null
}

export function toLoad(d: Dispatch, tripNumbers: string[]): TripLoad {
  return {
    dispatchId: d.id,
    number: d.number,
    customer: d.customer,
    from: d.origin.city,
    to: d.destination.city,
    pickupOn: d.pickupOn,
    deliveryOn: d.deliveryOn,
    rate: d.rate,
    plannedMiles: plannedMiles(d.plannedKm),
    driverPay: d.driverPay,
    deadRun: d.deadMiles?.from && d.deadMiles.miles > 0 ? { from: placeName(d.deadMiles.from), to: placeName(d.deadMiles.to), miles: d.deadMiles.miles } : null,
    linkedBy: tripNumbers.some((n) => sameTripNumber(n, d.number)) ? 'trip_number' : 'confirmed',
  }
}

export interface LinkableTrip {
  tripNumbers: string[]
  unitId: string | null
  driverIds: string[]
  startDate: string
  endDate: string
  /** Cities written on the stops. */
  cities: string[]
}

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/**
 * Dispatches that may belong on an envelope, best first. An exact trip number wins outright; otherwise a dispatch
 * needs the same truck with its pickup inside the trip dates (a day either side) to be suggested at all, and the
 * driver and stop cities raise the score. Dispatches already on another envelope (`taken`) are left out.
 */
export function suggestLoads(trip: LinkableTrip, dispatches: Dispatch[], taken: ReadonlySet<string> = new Set(), limit = 6): LoadSuggestion[] {
  const cities = new Set(trip.cities.map(norm).filter(Boolean))
  const from = addDays(trip.startDate, -1)
  const to = addDays(trip.endDate, 1)
  const out: LoadSuggestion[] = []
  for (const d of dispatches) {
    if (taken.has(d.id)) continue
    const exact = trip.tripNumbers.some((n) => sameTripNumber(n, d.number))
    let score = 0
    let reason: string
    if (exact) {
      score = 1
      reason = `Same trip # ${d.number}`
    } else {
      const sameTruck = !!trip.unitId && d.unit?.id === trip.unitId
      const inDates = d.pickupOn >= from && d.pickupOn <= to
      if (!sameTruck || !inDates) continue
      const why = ['same truck', 'dates match']
      score = 0.6
      if (d.driver && trip.driverIds.includes(d.driver.id)) {
        score += 0.15
        why.push('same driver')
      }
      const cityHit = [d.origin.city, d.destination.city].some((c) => cities.has(norm(c)))
      if (cityHit) {
        score += 0.15
        why.push('a stop is on the route')
      }
      reason = why.join(', ').replace(/^./, (c) => c.toUpperCase())
    }
    out.push({ ...toLoad(d, trip.tripNumbers), unit: d.unit, driver: d.driver?.name ?? null, score, reason })
  }
  return out.sort((a, b) => b.score - a.score || a.pickupOn.localeCompare(b.pickupOn)).slice(0, limit)
}

/** Split an integer total by weights, largest remainder first, so the parts always add back to the total. */
export function splitByWeight(total: number, weights: number[]): number[] {
  if (!weights.length) return []
  const sumW = weights.reduce((s, w) => s + w, 0)
  const w = sumW > 0 ? weights : weights.map(() => 1)
  const sw = sumW > 0 ? sumW : weights.length
  const raw = w.map((x) => (total * x) / sw)
  const parts = raw.map(Math.floor)
  let left = total - parts.reduce((s, x) => s + x, 0)
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0])
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) parts[order[k]![1]]! += 1
  return parts
}

export interface LegLoad {
  dispatchId: string
  number: string
  customer: string
  from: string
  to: string
  pickupOn: string
  deliveryOn: string | null
  plannedMiles: number | null
  revenueCadMinor: number | null
  /** The dispatch's driver pay total, CAD; null when not set. */
  driverPayCadMinor?: number | null
  /** The planned empty drive to this load's start. */
  deadRun?: TripLoad['deadRun']
}

export interface LegInput {
  /** Odometer miles for the envelope (personal km taken off); null when the odometer is missing. */
  odometerMiles: number | null
  loads: LegLoad[]
  /** Petro-Pass purchases for the trip (duplicates removed), CAD. */
  purchases: { date: string; product: 'diesel' | 'def' | 'reefer'; litres: number; cadMinor: number }[]
  /** The truck's share of each expense, CAD. Border, toll and scale count as tolls. */
  expenses: { date: string; category: 'border' | 'toll' | 'scale' | 'other'; cadMinor: number }[]
  /** The driver's per-mile rate from the driver list, for the empty miles; null when they have none. */
  emptyRateMinor?: number | null
}

const r2 = (n: number) => Math.round(n * 100) / 100

/**
 * Legs for an envelope. Loaded legs take their planned miles; what the odometer shows beyond that is the empty leg.
 * If the planned miles add up to more than the odometer, they are scaled down to fit (and `note` says so).
 * Diesel and DEF split by miles; reefer fuel and expenses go to the loaded leg on their date (else by miles).
 */
export function buildLegs(input: LegInput): { legs: TripLegView[]; note: string | null } {
  const loads = [...input.loads].sort((a, b) => a.pickupOn.localeCompare(b.pickupOn) || a.number.localeCompare(b.number))
  let note: string | null = null
  let loadedMiles = loads.map((l) => Math.max(0, Math.round(l.plannedMiles ?? 0)))
  const plannedSum = loadedMiles.reduce((s, m) => s + m, 0)
  const odo = input.odometerMiles == null ? null : Math.max(0, Math.round(input.odometerMiles))
  let emptyMiles = 0
  if (odo != null) {
    if (plannedSum > odo && plannedSum > 0) {
      loadedMiles = splitByWeight(odo, loadedMiles)
      note = `The loads' planned miles (${plannedSum.toLocaleString('en-CA')}) are more than the odometer (${odo.toLocaleString('en-CA')}), so each load's miles were scaled down to fit.`
    } else emptyMiles = odo - plannedSum
  }
  const legs: TripLegView[] = loads.map((l, i) => blank('loaded', loadedMiles[i]!, l))
  if (emptyMiles > 0 || !legs.length) {
    // The planned drives between loads only say where the empty miles came from: the odometer decides how many there are.
    const planned = loads.flatMap((l) => (l.deadRun ? [{ dispatchId: l.dispatchId, number: l.number, ...l.deadRun, costCadMinor: 0 }] : []))
    legs.push({ ...blank('empty', emptyMiles, null), runs: explainEmpty(emptyMiles, planned).runs })
  }
  const miles = legs.map((l) => l.miles)

  // Diesel and DEF: split by miles, litres to 2 dp, cents exact.
  for (const product of ['diesel', 'def'] as const) {
    const rows = input.purchases.filter((p) => p.product === product)
    const cad = splitByWeight(rows.reduce((s, p) => s + p.cadMinor, 0), miles)
    const litres = rows.reduce((s, p) => s + p.litres, 0)
    const total = miles.reduce((s, m) => s + m, 0)
    legs.forEach((l, i) => {
      l.fuelCadMinor += cad[i]!
      const share = total > 0 ? (litres * miles[i]!) / total : litres / legs.length
      if (product === 'diesel') l.dieselL = r2(l.dieselL + share)
      else l.defL = r2(l.defL + share)
    })
  }

  // Reefer fuel and expenses: the loaded leg on that date, else split by miles.
  const legOn = (date: string) => {
    const i = loads.findIndex((l) => date >= l.pickupOn && date <= (l.deliveryOn ?? l.pickupOn))
    return i >= 0 ? i : null
  }
  const place = (date: string, cadMinor: number, apply: (leg: TripLegView, cad: number, frac: number) => void) => {
    const i = legOn(date)
    if (i != null) return apply(legs[i]!, cadMinor, 1)
    const total = miles.reduce((s, m) => s + m, 0)
    splitByWeight(cadMinor, miles).forEach((c, k) => apply(legs[k]!, c, total > 0 ? miles[k]! / total : 1 / legs.length))
  }
  for (const p of input.purchases.filter((x) => x.product === 'reefer'))
    place(p.date, p.cadMinor, (leg, cad, frac) => {
      leg.reeferCadMinor += cad
      leg.reeferL = r2(leg.reeferL + p.litres * frac)
    })
  for (const e of input.expenses)
    place(e.date, e.cadMinor, (leg, cad) => {
      if (e.category === 'other') leg.otherCadMinor += cad
      else leg.tollsCadMinor += cad
    })

  // Driver pay: a load's comes from its dispatch; empty miles are paid at the driver's per-mile rate.
  legs.forEach((l, i) => {
    if (l.kind === 'loaded') l.driverPayCadMinor = loads[i]!.driverPayCadMinor ?? null
    else l.driverPayCadMinor = input.emptyRateMinor != null ? Math.round(l.miles * input.emptyRateMinor) : null
  })

  // Dead miles: the empty leg's fuel and driver pay for a planned run come off the load it led to, and are given back to the
  // empty leg, so the margins still add up to the same total.
  const emptyLeg = legs.find((l) => l.kind === 'empty')
  if (emptyLeg?.runs.length) {
    const weights = [...emptyLeg.runs.map((r) => r.miles), emptyLeg.miles - emptyLeg.runs.reduce((s, r) => s + r.miles, 0)]
    const fuel = splitByWeight(emptyLeg.fuelCadMinor, weights)
    const pay = splitByWeight(emptyLeg.driverPayCadMinor ?? 0, weights)
    emptyLeg.runs.forEach((r, i) => {
      r.costCadMinor = fuel[i]! + pay[i]!
      const load = legs.find((l) => l.dispatchId === r.dispatchId)!
      load.deadMilesCadMinor = r.costCadMinor
      load.deadMilesPayCadMinor = pay[i]!
      emptyLeg.deadMilesCadMinor += r.costCadMinor
      emptyLeg.deadMilesPayCadMinor += pay[i]!
    })
  }

  for (const l of legs) {
    const own = (l.revenueCadMinor ?? 0) - l.fuelCadMinor - l.reeferCadMinor - l.tollsCadMinor - l.otherCadMinor - (l.driverPayCadMinor ?? 0)
    l.marginCadMinor = l.kind === 'empty' ? own + l.deadMilesCadMinor : own - l.deadMilesCadMinor
  }
  return { legs, note }
}

/** An envelope's driver pay from its legs (see TripDriverPay). */
export function tripDriverPay(legs: TripLegView[], loads: Pick<TripLoad, 'number' | 'driverPay'>[], drivers: number, emptyRateMinor: number | null): TripDriverPay {
  const loaded = legs.filter((l) => l.kind === 'loaded')
  const empty = legs.find((l) => l.kind === 'empty')
  const loadsCadMinor = loaded.reduce((s, l) => s + (l.driverPayCadMinor ?? 0), 0)
  const emptyMiles = empty?.miles ?? 0
  const emptyCadMinor = emptyMiles > 0 ? (empty?.driverPayCadMinor ?? null) : 0
  const loadsWithoutPay = loads.filter((l) => !l.driverPay).map((l) => l.number)
  const anyKnown = loaded.some((l) => l.driverPayCadMinor != null) || (emptyMiles > 0 && emptyCadMinor != null)
  const totalCadMinor = anyKnown ? loadsCadMinor + (emptyCadMinor ?? 0) : null
  return {
    totalCadMinor,
    loadsCadMinor,
    emptyMiles,
    emptyCadMinor,
    emptyRateMinor,
    loadsWithoutPay,
    teamTrip: drivers > 1,
    // Team trips split the pay equally. The total above stays the whole pay for the run.
    perDriverCadMinor: drivers > 1 && totalCadMinor != null ? Math.round(totalCadMinor / drivers) : null,
  }
}

function blank(kind: TripLegView['kind'], miles: number, l: LegLoad | null): TripLegView {
  return {
    kind,
    dispatchId: l?.dispatchId ?? null,
    number: l?.number ?? null,
    customer: l?.customer ?? null,
    from: l?.from ?? null,
    to: l?.to ?? null,
    miles,
    revenueCadMinor: l ? l.revenueCadMinor : null,
    dieselL: 0,
    defL: 0,
    fuelCadMinor: 0,
    reeferL: 0,
    reeferCadMinor: 0,
    tollsCadMinor: 0,
    otherCadMinor: 0,
    driverPayCadMinor: null,
    marginCadMinor: 0,
    fuelBasis: 'miles',
    runs: [],
    deadMilesCadMinor: 0,
    deadMilesPayCadMinor: 0,
  }
}

/** Earnings for an envelope: the linked dispatches' CAD totals. Null when a linked dispatch has no CAD amount yet. */
export function loadsRevenue(loads: Pick<TripLoad, 'rate'>[]): number | null {
  if (!loads.length) return null
  if (loads.some((l) => l.rate.amountCadMinor == null)) return null
  return loads.reduce((s, l) => s + l.rate.amountCadMinor!, 0)
}

/**
 * $/mile for a price shown in CAD or its original currency (the global toggle): planned miles before the trip, miles
 * driven once an envelope is linked. Null when there is no amount or no miles.
 */
export function moneyPerMile(m: { amountOriginalMinor: number | null; currencyOriginal: 'CAD' | 'USD' | null; amountCadMinor: number | null }, miles: number | null | undefined, mode: 'cad' | 'orig'): { minor: number; currency: 'CAD' | 'USD' } | null {
  const orig = mode === 'orig' && m.currencyOriginal === 'USD'
  const minor = perMile(orig ? m.amountOriginalMinor : m.amountCadMinor, miles)
  return minor == null ? null : { minor, currency: orig ? 'USD' : 'CAD' }
}

/** A search that is just a trip number ("7123", "#7123", "trip 7123") looks that dispatch up exactly. */
export function tripNumberQuery(q: string | null | undefined): number | null {
  const m = /^\s*(?:trip\s*|t\s*)?#?\s*(\d{1,7})\s*$/i.exec(q ?? '')
  return m ? Number(m[1]) : null
}

/** What actually happened on a dispatch: its leg of the envelope it is on. Margin stays null while the load has no CAD price. */
export function dispatchActualOf(trip: { id: string; label: string; reviewStatus: ReviewStatus; documentId: string | null }, leg: TripLegView): DispatchActual {
  return {
    tripId: trip.id,
    tripLabel: trip.label,
    reviewStatus: trip.reviewStatus,
    documentId: trip.documentId,
    miles: leg.miles,
    fuelCadMinor: leg.fuelCadMinor + leg.reeferCadMinor,
    tollsOtherCadMinor: leg.tollsCadMinor + leg.otherCadMinor,
    deadMilesCadMinor: leg.deadMilesCadMinor > 0 ? leg.deadMilesCadMinor : null,
    deadMilesPayCadMinor: leg.deadMilesCadMinor > 0 ? leg.deadMilesPayCadMinor : null,
    marginCadMinor: leg.revenueCadMinor == null ? null : leg.marginCadMinor,
  }
}
