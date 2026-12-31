// First lookup for a picked address's map pin: Geocodio (US + Canada). It reads government address points (Province of
// Manitoba, City of Winnipeg…), so it places business parks and rural yards that OpenStreetMap misses (10 Hillcrest Rd,
// Centreport). Its terms let us keep results and show them on any map (Terms §8.4). Self-serve plan: hosted in Europe,
// queries logged 45 days, 2,500 free lookups a day. Off until GEOCODIO_API_KEY is set; any failure falls back to Photon.
import { sameStreet, sameTown } from '../../shared/match'
import { haversineKm } from '../../shared/routing'
import type { AddressPrecision, ResolvedAddress } from '../../shared/types'

const GEOCODE = 'https://api.geocod.io/v1.9/geocode'
const TIMEOUT_MS = 5_000
/** Geocodio's own 0–1 confidence; below this the match is a guess. */
export const MIN_ACCURACY = 0.8

/** Geocodio match kinds we keep, and how precise each pin is. Town / county / state matches are left to OpenStreetMap. */
const PRECISION: Record<string, AddressPrecision> = {
  rooftop: 'address',
  point: 'address',
  range_interpolation: 'address',
  nearest_rooftop_match: 'address',
  street_center: 'street',
  intersection: 'street',
}

interface GeocodioResult {
  address_components?: { formatted_street?: string; city?: string; state?: string; country?: string }
  location?: { lat?: number; lng?: number }
  accuracy?: number
  accuracy_type?: string
}

/** OpenStreetMap location of a town (Google's), to check a pin Geocodio files under another town name. */
export type TownPoint = (town: string, region: string | null) => Promise<{ lat: number; lon: number } | null>
/** Same street, other town name (Google "Rosser", Geocodio "Centreport"): kept only this close to Google's town. */
export const OTHER_TOWN_MAX_KM = 25

type Parsed = { address: string; city: string | null; area?: string | null; region: string | null; country: 'CA' | 'US' | null }

/**
 * Pin for Google's address text, or null when Geocodio has no confident house/street match on the same street, in the
 * same town, province or state and country, or is off, down, slow or over its limit. Geocodio swaps in a look-alike
 * when it doesn't know a road ("Manitoba 23, Saint Malo" → "Manitoba St, Sandilands"; "Quebec Route 108, Lingwick" →
 * Compton), and border logic depends on the right side, so a pin that names another street or town is refused.
 */
export async function geocodioPin(
  text: string,
  parsed: Parsed,
  placeId: string | null,
  opts: { key: string; fetch?: typeof fetch; townPoint?: TownPoint },
): Promise<ResolvedAddress | null> {
  if (!opts.key) return null
  const doFetch = opts.fetch ?? fetch
  const params = new URLSearchParams({ q: text, limit: '1', api_key: opts.key })
  if (parsed.country) params.set('country', parsed.country === 'US' ? 'USA' : 'Canada')
  let res: Response
  try {
    res = await doFetch(`${GEOCODE}?${params}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (err) {
    log({ error: err instanceof Error ? err.name : 'fetch' })
    return null
  }
  if (!res.ok) {
    log({ status: res.status })
    return null
  }
  const body = (await res.json().catch(() => null)) as { results?: GeocodioResult[] } | null
  const r = body?.results?.[0]
  if (!r) return null
  const precision = PRECISION[r.accuracy_type ?? '']
  const lat = r.location?.lat
  const lon = r.location?.lng
  const comps = r.address_components ?? {}
  const country = comps.country?.toUpperCase()
  const region = comps.state?.toUpperCase() ?? null
  if (!precision || (r.accuracy ?? 0) < MIN_ACCURACY || typeof lat !== 'number' || typeof lon !== 'number') return null
  if (country !== 'CA' && country !== 'US') return null
  if (parsed.country && country !== parsed.country) return null
  if (parsed.region && region !== parsed.region) return null
  if (!sameStreet(parsed.address.split(',')[0], comps.formatted_street)) return null
  if (parsed.city && !sameTown(parsed.city, comps.city)) {
    // Rural municipalities and business parks get different names (Rosser / Centreport, Portage la Prairie / Dakota
    // Tipi). A look-alike street in a far town is refused; no way to check (lookup down) also refuses.
    const town = opts.townPoint ? await opts.townPoint(parsed.city, parsed.region).catch(() => null) : null
    if (!town || haversineKm(town, { lat, lon }) > OTHER_TOWN_MAX_KM) return null
  }
  const city = parsed.city || comps.city || parsed.area || ''
  if (!city) return null
  return { address: parsed.address, city, region: parsed.region ?? region ?? '', country, lat, lon, placeId, precision, source: 'geocodio' }
}

/** Status only: never the address or the key (it is in the URL). */
function log(detail: Record<string, unknown>) {
  console.error(JSON.stringify({ route: 'places/geocodio', ...detail }))
}
