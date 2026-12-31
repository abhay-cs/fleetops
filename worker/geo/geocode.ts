// The map pin for a picked address. Google's coordinates can't be kept or shown on our map (see places.ts), so the
// address text the dispatcher picked is looked up on OpenStreetMap data with Photon, whose results we may keep.
// One request per new place, well inside Photon's public fair-use terms; swap for a self-hosted Photon (or another
// geocoder) by changing this file only.
import { REGIONS, sameTown, townKey } from '../../shared/match'
import type { AddressPrecision, ResolvedAddress, TownOption } from '../../shared/types'
import { haversineKm } from '../../shared/routing'
import { orsGeocode } from './ors'
import { geocodioPin } from './geocodio'

/**
 * `not_found`: the lookup worked but has no place for this address (the person can pin it at a nearby town instead).
 * `unavailable`: the map lookup is down, slow or refused; trying again later is the answer.
 */
export class GeocodeError extends Error {
  constructor(
    message: string,
    readonly kind: 'not_found' | 'unavailable' = 'unavailable',
  ) {
    super(message)
  }
}

const PHOTON = 'https://photon.komoot.io/api/'
const PHOTON_REVERSE = 'https://photon.komoot.io/reverse'
/** Photon is a free public service with no speed guarantee: stop waiting after this and tell the person. */
const TIMEOUT_MS = 8_000

interface PhotonFeature {
  geometry: { coordinates: [number, number] }
  properties: { osm_value?: string; type?: string; countrycode?: string; state?: string; city?: string; name?: string; county?: string; locality?: string; district?: string }
}

const regionCode = (s: string | undefined) => {
  if (!s) return null
  const t = s.trim().toUpperCase()
  return REGIONS.find((r) => r.keys.some((k) => k.toUpperCase() === t))?.value ?? null
}

export type SplitAddress = {
  address: string
  city: string | null
  /** County / township Google put in the address when there is no town (e.g. "Red Deer County"). */
  area: string | null
  region: string | null
  country: 'CA' | 'US' | null
}

/**
 * "4100 Main Ave, Fargo, ND, USA" → address without the country, city "Fargo", region "ND", country "US".
 * Google's text always ends "…, City, Region[ Postcode], Country".
 */
export function splitAddress(text: string): SplitAddress {
  const parts = text.split(',').map((p) => p.trim()).filter(Boolean)
  const last = parts[parts.length - 1]?.toUpperCase() ?? ''
  const country = last === 'USA' || last === 'US' || last === 'UNITED STATES' ? 'US' : last === 'CANADA' || last === 'CA' ? 'CA' : null
  if (country) parts.pop()
  const regionPart = parts.length >= 2 ? parts[parts.length - 1]! : ''
  const region = regionCode(regionPart.split(/\s+/)[0])
  // The town is the part before the region, skipping the township / county Google sometimes adds
  // ("…, Liberal, Fargo Township, KS" is in Liberal). Never fall back onto the street part (index 0).
  let city: string | null = null
  let area: string | null = null
  if (region) {
    for (let i = parts.length - 2; i >= 1; i--) {
      if (ADMIN_AREA.test(parts[i]!)) {
        area ??= parts[i]!
        continue
      }
      city = parts[i]!
      break
    }
    if (!city && parts.length === 2) city = parts[0]! // just "Fargo, ND"
  }
  return { address: parts.join(', '), city, area, region, country }
}

/** Segments that name a township, county or rural municipality rather than the town itself. */
const ADMIN_AREA = /\b(township|county|parish|borough|census area|rural municipality|municipality of|r\.?m\.? of)\b/i

const PRECISION: Record<string, AddressPrecision> = { house: 'address', street: 'street' }

/**
 * A non-empty city for saving the place. Google county-only addresses (Example / Red Deer County) leave
 * `parsed.city` blank; OpenStreetMap often has a locality instead. Empty city fails POST /locations.
 */
export function resolveCity(
  parsed: Pick<SplitAddress, 'city' | 'area'>,
  fromProvider: { city?: string | null; locality?: string | null; district?: string | null; county?: string | null; name?: string | null },
): string {
  return (
    parsed.city ||
    fromProvider.city ||
    fromProvider.locality ||
    fromProvider.district ||
    parsed.area ||
    fromProvider.county ||
    fromProvider.name ||
    ''
  )
}

/**
 * Pin for a picked address: Geocodio first when GEOCODIO_API_KEY is set (government address points: best for business
 * parks and rural yards), then Photon, then OpenRouteService's geocoder as a backup when Photon is down, slow or finds
 * nothing (only when ORS_API_KEY is set).
 */
