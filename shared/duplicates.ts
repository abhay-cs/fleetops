// The same paper sent twice. An identical photo is caught by its hash at capture; a new photo of the same paper is
// caught here, from what was read. Pure, shared by the SPA mock and the Worker.

export interface TripKey {
  id: string
  tripNumbers: string[]
  /** Truck number as resolved (or as written). */
  unit: string | null
  startDate: string | null
  endDate: string | null
  odometerStartKm: number | null
}

export interface WorkOrderKey {
  id: string
  unit: string | null
  date: string | null
  /** Task / repair text lines. */
  lines: string[]
}

export interface DuplicateMatch {
  id: string
  reason: string
}

const overlaps = (a1: string | null, a2: string | null, b1: string | null, b2: string | null) => {
  if (!a1 || !b1) return false
  return a1 <= (b2 ?? b1) && b1 <= (a2 ?? a1)
}

/** Envelopes that are probably this one: a shared trip number with the same truck and overlapping dates, or the same
 * truck starting at the same odometer. Different trucks are never duplicates (a truck swap is its own envelope). */
export function tripDuplicates(t: TripKey, others: TripKey[]): DuplicateMatch[] {
  const mine = new Set(t.tripNumbers.map((n) => n.trim()).filter(Boolean))
  const out: DuplicateMatch[] = []
  for (const o of others) {
    if (o.id === t.id) continue
    const sameUnit = !t.unit || !o.unit || t.unit === o.unit
    if (!sameUnit) continue
    const shared = o.tripNumbers.filter((n) => mine.has(n.trim()))
    if (shared.length && overlaps(t.startDate, t.endDate, o.startDate, o.endDate)) {
      out.push({ id: o.id, reason: `same trip number${shared.length > 1 ? 's' : ''} ${shared.join(', ')}${t.unit ? `, truck ${t.unit}` : ''}, overlapping dates` })
      continue
    }
    if (t.unit && t.odometerStartKm != null && o.odometerStartKm === t.odometerStartKm && t.startDate === o.startDate)
      out.push({ id: o.id, reason: `same truck ${t.unit}, same start date and odometer` })
  }
  return out
}

const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2))

/** Word overlap (Jaccard) between two sets of task lines. */
export function textSimilarity(a: string[], b: string[]): number {
  const x = words(a.join(' '))
  const y = words(b.join(' '))
  if (!x.size || !y.size) return 0
  let inter = 0
  for (const w of x) if (y.has(w)) inter++
  return inter / (x.size + y.size - inter)
}

/** Work orders that are probably this one: same unit, same date, and mostly the same work written down. */
export function workOrderDuplicates(w: WorkOrderKey, others: WorkOrderKey[]): DuplicateMatch[] {
  if (!w.unit || !w.date) return []
  return others
    .filter((o) => o.id !== w.id && o.unit === w.unit && o.date === w.date && textSimilarity(w.lines, o.lines) >= 0.6)
    .map((o) => ({ id: o.id, reason: `same unit ${w.unit}, same date, same work` }))
}
