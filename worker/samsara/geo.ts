// Route shaping in code: Douglas-Peucker simplification and stop detection. Nothing here is stored.
import { haversineM } from './convert'

export interface Point {
  t: string
  lat: number
  lon: number
  speedKph?: number
}

/** Perpendicular distance (metres, equirectangular approximation, fine at route scale). */
function perpendicularM(p: Point, a: Point, b: Point): number {
  const mPerDegLat = 111_320
  const mPerDegLon = 111_320 * Math.cos((a.lat * Math.PI) / 180)
  const ax = a.lon * mPerDegLon
  const ay = a.lat * mPerDegLat
  const bx = b.lon * mPerDegLon - ax
  const by = b.lat * mPerDegLat - ay
  const px = p.lon * mPerDegLon - ax
  const py = p.lat * mPerDegLat - ay
  const len2 = bx * bx + by * by
  if (len2 === 0) return Math.hypot(px, py)
  const u = Math.max(0, Math.min(1, (px * bx + py * by) / len2))
  return Math.hypot(px - u * bx, py - u * by)
}

/** Iterative Douglas-Peucker; keeps first and last points. */
export function simplify(points: Point[], toleranceM = 40): Point[] {
  if (points.length <= 2) return points.slice()
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length) {
    const [s, e] = stack.pop()!
    let maxD = 0
    let idx = -1
    for (let i = s + 1; i < e; i++) {
      const d = perpendicularM(points[i]!, points[s]!, points[e]!)
      if (d > maxD) {
        maxD = d
        idx = i
      }
    }
    if (idx >= 0 && maxD > toleranceM) {
      keep[idx] = 1
      stack.push([s, idx], [idx, e])
    }
  }
  return points.filter((_, i) => keep[i])
}

export interface Stop {
  lat: number
  lon: number
  start: string
  end: string
  minutes: number
}

/** Stops: consecutive points staying within `radiusM` for at least `minMinutes`. */
export function detectStops(points: Point[], minMinutes = 10, radiusM = 150): Stop[] {
  const stops: Stop[] = []
  let i = 0
  while (i < points.length) {
    let j = i
    while (j + 1 < points.length && haversineM({ lat: points[i]!.lat, lon: points[i]!.lon }, { lat: points[j + 1]!.lat, lon: points[j + 1]!.lon }) <= radiusM) j++
    const minutes = (Date.parse(points[j]!.t) - Date.parse(points[i]!.t)) / 60_000
    if (j > i && minutes >= minMinutes) {
      stops.push({ lat: points[i]!.lat, lon: points[i]!.lon, start: points[i]!.t, end: points[j]!.t, minutes: Math.round(minutes) })
      i = j + 1
    } else i++
  }
  return stops
}
