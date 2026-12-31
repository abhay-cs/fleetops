// Pin for a fuel station address, looked up once and kept (fuel_stations). The "truck was far from the station" rule only uses pins
// exact to the building or street: a city-centre pin is kilometres off and would accuse honest purchases.
import { geocodeAddress } from '../geo/geocode'

export interface StationPin {
  lat: number
  lon: number
  label: string
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')

export async function stationPin(
  db: D1Database,
  s: { station: string; city: string; region: string; country: 'CA' | 'US' },
  opts: { fetch?: typeof fetch; orsKey?: string } = {},
): Promise<StationPin | null> {
  const key = [s.station, s.city, s.region].map(norm).join('|')
  const label = `${s.station}, ${s.city}`
  const exact = (p: string) => p === 'address' || p === 'street'
  const hit = await db.prepare(`SELECT lat, lon, precision FROM fuel_stations WHERE key = ?`).bind(key).first<{ lat: number; lon: number; precision: string }>()
  if (hit) return exact(hit.precision) ? { lat: hit.lat, lon: hit.lon, label } : null
  try {
    const r = await geocodeAddress(`${s.station}, ${s.city}, ${s.region}, ${s.country === 'CA' ? 'Canada' : 'USA'}`, null, opts)
    await db
      .prepare(`INSERT OR REPLACE INTO fuel_stations (key, address, city, region, lat, lon, precision) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(key, s.station, s.city, s.region, r.lat, r.lon, r.precision ?? 'city')
      .run()
    return exact(r.precision ?? 'city') ? { lat: r.lat, lon: r.lon, label } : null
  } catch {
    return null // not cached: the next verification tries again
  }
}
