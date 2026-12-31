// Multi-stop orders and shared loads. Pure rules, shared by the Worker and the screens.
// - An order runs pickup (origin) → its stops → delivery (destination); with no stops it is exactly as before.
// - A trip drives from → its stops → to. Its stops are worked out from the orders it carries, never typed:
//   for each order, the order's places between the trip's from and to (when the trip runs part or all of the order's
//   route), else the order's places that lie inside the trip's lane (a load picked up on the way). Places past the
//   trip's end are left off: the order needs another trip for them.
// - Every place is put where it adds the fewest km (straight line), keeping each order's own order of stops.
import { haversineKm } from './routing'
import { kmToMiles } from './units'
import type { Location, StopKind } from './types'

export type { StopKind }
export const STOP_KINDS: readonly StopKind[] = ['pick', 'drop']
export const STOP_KIND_LABEL: Record<StopKind, string> = { pick: 'Pick up', drop: 'Drop' }
/** Every stop on an order, pickup and delivery included. */
export const MAX_ORDER_STOPS = 25

export interface OrderPlace {
  kind: StopKind
  location: Location
}

export interface TripStopEvent {
  kind: StopKind
  orderId: string
  orderNumber: string | null
}

export interface TripStopPlan {
  location: Location
  events: TripStopEvent[]
}

export interface TripOrderPlaces {
  id: string
  number: string | null
  /** Pickup, the stops in between, delivery. */
  places: readonly OrderPlace[]
}

/** The order's places in route order: pickup, stops, delivery. */
export function orderPlaces(o: { origin: Location; destination: Location; stops?: readonly OrderPlace[] | null }): OrderPlace[] {
  return [{ kind: 'pick', location: o.origin }, ...(o.stops ?? []), { kind: 'drop', location: o.destination }]
}

/** A place a truck going from → to passes near: no farther from either end than the ends are from each other (+5%). */
export function insideLane(from: Location, to: Location, p: Location): boolean {
  const span = haversineKm(from, to) * 1.05
  return haversineKm(from, p) <= span && haversineKm(p, to) <= span
}

const d = (a: Location, b: Location) => (a.id === b.id ? 0 : haversineKm(a, b))

/**
 * The trip's stops, from first and to last, each with what happens there (pick up / drop, for which order), and the
 * places of its orders the trip doesn't reach (left off).
 */
export function planTripStops(
  trip: { from: Location; to: Location },
  orders: readonly TripOrderPlaces[],
): { stops: TripStopPlan[]; leftOff: { orderId: string; orderNumber: string | null; kind: StopKind; location: Location }[] } {
  const seq: TripStopPlan[] = [
    { location: trip.from, events: [] },
    { location: trip.to, events: [] },
  ]
  const leftOff: { orderId: string; orderNumber: string | null; kind: StopKind; location: Location }[] = []
  for (const o of orders) {
    const ev = (kind: StopKind): TripStopEvent => ({ kind, orderId: o.id, orderNumber: o.number })
    const i = o.places.findIndex((p) => p.location.id === trip.from.id)
    const j = o.places.findLastIndex((p) => p.location.id === trip.to.id)
    let chosen: OrderPlace[]
    if (i >= 0 && j > i) {
      // The trip runs this stretch of the order's route: every place in between, in the order's order.
      seq[0]!.events.push(ev(o.places[i]!.kind))
      chosen = o.places.slice(i + 1, j)
    } else {
      chosen = []
      for (const p of o.places) {
        if (p.location.id === trip.from.id) seq[0]!.events.push(ev(p.kind))
        else if (p.location.id === trip.to.id) continue
        else if (insideLane(trip.from, trip.to, p.location)) chosen.push(p)
        else leftOff.push({ orderId: o.id, orderNumber: o.number, kind: p.kind, location: p.location })
      }
    }
    let last = 0
    for (const p of chosen) {
      const at = seq.findIndex((s, k) => k > 0 && k < seq.length - 1 && s.location.id === p.location.id)
      if (at > 0 && at >= last) {
        seq[at]!.events.push(ev(p.kind))
        last = at
        continue
      }
      let best = -1
      let cost = Infinity
      for (let k = Math.max(1, last + 1); k <= seq.length - 1; k++) {
        const a = seq[k - 1]!.location
        const b = seq[k]!.location
        const c = d(a, p.location) + d(p.location, b) - d(a, b)
        if (c < cost - 1e-9) {
          cost = c
          best = k
        }
      }
      seq.splice(best, 0, { location: p.location, events: [ev(p.kind)] })
      last = best
    }
    if (o.places.some((p) => p.location.id === trip.to.id)) {
      const p = o.places.findLast((x) => x.location.id === trip.to.id)!
      seq[seq.length - 1]!.events.push(ev(p.kind))
    }
  }
  return { stops: seq, leftOff }
}

/** Straight-line km through the places, × 1.2 (the app's labelled estimate). */
export function estimateThroughKm(places: readonly Location[]): number {
  let km = 0
  for (let i = 1; i < places.length; i++) km += d(places[i - 1]!, places[i]!) * 1.2
  return km
}

/** "Saint-Hubert → Laval → Winnipeg". */
export const stopsText = (places: readonly { city: string }[]) => places.map((p) => p.city).join(' → ')

export interface TripFit {
  why: string
  /** On the way, on dates that work. */
  good: boolean
  score: number
  /** Extra km the order adds (straight-line estimate). */
  extraKm: number
}

/**
 * How well an order fits a trip that's already going: same lane and dates first, then leaving from the same place, then
 * the rest. Dates fit when the trip's days overlap the order's pickup → delivery.
 */
export function tripFit(
  order: { places: readonly OrderPlace[]; pickupOn: string; deliveryOn: string | null },
  trip: { stops: readonly Location[]; pickupOn: string; deliveryOn: string | null },
  stopsAfter: readonly Location[],
): TripFit {
  const extraKm = Math.max(0, estimateThroughKm(stopsAfter) - estimateThroughKm(trip.stops))
  const a = order.places[0]!.location
  const b = order.places[order.places.length - 1]!.location
  const tripEnd = trip.deliveryOn ?? trip.pickupOn
  const orderEnd = order.deliveryOn ?? order.pickupOn
  const datesOk = trip.pickupOn <= orderEnd && order.pickupOn <= tripEnd
  const ia = trip.stops.findIndex((s) => s.id === a.id)
  const ib = trip.stops.findLastIndex((s) => s.id === b.id)
  const base = trip.stops.length ? estimateThroughKm(trip.stops) : 0
  if (ia >= 0 && ib > ia) return { why: `Goes ${a.city} → ${b.city}${datesOk ? ', same dates' : ', other dates'}`, good: datesOk, score: datesOk ? 4 : 1, extraKm }
  if (ia >= 0) return { why: `Leaves from ${a.city} too${datesOk ? ', same dates' : ''}`, good: datesOk && extraKm < 0.15 * base, score: datesOk ? 3 : 1, extraKm }
  const from = trip.stops[0]
  const to = trip.stops[trip.stops.length - 1]
  if (from && to && insideLane(from, to, a)) return { why: `Passes ${a.city}${datesOk ? ', same dates' : ''}`, good: datesOk && extraKm < 0.15 * base, score: datesOk ? 2 : 1, extraKm }
  return { why: 'Different lane', good: false, score: 0, extraKm }
}

/** Whole miles for a km figure, for the "+N mi" labels. */
export const wholeMiles = (km: number) => Math.round(kmToMiles(km))