export async function geocodeAddress(text: string, placeId: string | null, opts: { fetch?: typeof fetch; orsKey?: string; geocodioKey?: string } = {}): Promise<ResolvedAddress> {
  if (opts.geocodioKey) {
    const exact = await geocodioPin(text, splitAddress(text), placeId, { key: opts.geocodioKey, fetch: opts.fetch, townPoint: osmTownPoint(opts.fetch) })
    if (exact) return exact
  }
  try {
    return await photonPin(text, placeId, opts.fetch ?? fetch)
  } catch (err) {
    if (!(err instanceof GeocodeError) || !opts.orsKey) throw err
    const backup = await orsGeocode(text, splitAddress(text), placeId, { key: opts.orsKey, fetch: opts.fetch })
    if (backup) return backup
    throw err
  }
}

async function photonPin(text: string, placeId: string | null, doFetch: typeof fetch): Promise<ResolvedAddress> {
  const parsed = splitAddress(text)
  const lookup = async (q: string): Promise<PhotonFeature | null> => {
    let res: Response
    try {
      res = await doFetch(`${PHOTON}?${new URLSearchParams({ q, limit: '3', lang: 'en' })}`, {
        headers: { 'User-Agent': 'FleetOps/1.0 (dispatch address pins)' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) throw new GeocodeError('The map lookup is taking too long right now. Pick the address again in a moment.')
      throw new GeocodeError('The map lookup couldn’t be reached. Pick the address again in a moment.')
    }
    if (!res.ok) throw new GeocodeError(`Address lookup failed (${res.status})`)
    const body = (await res.json()) as { features?: PhotonFeature[] }
    // Only North American results in the town Google gave: a pin in the wrong town (the same street number exists in
    // many places) is worse than a city-centre pin, so a building or street match must be in that town too.
    return (
      (body.features ?? []).find((f) => {
        const p = f.properties
        const cc = p.countrycode?.toUpperCase()
        if (cc !== 'CA' && cc !== 'US') return false
        if (parsed.country && cc !== parsed.country) return false
        if (!parsed.city) return true
        const inTown = sameTown(p.city, parsed.city) || sameTown(p.locality, parsed.city) || sameTown(p.district, parsed.city)
        return p.type === 'house' || p.type === 'street' ? inTown : inTown || sameTown(p.name, parsed.city)
      }) ?? null
    )
  }

  let hit = await lookup(parsed.address)
  let precision: AddressPrecision = hit ? PRECISION[hit.properties.type ?? ''] ?? 'city' : 'city'
  // No street hit: pin at the town, or at the county Google gave when there is no town (rural / industrial).
  if (!hit && (parsed.city || parsed.area)) {
    hit = await lookup(`${parsed.city ?? parsed.area}, ${parsed.region ?? ''}`)
    precision = 'city'
  }
  if (!hit) throw new GeocodeError('Couldn’t find that address on the map.', 'not_found')

  const p = hit.properties
  const city = resolveCity(parsed, p)
  // Never return an empty city: POST /locations requires one, and the UI would look like the pin failed.
  if (!city) throw new GeocodeError('Couldn’t find that address on the map.', 'not_found')
  const country = (p.countrycode?.toUpperCase() as 'CA' | 'US' | undefined) ?? parsed.country ?? 'CA'
  return {
    address: parsed.address,
    city,
    region: parsed.region ?? regionCode(p.state) ?? '',
    country,
    lat: hit.geometry.coordinates[1],
    lon: hit.geometry.coordinates[0],
    placeId,
    precision,
    source: 'photon',
  }
}

/** OpenStreetMap location of a named town in a province/state (null when OSM has no town by that name there). */
export const osmTownPoint =
  (doFetch?: typeof fetch) =>
  async (town: string, region: string | null): Promise<{ lat: number; lon: number } | null> => {
    const towns = await searchTowns(town, region, { fetch: doFetch })
    return towns.find((t) => sameTown(t.name, town) && (!region || t.region === region)) ?? null
  }

/** Pin for a picked town ("Fargo, ND, USA"): the town itself on OpenStreetMap, never a street or business of that name. */
export async function geocodeTown(text: string, placeId: string | null, opts: { fetch?: typeof fetch } = {}): Promise<ResolvedAddress> {
  const { address, region, country } = splitAddress(text)
  const name = address.split(',')[0]!.trim()
  const town = (await searchTowns(name, region, opts)).find((t) => sameTown(t.name, name) && (!region || t.region === region) && (!country || t.country === country))
  if (!town) throw new GeocodeError('Couldn’t find that town on the map.', 'not_found')
  return { address, city: name, region: region ?? town.region, country: town.country, lat: town.lat, lon: town.lon, placeId, precision: 'city', source: 'photon' }
}

/** Settlement kinds a dispatcher would pin a rural address at (not farmyards, industrial parks or parks). */
const SETTLEMENT = new Set(['city', 'town', 'village', 'hamlet', 'suburb', 'neighbourhood', 'quarter', 'locality', 'isolated_dwelling'])
/** Canada and the US, for Photon's bbox (minLon, minLat, maxLon, maxLat). */
const NORTH_AMERICA = '-170,24,-50,72'

/**
 * Towns for "pin it at a nearby town" when an address can't be placed. The province or state Google gave is added to
 * the search and its towns come first. OpenStreetMap results only, so the pin may be kept and shown on our map.
 */
export async function searchTowns(q: string, region: string | null, opts: { fetch?: typeof fetch } = {}): Promise<TownOption[]> {
  const doFetch = opts.fetch ?? fetch
  const regionName = region ? REGIONS.find((r) => r.value === region)?.keys[1] : undefined
  const params = new URLSearchParams({ q: regionName ? `${q}, ${regionName}` : q, limit: '15', lang: 'en', bbox: NORTH_AMERICA })
  for (const layer of ['city', 'locality', 'district']) params.append('layer', layer)
  let res: Response
  try {
    res = await doFetch(`${PHOTON}?${params}`, { headers: { 'User-Agent': 'FleetOps/1.0 (dispatch address pins)' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    throw new GeocodeError('The town search isn’t answering right now. Try again in a moment.')
  }
  if (!res.ok) throw new GeocodeError(`Town search failed (${res.status})`)
  const body = (await res.json()) as { features?: PhotonFeature[] }
  const seen = new Set<string>()
  const towns: TownOption[] = []
  for (const f of body.features ?? []) {
    const p = f.properties
    const cc = p.countrycode?.toUpperCase()
    if ((cc !== 'CA' && cc !== 'US') || !p.name || (p.osm_value && !SETTLEMENT.has(p.osm_value)) || ADMIN_AREA.test(p.name)) continue
    const town: TownOption = {
      name: p.name,
      region: regionCode(p.state) ?? '',
      country: cc,
      area: p.county ?? null,
      lat: f.geometry.coordinates[1],
      lon: f.geometry.coordinates[0],
    }
    const key = `${townKey(town.name)}|${town.region}`
    if (seen.has(key)) continue
    seen.add(key)
    towns.push(town)
  }
  // The province Google gave first; otherwise Photon's order.
  return towns.sort((a, b) => Number(b.region === region) - Number(a.region === region)).slice(0, 6)
}

/** Kinds of place a dispatcher recognises; hamlets and colonies are listed but never picked for them. */
const TOWN_KINDS = new Set(['city', 'town', 'village'])
/** Look this far around the address for towns; pin automatically only at a town this close. */
const NEARBY_RADIUS_KM = 50
const AUTO_PIN_KM = 30

export type NearbyTowns = {
  /** Same province/state and country as the address, nearest first. */
  towns: TownOption[]
  /** The nearest city, town or village within AUTO_PIN_KM: pin there without asking. */
  auto: TownOption | null
}

/**
 * Towns near a point, from OpenStreetMap (Photon reverse). Used when an address Google found can't be placed: the
 * point is Google's location for it, used only for this lookup and never returned, kept or shown. Every town returned
 * carries its own OpenStreetMap coordinates. Only towns in the address's own province/state and country, so a border
 * address is never pinned across the border. Any failure gives no towns (the person then picks one by hand).
 */
export async function nearbyTowns(
  point: { lat: number; lon: number },
  where: { region: string | null; country: 'CA' | 'US' | null },
  opts: { fetch?: typeof fetch } = {},
): Promise<NearbyTowns> {
  const doFetch = opts.fetch ?? fetch
  const params = new URLSearchParams({ lat: String(point.lat), lon: String(point.lon), radius: String(NEARBY_RADIUS_KM), limit: '20', lang: 'en' })
  for (const kind of ['city', 'town', 'village', 'hamlet']) params.append('osm_tag', `place:${kind}`)
  let features: PhotonFeature[]
  try {
    const res = await doFetch(`${PHOTON_REVERSE}?${params}`, { headers: { 'User-Agent': 'FleetOps/1.0 (dispatch address pins)' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!res.ok) return { towns: [], auto: null }
    features = ((await res.json()) as { features?: PhotonFeature[] }).features ?? []
  } catch {
    return { towns: [], auto: null }
  }
  const seen = new Set<string>()
  const found: { town: TownOption; km: number; kind: string }[] = []
  for (const f of features) {
    const p = f.properties
    const cc = p.countrycode?.toUpperCase()
    if ((cc !== 'CA' && cc !== 'US') || !p.name || ADMIN_AREA.test(p.name)) continue
    if (where.country && cc !== where.country) continue
    const region = regionCode(p.state) ?? ''
    if (where.region && region !== where.region) continue
    const town: TownOption = { name: p.name, region, country: cc, area: p.county ?? null, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] }
    const key = `${townKey(town.name)}|${town.region}`
    if (seen.has(key)) continue
    seen.add(key)
    found.push({ town, km: haversineKm(point, town), kind: p.osm_value ?? '' })
  }
  found.sort((a, b) => a.km - b.km)
  const auto = found.find((x) => TOWN_KINDS.has(x.kind) && x.km <= AUTO_PIN_KM)?.town ?? null
  return { towns: found.slice(0, 6).map((x) => x.town), auto }
}
