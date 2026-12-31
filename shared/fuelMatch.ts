// Which trip a fuel purchase belongs to, and which of the envelope's fuel lines it is. Pure.
//  - A purchase belongs to a trip when it was bought on the trip's truck (diesel, DEF) or on a trailer that is on the trip's
//    stops (the reefer card), on a day inside the trip's dates. A day that falls inside two trips of the same unit is
//    ambiguous: it stays unattached for a person to place, never guessed.
//  - Each attached purchase is then matched to a paper fuel line of the same kind, on the same day (a day either side),
//    with the same litres (a few litres or 5% off, since pumps and handwriting differ).
//  - Two identical purchases (same station, litres and amount) within the hour are a duplicate: the second one is left
//    out of the cost.
import { toLitres, type VolumeUnit } from './units'

export type PurchaseKind = 'diesel' | 'def' | 'gasoline' | 'other'
export type AttachCheck = 'matched' | 'no_trip_line' | 'duplicate' | 'far_from_truck'

export interface AttachTrip {
  id: string
  unitId: string | null
  /** Trailers named on the stops. */
  trailerIds: string[]
  startDate: string
  endDate: string
  lines: { id: string; kind: 'diesel' | 'reefer' | 'def'; date: string; qty: number; qtyUnit: VolumeUnit }[]
}

export interface AttachPurchase {
  id: string
  unitId: string | null
  unitKind: 'truck' | 'trailer' | null
  localDate: string
  /** UTC ISO. */
  at: string
  kind: PurchaseKind
  litres: number
  netMinor: number
  station: string
  /** Where it is attached now. */
  tripId: string | null
  checkStatus: string | null
}

export interface AttachResult {
  purchaseId: string
  tripId: string | null
  lineId: string | null
  check: AttachCheck | null
}

const DAY_MS = 86_400_000
const dayDiff = (a: string, b: string) => Math.abs(Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / DAY_MS
export const LITRE_TOLERANCE = (litres: number) => Math.max(3, litres * 0.05)

/** Purchases that can belong on a trip: diesel and DEF bought on a known unit. Gasoline and anything else never does. */
export const attachable = (p: AttachPurchase) => !!p.unitId && (p.kind === 'diesel' || p.kind === 'def')

/** Everything a trip's purchases need written back. Only purchases whose answer changed need an UPDATE. */
export function planFuelAttach(trips: readonly AttachTrip[], purchases: readonly AttachPurchase[]): AttachResult[] {
  const byTrip = new Map<string, AttachPurchase[]>()
  const out = new Map<string, AttachResult>()

  for (const p of purchases) {
    if (!attachable(p)) continue
    const holds = trips.filter((t) => p.localDate >= t.startDate && p.localDate <= t.endDate && (t.unitId === p.unitId || t.trailerIds.includes(p.unitId!)))
    const home = holds.length === 1 ? holds[0]! : null
    out.set(p.id, { purchaseId: p.id, tripId: home?.id ?? null, lineId: null, check: null })
    if (home) (byTrip.get(home.id) ?? byTrip.set(home.id, []).get(home.id)!).push(p)
  }

  for (const t of trips) {
    const mine = (byTrip.get(t.id) ?? []).sort((a, b) => a.at.localeCompare(b.at))
    const used = new Set<string>()
    const seen: AttachPurchase[] = []
    for (const p of mine) {
      const res = out.get(p.id)!
      const twin = seen.find((q) => q.station === p.station && q.litres === p.litres && q.netMinor === p.netMinor && Math.abs(Date.parse(p.at) - Date.parse(q.at)) <= 3_600_000)
      if (twin) {
        res.check = 'duplicate'
        continue
      }
      seen.push(p)
      const kind = p.kind === 'def' ? 'def' : p.unitKind === 'trailer' ? 'reefer' : 'diesel'
      let best: { id: string; diff: number } | null = null
      for (const line of t.lines) {
        if (line.kind !== kind || used.has(line.id) || dayDiff(line.date, p.localDate) > 1) continue
        const diff = Math.abs(toLitres(line.qty, line.qtyUnit) - p.litres)
        if (diff <= LITRE_TOLERANCE(p.litres) && (!best || diff < best.diff)) best = { id: line.id, diff }
      }
      if (best) used.add(best.id)
      res.lineId = best?.id ?? null
      res.check = best ? 'matched' : 'no_trip_line'
    }
  }

  // A Samsara 'far_from_truck' result stays while the purchase stays on a trip: this planner does not re-judge location.
  return [...out.values()].map((r) => {
    const was = purchases.find((p) => p.id === r.purchaseId)!
    return was.checkStatus === 'far_from_truck' && r.tripId && r.check !== 'duplicate' ? { ...r, check: 'far_from_truck' as const } : r
  })
}
