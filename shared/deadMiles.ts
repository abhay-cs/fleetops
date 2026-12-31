// Dead miles: the empty drive from where a truck's last trip ended to where its next one starts (Winnipeg → Regina, then
// Saskatoon → Calgary: Regina → Saskatoon is dead). Pure rules shared by the Worker and the screens. The run belongs to the
// next trip, and its fuel and driver pay come off that trip's margin. It never changes the price share or
// the driver pay set on a dispatch; on a trip sheet the odometer still decides how many empty miles there are.
import { kmToMiles } from './units'

/** A truck idle longer than this has probably been somewhere else since: nothing is added by itself. */
export const DEAD_MILES_MAX_DAYS = 14
/** Shorter hops (across town, same city) aren't worth a line. */
export const DEAD_MILES_MIN_MILES = 10

export interface ChainTrip {
  id: string
  /** Trip number, the last tie-breaker. */
  seq: number
  originId: string
  destinationId: string
  pickupOn: string
  deliveryOn: string | null
}

export interface DeadRun {
  dispatchId: string
  prevDispatchId: string
  fromId: string
  toId: string
}

const endOf = (t: ChainTrip) => t.deliveryOn ?? t.pickupOn
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000)

/** Driving order: pickup, delivery, trip number; trips on exactly the same days follow each other where places meet. */
export function truckOrder(trips: readonly ChainTrip[]): ChainTrip[] {
  const left = [...trips].sort((a, b) => a.pickupOn.localeCompare(b.pickupOn) || endOf(a).localeCompare(endOf(b)) || a.seq - b.seq)
  const out: ChainTrip[] = []
  while (left.length) {
    const first = left[0]!
    const same = left.filter((t) => t.pickupOn === first.pickupOn && endOf(t) === endOf(first))
    const at = out[out.length - 1]?.destinationId
    const next = same.find((t) => t.originId === at) ?? same.find((t) => !same.some((o) => o !== t && o.destinationId === t.originId)) ?? first
    out.push(next)
    left.splice(left.indexOf(next), 1)
  }
  return out
}

/** The dead runs of one truck, before any routing: one per trip that starts away from where the truck was left. */
export function deadRuns(trips: readonly ChainTrip[]): DeadRun[] {
  const out: DeadRun[] = []
  let prev: ChainTrip | null = null
  for (const t of truckOrder(trips)) {
    if (prev && prev.destinationId !== t.originId) {
      const idle = daysBetween(endOf(prev), t.pickupOn)
      // Negative: the dates overlap, so where the truck really was can't be known.
      if (idle >= 0 && idle <= DEAD_MILES_MAX_DAYS) out.push({ dispatchId: t.id, prevDispatchId: prev.id, fromId: prev.destinationId, toId: t.originId })
    }
    // The truck was last left where the trip that ended latest ended.
    if (!prev || endOf(t) >= endOf(prev)) prev = t
  }
  return out
}

export const deadMilesOf = (km: number) => Math.round(kmToMiles(km))
export const worthShowing = (km: number) => kmToMiles(km) >= DEAD_MILES_MIN_MILES

/** Estimated cost, CAD: fuel at the fleet estimate, driver pay at the driver's normal per-mile rate. Null = not known. */
export function deadMilesCost(km: number, fuelPerKmMinor: number | null, driverRateMinor: number | null): { fuelCadMinor: number | null; driverPayCadMinor: number | null } {
  return {
    fuelCadMinor: fuelPerKmMinor == null ? null : Math.round(km * fuelPerKmMinor),
    driverPayCadMinor: driverRateMinor == null ? null : deadMilesOf(km) * driverRateMinor,
  }
}

export interface EmptyRun {
  from: string
  to: string
  miles: number
}

/** The planned runs behind an envelope's empty miles, never more than the odometer shows; the rest is other empty miles.
 * With under half of a run's miles left, the truck didn't drive it on this envelope (it was on the one before): left out. */
export function explainEmpty<T extends EmptyRun>(emptyMiles: number, planned: readonly T[]): { runs: T[]; otherMiles: number } {
  let left = Math.max(0, emptyMiles)
  const runs: T[] = []
  for (const r of planned) {
    const miles = Math.min(left, r.miles)
    if (miles <= 0 || miles * 2 < r.miles) continue
    runs.push({ ...r, miles })
    left -= miles
  }
  return { runs, otherMiles: left }
}
