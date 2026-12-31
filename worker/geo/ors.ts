// OpenRouteService (HeiGIT, OpenStreetMap data): real truck routes for dispatch distance and the route line, and a
// backup address lookup for map pins. Free plan: 2,000 routes/day; each lane is routed once and cached (route_cache).
// Only coordinates (and, for the pin backup, the picked address text) are sent.
import type { AddressPrecision, ResolvedAddress } from '../../shared/types'
import { sameTown } from '../../shared/match'
import type { RouteProvider } from '../../shared/routing'
import { simplify } from '../samsara/geo'

const DIRECTIONS = 'https://api.heigit.org/openrouteservice/v2/directions/driving-hgv/geojson'
const GEOCODE = 'https://api.heigit.org/pelias/v1/search'
const TIMEOUT_MS = 10_000
/** Route line kept for the map: Douglas-Peucker at this tolerance keeps the highway shape in a few hundred points. */
const LINE_TOLERANCE_M = 150

export const ORS_ROUTE_PROVIDER = 'OpenRouteService truck route'
/** Lanes with both ends in Canada: routed without crossing the border, so the line never dips into the US. */
export const ORS_DOMESTIC_ROUTE_PROVIDER = 'OpenRouteService truck route (Canada only)'

/** True for a real truck route (either label), false for the estimate. */
export const isOrsProvider = (provider: string) => provider === ORS_ROUTE_PROVIDER || provider === ORS_DOMESTIC_ROUTE_PROVIDER

export class OrsError extends Error {}

interface DirectionsResponse {
  features?: { properties: { summary: { distance?: number; duration?: number } }; geometry: { coordinates: [number, number][] } }[]
  error?: { code?: number; message?: string } | string
}

/**
 * Truck (heavy goods vehicle) route through the points in order: origin, the border crossing if any, destination.
 * `radiuses: -1` lets a pin snap to the nearest road however far (a city-centre pin can sit in a park).
 */
export function orsRouteProvider(opts: { key: string; fetch?: typeof fetch }): RouteProvider {
  const doFetch = opts.fetch ?? fetch
  return {
    name: ORS_ROUTE_PROVIDER,
    async route(points, routeOpts) {
      let res: Response
      try {
        res = await doFetch(DIRECTIONS, {
          method: 'POST',
          headers: { Authorization: opts.key, 'Content-Type': 'application/json', Accept: 'application/geo+json' },
          body: JSON.stringify({
            coordinates: points.map((p) => [p.lon, p.lat]),
            radiuses: points.map(() => -1),
            instructions: false,
            // Canada's only land border is the US one, so "all" keeps a Canada-to-Canada route at home.
            ...(routeOpts?.avoidBorders ? { options: { avoid_borders: 'all' } } : {}),
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
      } catch (err) {
        throw new OrsError(`Truck routing didn’t answer (${err instanceof Error ? err.name : 'network error'})`)
      }
      const body = (await res.json().catch(() => ({}))) as DirectionsResponse
      const f = body.features?.[0]
      const meters = f?.properties.summary.distance
      if (!res.ok || !f || meters == null) {
        const msg = typeof body.error === 'string' ? body.error : body.error?.message
        throw new OrsError(`Truck routing failed (${res.status}${msg ? `: ${msg}` : ''})`)
      }
      const line = simplify(
        f.geometry.coordinates.map(([lon, lat]) => ({ t: '', lat, lon })),
        LINE_TOLERANCE_M,
      ).map((p) => [Math.round(p.lon * 1e5) / 1e5, Math.round(p.lat * 1e5) / 1e5] as [number, number])
      const seconds = f.properties.summary.duration
      return {
        km: Math.round(meters / 1000),
        minutes: seconds == null ? null : Math.round(seconds / 60),
        line,
        ...(routeOpts?.avoidBorders ? { provider: ORS_DOMESTIC_ROUTE_PROVIDER } : {}),
      }
    },
  }
}

interface GeocodeFeature {
  geometry: { coordinates: [number, number] }
  properties: { layer?: string; locality?: string; region_a?: string; country_a?: string; housenumber?: string; street?: string }
}

const PRECISION: Record<string, AddressPrecision> = { address: 'address', street: 'street' }
const COUNTRY: Record<string, 'CA' | 'US'> = { CAN: 'CA', USA: 'US' }

/**
 * Backup pin lookup (used when Photon is down or slow). Takes the first North American result in the expected town;
 * ORS often knows only the town for small-city street addresses, so the precision says how exact the pin is.
 */
export async function orsGeocode(
  text: string,
  parsed: { address: string; city: string | null; area?: string | null; region: string | null; country: 'CA' | 'US' | null },
  placeId: string | null,
  opts: { key: string; fetch?: typeof fetch },
): Promise<ResolvedAddress | null> {
  const doFetch = opts.fetch ?? fetch
  let res: Response
  try {
    res = await doFetch(`${GEOCODE}?${new URLSearchParams({ text: parsed.address || text, 'boundary.country': 'CA,US', size: '5' })}`, {
      headers: { Authorization: opts.key },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    return null
  }
  if (!res.ok) return null
  const body = (await res.json().catch(() => ({}))) as { features?: GeocodeFeature[] }
  const hit = (body.features ?? []).find((f) => {
    const cc = COUNTRY[f.properties.country_a ?? '']
    if (!cc || (parsed.country && cc !== parsed.country)) return false
    return !parsed.city || sameTown(f.properties.locality, parsed.city)
  })
  if (!hit) return null
  const p = hit.properties
  // Same city fallback as Photon: county-only Google text must still save (POST /locations needs a city).
  const city = parsed.city || p.locality || parsed.area || ''
  if (!city) return null
  return {
    address: parsed.address,
    city,
    region: parsed.region ?? p.region_a ?? '',
    country: COUNTRY[p.country_a ?? ''] ?? parsed.country ?? 'CA',
    lat: hit.geometry.coordinates[1],
    lon: hit.geometry.coordinates[0],
    placeId,
    precision: PRECISION[p.layer ?? ''] ?? 'city',
    source: 'ors',
  }
}
