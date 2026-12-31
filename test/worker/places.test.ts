import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, expect, it, vi } from 'vitest'
import worker from '../../worker/index'
import { geocodeAddress, geocodeTown, GeocodeError, nearbyTowns, searchTowns, splitAddress } from '../../worker/geo/geocode'
import { createPlacesClient, PlacesError, searchableAddress } from '../../worker/geo/places'
import { geocodioPin } from '../../worker/geo/geocodio'
import { sameStreet, streetKey } from '../../shared/match'


const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' }, ...init })

function fakeFetch(responses: Response[]) {
  const calls: { url: string; init?: RequestInit }[] = []
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    const next = responses.shift()
    if (!next) throw new Error('no more responses')
    return next
  }) as typeof fetch
  return { f, calls }
}

const photon = (props: Record<string, string>, lon = -96.79, lat = 46.87) => ({ geometry: { coordinates: [lon, lat] }, properties: props })

/** A Geocodio result for 15 Hill Crest Rd, Centreport (as it answered on 2026-11-27), with overrides. */
const geo = (comps: Record<string, string> = {}, more: Record<string, unknown> = {}) => ({
  address_components: { formatted_street: 'Hill Crest Rd', city: 'Centreport', state: 'MB', country: 'CA', ...comps },
  location: { lat: 49.951, lng: -97.231 },
  accuracy: 0.94,
  accuracy_type: 'rooftop',
  ...more,
})

describe('Google address suggestions', () => {
  it('asks for street addresses in Canada and the US, with the key and the session', async () => {
    const { f, calls } = fakeFetch([
      json({
        suggestions: [
          { placePrediction: { placeId: 'p1', text: { text: '4100 Main Ave, Fargo, ND, USA' }, structuredFormat: { mainText: { text: '4100 Main Ave' }, secondaryText: { text: 'Fargo, ND, USA' } } } },
          { queryPrediction: { text: { text: 'main ave' } } },
        ],
      }),
    ])
    const out = await createPlacesClient({ key: 'k', fetch: f }).autocomplete('4100 main farg', 'session-123')
    expect(out).toEqual([{ placeId: 'p1', text: '4100 Main Ave, Fargo, ND, USA', main: '4100 Main Ave', secondary: 'Fargo, ND, USA', kind: 'address' }])
    const body = JSON.parse(String(calls[0]!.init!.body))
    expect(body).toMatchObject({ input: '4100 main farg', sessionToken: 'session-123', includedRegionCodes: ['ca', 'us'] })
    expect(body.includedPrimaryTypes).toContain('street_address')
    expect(body.locationBias.rectangle.low.latitude).toBeLessThan(49.9) // Winnipeg sits inside the preferred area
    expect(body.locationBias.rectangle.high.latitude).toBeGreaterThan(49.9)
    expect((calls[0]!.init!.headers as Record<string, string>)['X-Goog-Api-Key']).toBe('k')
  })

  const pred = (placeId: string, text: string, types: string[]) => ({ placePrediction: { placeId, text: { text }, types } })
  /** Answers by the types asked for, as Google does. */
  const byType = (addresses: unknown[], businesses: unknown[] | Response) => {
    const asked: string[][] = []
    const f = (async (_url: string | URL | Request, init?: RequestInit) => {
      const types = JSON.parse(String(init!.body)).includedPrimaryTypes as string[]
      asked.push(types)
      if (types.includes('establishment')) return businesses instanceof Response ? businesses : json({ suggestions: businesses })
      return json({ suggestions: addresses })
    }) as typeof fetch
    return { client: createPlacesClient({ key: 'k', fetch: f }), asked }
  }

  it('finds a business by name when no address matches', async () => {
    const { client } = byType([], [pred('b1', 'Costco Wholesale, Regent Avenue West, Winnipeg, MB, Canada', ['establishment'])])
    expect(await client.autocomplete('Costco Winnipeg', 's-12345678')).toMatchObject([{ placeId: 'b1', kind: 'business' }])
  })

  it('offers the town itself, without businesses named after it', async () => {
    const { client, asked } = byType([pred('t1', 'Fargo, ND, USA', ['locality', 'political'])], [pred('b1', 'FARGODOME, Fargo, ND, USA', ['stadium'])])
    expect(await client.autocomplete('Fargo', 's-12345678')).toMatchObject([{ placeId: 't1', kind: 'town' }])
    // A look-alike town (Centerport for "Centreport") doesn't hide them.
    expect(await client.autocomplete('Farrgo', 's-12345678')).toMatchObject([{ kind: 'town' }, { kind: 'business' }])
    expect(asked.every((t) => t.length <= 5)).toBe(true) // Google refuses more than 5 types
  })

  it('doesn’t look for businesses when a street number is typed, and survives that lookup failing', async () => {
    const street = byType([pred('a1', '1000 Inkster Boulevard, Winnipeg, MB, Canada', ['premise'])], [])
    await street.client.autocomplete('1000 Inkster', 's-12345678')
    expect(street.asked).toHaveLength(1)
    const failing = byType([pred('a2', 'Inkster Boulevard, Winnipeg, MB, Canada', ['route'])], new Response('no', { status: 500 }))
    expect(await failing.client.autocomplete('Inkster', 's-12345678')).toMatchObject([{ placeId: 'a2', kind: 'address' }])
  })

  it('full search: Canada and US results with the address to search for next', async () => {
    const { f, calls } = fakeFetch([
      json({
        places: [
          { id: 'w1', displayName: { text: 'Walmart Distribution Centre' }, formattedAddress: '100000 Range Rd 999, Balzac, AB T0A 0A0, Canada' },
          { id: 'x1', displayName: { text: 'Elsewhere' }, formattedAddress: '1 High St, London, UK' },
          { id: 'n1', displayName: { text: 'No address' } },
        ],
      }),
    ])
    expect(await createPlacesClient({ key: 'k', fetch: f }).fullSearch('Walmart DC Balzac')).toEqual([
      { placeId: 'w1', text: '100000 Range Rd 999, Balzac, AB', main: 'Walmart Distribution Centre', secondary: '100000 Range Rd 999, Balzac, AB', kind: 'business', searchFor: '100000 Range Rd 999, Balzac, AB' },
    ])
    expect(calls[0]!.url).toContain('places:searchText')
  })

  it('turns a business address into text to search with', () => {
    expect(searchableAddress('1000 Regent Ave W, Winnipeg, MB R0A 0A0, Canada')).toBe('1000 Regent Ave W, Winnipeg, MB')
    expect(searchableAddress('5855 3rd St SE, Jamestown, ND 58401, USA')).toBe('5855 3rd St SE, Jamestown, ND')
    expect(searchableAddress('X6RH+MX, Camrose, AB T4V 2M9, Canada')).toBe('Camrose, AB')
    expect(searchableAddress('Brandon, MB R7A 7M5, Canada')).toBe('Brandon, MB')
  })

  it('pins a picked town at the town, not at another place of that name', async () => {
    const { f } = fakeFetch([
      json({
        features: [
          photon({ countrycode: 'US', state: 'Oklahoma', name: 'Fargo', osm_value: 'town' }, -99.6, 36.4),
          photon({ countrycode: 'US', state: 'North Dakota', name: 'West Fargo', osm_value: 'town' }, -96.9, 46.87),
          photon({ countrycode: 'US', state: 'North Dakota', name: 'Fargo', osm_value: 'city' }),
        ],
      }),
    ])
    expect(await geocodeTown('Fargo, ND, USA', 't1', { fetch: f })).toEqual({
      address: 'Fargo, ND', city: 'Fargo', region: 'ND', country: 'US', lat: 46.87, lon: -96.79, placeId: 't1', precision: 'city', source: 'photon',
    })
    const none = fakeFetch([json({ features: [] })])
    await expect(geocodeTown('Fargo, ND, USA', 't1', { fetch: none.f })).rejects.toMatchObject({ kind: 'not_found' })
  })

  it('reports a failed call', async () => {
    const { f } = fakeFetch([new Response('denied', { status: 403 })])
    await expect(createPlacesClient({ key: 'k', fetch: f }).autocomplete('main st', 's-12345678')).rejects.toBeInstanceOf(PlacesError)
  })
})

describe('pin for a picked address', () => {
  it('splits Google’s text into address, city, region and country', () => {
    expect(splitAddress('4100 Main Ave, Fargo, ND 58103, USA')).toEqual({
      address: '4100 Main Ave, Fargo, ND 58103',
      city: 'Fargo',
      area: null,
      region: 'ND',
      country: 'US',
    })
    expect(splitAddress('1000 Logan Ave, Winnipeg, MB, Canada')).toMatchObject({ city: 'Winnipeg', region: 'MB', country: 'CA', area: null })
  })

  it('keeps the county when Google has no town (rural / industrial addresses)', () => {
    expect(splitAddress('1000 Example Drive, Red Deer County, AB, Canada')).toEqual({
      address: '1000 Example Drive, Red Deer County, AB',
      city: null,
      area: 'Red Deer County',
      region: 'AB',
      country: 'CA',
    })
    expect(splitAddress('1000 Example Dr, Red Deer County, AB T0A 0A0, Canada')).toMatchObject({
      city: null,
      area: 'Red Deer County',
      region: 'AB',
      country: 'CA',
    })
  })

  it('uses the house-level match and keeps the address as picked', async () => {
    const { f, calls } = fakeFetch([json({ features: [photon({ type: 'house', countrycode: 'US', state: 'North Dakota', city: 'Fargo' })] })])
    const r = await geocodeAddress('4100 Main Ave, Fargo, ND, USA', 'p1', { fetch: f })
    expect(r).toEqual({ address: '4100 Main Ave, Fargo, ND', city: 'Fargo', region: 'ND', country: 'US', lat: 46.87, lon: -96.79, placeId: 'p1', precision: 'address', source: 'photon' })
    expect(calls[0]!.url).toContain('photon.komoot.io')
  })

  it('ignores a match in another country or town, and falls back to the city', async () => {
    const { f } = fakeFetch([
      json({ features: [photon({ type: 'city', countrycode: 'DE', city: 'Fargo' }), photon({ type: 'city', countrycode: 'US', city: 'Moorhead' })] }),
      json({ features: [photon({ type: 'city', countrycode: 'US', state: 'North Dakota', name: 'Fargo', city: 'Fargo' })] }),
    ])
    const r = await geocodeAddress('99 Nowhere Rd, Fargo, ND, USA', 'p2', { fetch: f })
    expect(r).toMatchObject({ city: 'Fargo', region: 'ND', precision: 'city' })
  })

  it('skips the township Google sometimes adds before the region', () => {
    expect(splitAddress('4100 Main Street, Liberal, Fargo Township, KS, USA')).toMatchObject({
      city: 'Liberal',
      area: 'Fargo Township',
      region: 'KS',
    })
    expect(splitAddress('Fargo, ND, USA')).toMatchObject({ city: 'Fargo', area: null, region: 'ND' })
  })

  it('saves a county-only Google address using OpenStreetMap’s locality (Example / Red Deer County)', async () => {
    const { f } = fakeFetch([
      json({
        features: [
          photon(
            {
              type: 'house',
              countrycode: 'CA',
              state: 'Alberta',
              locality: 'Example Industrial Park',
              county: 'Red Deer County',
              housenumber: '5304',
              street: 'Example Drive',
            },
            -113.776,
            52.348,
          ),
        ],
      }),
    ])
    const r = await geocodeAddress('1000 Example Drive, Red Deer County, AB, Canada', 'p-blindman', { fetch: f })
    expect(r).toMatchObject({
      address: '1000 Example Drive, Red Deer County, AB',
      city: 'Example Industrial Park',
      region: 'AB',
      country: 'CA',
      precision: 'address',
      placeId: 'p-blindman',
      lat: 52.348,
      lon: -113.776,
    })
    expect(r.city.length).toBeGreaterThan(0)
  })

  it('falls back to the Google county name when the pin has no locality either', async () => {
    const { f } = fakeFetch([
      json({
        features: [photon({ type: 'house', countrycode: 'CA', state: 'Alberta', housenumber: '5304', street: 'Example Drive' }, -113.776, 52.348)],
      }),
    ])
    const r = await geocodeAddress('1000 Example Drive, Red Deer County, AB, Canada', 'p2', { fetch: f })
    expect(r).toMatchObject({ city: 'Red Deer County', region: 'AB', precision: 'address' })
  })

  it('never takes a building or street in another town, even if it comes first', async () => {
    const { f } = fakeFetch([
      json({ features: [photon({ type: 'house', countrycode: 'US', state: 'Minnesota', city: 'Moorhead' }, -96.76, 46.87), photon({ type: 'street', countrycode: 'US', state: 'North Dakota', city: 'Fargo' }, -96.8, 46.83)] }),
    ])
    const r = await geocodeAddress('4100 Main Ave, Fargo, ND, USA', 'p1', { fetch: f })
    expect(r).toMatchObject({ city: 'Fargo', lon: -96.8, precision: 'street' })
  })

  it('gives up on a slow lookup with a plain message', async () => {
    const slow = (async (_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))) as typeof fetch
    // Short-circuit the 8 s wait: abort as soon as the signal is created.
    const realTimeout = AbortSignal.timeout
    AbortSignal.timeout = () => realTimeout.call(AbortSignal, 1)
    try {
      await expect(geocodeAddress('4100 Main Ave, Fargo, ND, USA', 'p1', { fetch: slow })).rejects.toThrow(/taking too long/)
    } finally {
      AbortSignal.timeout = realTimeout
    }
  })

  it('says so when it can’t place the address at all', async () => {
    const { f } = fakeFetch([json({ features: [] }), json({ features: [] })])
    const err = await geocodeAddress('1 Nowhere, Atlantis, ND, USA', null, { fetch: f }).catch((e) => e)
    expect(err).toBeInstanceOf(GeocodeError)
    expect(err.kind).toBe('not_found')
  })

  it('a lookup that is down is "unavailable", not "not found"', async () => {
    const { f } = fakeFetch([new Response('down', { status: 503 })])
    const err = await geocodeAddress('4100 Main Ave, Fargo, ND, USA', null, { fetch: f }).catch((e) => e)
    expect(err).toBeInstanceOf(GeocodeError)
    expect(err.kind).toBe('unavailable')
  })

  it('finds the town when Google says "Saint Malo" and OpenStreetMap "St. Malo"', async () => {
    const { f, calls } = fakeFetch([
      json({ features: [] }), // no house number on Sample Rd in OpenStreetMap
      json({
        features: [
          photon({ type: 'other', countrycode: 'CA', state: 'Manitoba', name: 'St. Malo Provincial Park', city: 'St. Malo' }, -96.95, 49.31),
          photon({ type: 'city', countrycode: 'CA', state: 'Manitoba', name: 'St. Malo' }, -96.95, 49.32),
        ],
      }),
    ])
    const r = await geocodeAddress('12000 Sample Rd, Saint Malo, MB, Canada', 'p9', { fetch: f })
    expect(r).toMatchObject({ address: '12000 Sample Rd, Saint Malo, MB', city: 'Saint Malo', region: 'MB', country: 'CA', precision: 'city', placeId: 'p9' })
    expect(calls).toHaveLength(2)
  })
})

describe('street names', () => {
  it('match however they are written, never a look-alike', () => {
    expect(streetKey('10 Hillcrest Road')).toBe('hillcrest')
    expect(sameStreet('10 Hillcrest Road', 'Hill Crest Rd')).toBe(true)
    expect(sameStreet('81 POPLAR Blf Rd', 'Poplar Bluff Rd')).toBe(true)
    expect(sameStreet('1740 Westgate Parkway Southwest', 'Westgate Pkwy SW')).toBe(true)
    expect(sameStreet('776 Circle K Drive', 'Circle K Dr')).toBe(true)
    expect(sameStreet('555 24TH Ave NW', '24th Ave NW')).toBe(true)
    expect(sameStreet('Manitoba 23', 'Manitoba St')).toBe(false)
    expect(sameStreet('Ontario 11', 'Ontario St')).toBe(false)
    expect(sameStreet('60 Steam Boat Boulevard', 'Sedum Ct')).toBe(false)
    expect(sameStreet('', '')).toBe(false)
  })
})

describe('Geocodio pins', () => {
  const text = '10 Hillcrest Road, Centreport, MB, Canada'
  const parsed = splitAddress(text)
  const pin = (result: unknown, opts: { townPoint?: Parameters<typeof geocodioPin>[3]['townPoint'] } = {}) => {
    const { f, calls } = fakeFetch([json({ results: result ? [result] : [] })])
    return { calls, out: geocodioPin(text, parsed, 'pC', { key: 'gk', fetch: f, ...opts }) }
  }

  it('keeps a house match with Google’s address text and Geocodio’s point', async () => {
    const { calls, out } = pin(geo())
    expect(await out).toEqual({ address: '10 Hillcrest Road, Centreport, MB', city: 'Centreport', region: 'MB', country: 'CA', lat: 49.951, lon: -97.231, placeId: 'pC', precision: 'address', source: 'geocodio' })
    const url = new URL(calls[0]!.url)
    expect(url.searchParams.get('q')).toBe(text)
    expect(url.searchParams.get('country')).toBe('Canada')
    expect(url.searchParams.get('api_key')).toBe('gk')
  })

  it('keeps the nearest house on record, and a street-level match as a street pin', async () => {
    expect(await pin(geo({}, { accuracy: 0.89, accuracy_type: 'nearest_rooftop_match' })).out).toMatchObject({ precision: 'address' })
    expect(await pin(geo({}, { accuracy: 1, accuracy_type: 'street_center' })).out).toMatchObject({ precision: 'street' })
  })

  it('refuses town-level, low-confidence, wrong-province, wrong-country and look-alike-street matches', async () => {
    expect(await pin(geo({}, { accuracy_type: 'place' })).out).toBeNull()
    expect(await pin(geo({}, { accuracy: 0.6 })).out).toBeNull()
    expect(await pin(geo({ state: 'SK' })).out).toBeNull()
    expect(await pin(geo({ country: 'US' })).out).toBeNull()
    expect(await pin(geo({ formatted_street: 'Manitoba St' })).out).toBeNull()
    expect(await pin(null).out).toBeNull()
  })

  it('keeps the same street filed under another town only when it is near Google’s town on the map', async () => {
    const other = geo({ city: 'Rosser' })
    expect(await pin(other).out).toBeNull() // no way to check
    expect(await pin(other, { townPoint: async () => ({ lat: 49.97, lon: -97.3 }) }).out).toMatchObject({ precision: 'address' })
    expect(await pin(other, { townPoint: async () => ({ lat: 45.37, lon: -71.73 }) }).out).toBeNull() // far away
    expect(await pin(other, { townPoint: async () => null }).out).toBeNull()
  })

  it('gives up quietly when Geocodio is off, down or unreachable, and never logs the key or the address', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await geocodioPin(text, parsed, 'pC', { key: '' })).toBeNull()
      const down = fakeFetch([new Response('limit', { status: 429 })])
      expect(await geocodioPin(text, parsed, 'pC', { key: 'secret-key', fetch: down.f })).toBeNull()
      const broken = (async () => {
        throw new TypeError('network')
      }) as typeof fetch
      expect(await geocodioPin(text, parsed, 'pC', { key: 'secret-key', fetch: broken })).toBeNull()
      const logged = spy.mock.calls.map((c) => String(c[0])).join('\n')
      expect(logged).toContain('429')
      expect(logged).not.toContain('secret-key')
      expect(logged).not.toContain('Hillcrest')
    } finally {
      spy.mockRestore()
    }
  })

  it('falls back to OpenStreetMap when Geocodio has no match', async () => {
    const { f, calls } = fakeFetch([
      json({ results: [geo({}, { accuracy_type: 'place' })] }),
      json({ features: [photon({ type: 'house', city: 'Fargo', countrycode: 'US', state: 'North Dakota' })] }),
    ])
    const out = await geocodeAddress('4100 Main Ave, Fargo, ND, USA', 'p1', { fetch: f, geocodioKey: 'gk' })
    expect(out).toMatchObject({ city: 'Fargo', precision: 'address', source: 'photon' })
    expect(calls.map((c) => new URL(c.url).host)).toEqual(['api.geocod.io', 'photon.komoot.io'])
  })

  it('isn’t asked at all without its key', async () => {
    const { f, calls } = fakeFetch([json({ features: [photon({ type: 'house', city: 'Fargo', countrycode: 'US', state: 'North Dakota' })] })])
    await geocodeAddress('4100 Main Ave, Fargo, ND, USA', 'p1', { fetch: f })
    expect(calls.map((c) => new URL(c.url).host)).toEqual(['photon.komoot.io'])
  })
})

describe('nearby towns', () => {
  it('lists towns in Canada and the US, the given province first, without farms or duplicates', async () => {
    const { f, calls } = fakeFetch([
      json({
        features: [
          photon({ type: 'city', countrycode: 'CA', state: 'Quebec', name: 'Saint-Malo', county: 'Coaticook', osm_value: 'village' }),
          photon({ type: 'city', countrycode: 'FR', state: 'Brittany', name: 'Saint-Malo', osm_value: 'town' }),
          photon({ type: 'locality', countrycode: 'CA', state: 'Ontario', name: 'Ste. Anne’s Farms', osm_value: 'farmyard' }),
          photon({ type: 'city', countrycode: 'CA', state: 'Manitoba', name: 'St. Malo', county: 'Rural Municipality of De Salaberry', osm_value: 'village' }, -96.95, 49.32),
          photon({ type: 'city', countrycode: 'CA', state: 'Manitoba', name: 'Saint Malo', osm_value: 'village' }),
        ],
      }),
    ])
    const towns = await searchTowns('Saint Malo', 'MB', { fetch: f })
    expect(towns).toEqual([
      { name: 'St. Malo', region: 'MB', country: 'CA', area: 'Rural Municipality of De Salaberry', lat: 49.32, lon: -96.95 },
      { name: 'Saint-Malo', region: 'QC', country: 'CA', area: 'Coaticook', lat: 46.87, lon: -96.79 },
    ])
    const url = new URL(calls[0]!.url)
    expect(url.searchParams.get('q')).toBe('Saint Malo, Manitoba')
    expect(url.searchParams.getAll('layer')).toEqual(['city', 'locality', 'district'])
    expect(url.searchParams.get('bbox')).toBeTruthy()
  })

  it('finds towns around a point: same province and country only, nearest first, no admin areas', async () => {
    // Around 10 Hillcrest Road (Centreport), which OpenStreetMap can't place by name.
    const point = { lat: 49.9536, lon: -97.2334 }
    const { f, calls } = fakeFetch([
      json({
        features: [
          photon({ countrycode: 'CA', state: 'Manitoba', name: 'Gordon', osm_value: 'hamlet' }, -97.31, 49.97),
          photon({ countrycode: 'CA', state: 'Manitoba', name: 'Winnipeg', osm_value: 'city' }, -97.1385, 49.8955),
          photon({ countrycode: 'CA', state: 'Manitoba', name: 'Rural Municipality of Rosser', osm_value: 'village' }, -97.3, 49.96),
          photon({ countrycode: 'CA', state: 'Saskatchewan', name: 'Elsewhere', osm_value: 'town' }, -97.24, 49.95),
          photon({ countrycode: 'US', state: 'North Dakota', name: 'Pembina', osm_value: 'city' }, -97.24, 49.95),
          photon({ countrycode: 'CA', state: 'Manitoba', name: 'Stony Mountain', osm_value: 'village' }, -97.2192, 50.0878),
        ],
      }),
    ])
    const near = await nearbyTowns(point, { region: 'MB', country: 'CA' }, { fetch: f })
    expect(near.towns.map((t) => t.name)).toEqual(['Gordon', 'Winnipeg', 'Stony Mountain'])
    // The hamlet is closest but nobody would recognise it: the pin goes at Winnipeg, with Winnipeg's own coordinates.
    expect(near.auto).toMatchObject({ name: 'Winnipeg', region: 'MB', country: 'CA', lat: 49.8955, lon: -97.1385 })
    const url = new URL(calls[0]!.url)
    expect(url.pathname).toBe('/reverse')
    expect(url.searchParams.getAll('osm_tag')).toEqual(['place:city', 'place:town', 'place:village', 'place:hamlet'])
  })

  it('never pins automatically at a town more than 30 km away, or at a hamlet', async () => {
    const { f } = fakeFetch([
      json({
        features: [
          photon({ countrycode: 'CA', state: 'Manitoba', name: 'Tiny Colony', osm_value: 'hamlet' }, -97.24, 49.96),
          photon({ countrycode: 'CA', state: 'Manitoba', name: 'Far Town', osm_value: 'town' }, -97.8, 49.95),
        ],
      }),
    ])
    const near = await nearbyTowns({ lat: 49.9536, lon: -97.2334 }, { region: 'MB', country: 'CA' }, { fetch: f })
    expect(near.auto).toBeNull()
    expect(near.towns.map((t) => t.name)).toEqual(['Tiny Colony', 'Far Town'])
  })

  it('gives no towns when the lookup fails', async () => {
    const down = (async () => {
      throw new TypeError('network')
    }) as typeof fetch
    expect(await nearbyTowns({ lat: 50, lon: -97 }, { region: 'MB', country: 'CA' }, { fetch: down })).toEqual({ towns: [], auto: null })
    const { f } = fakeFetch([new Response('busy', { status: 503 })])
    expect(await nearbyTowns({ lat: 50, lon: -97 }, { region: 'MB', country: 'CA' }, { fetch: f })).toEqual({ towns: [], auto: null })
  })
})

describe('address search routes', () => {
  async function call(path: string, body: unknown, extra: Record<string, string> = {}) {
    const ctx = createExecutionContext()
    const res = await worker.fetch(
      new Request(`https://fleet.test${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) as Request<unknown, IncomingRequestCfProperties>,
      { ...env, ENVIRONMENT: 'development', DEV_USER_EMAIL: 'ops@example.com', GOOGLE_PLACES_KEY: '', GEOCODIO_API_KEY: '', ...extra },
      ctx,
    )
    await waitOnExecutionContext(ctx)
    return res
  }

  it('is off until the Google key is set', async () => {
    const res = await call('/api/places/autocomplete', { q: '4100 main', session: 'session-123' })
    expect(res.status).toBe(503)
    expect(((await res.json()) as { error: string }).error).toMatch(/isn’t set up/)
  })

  it('returns nothing for under 3 characters without calling Google', async () => {
    const res = await call('/api/places/autocomplete', { q: 'ma', session: 'session-123' }, { GOOGLE_PLACES_KEY: 'k' })
    expect(await res.json()).toEqual([])
  })

  it('full search needs the key and 3 characters, and answers plainly when Google fails', async () => {
    expect((await call('/api/places/search', { q: 'costco' })).status).toBe(503)
    expect(await (await call('/api/places/search', { q: 'co' }, { GOOGLE_PLACES_KEY: 'k' })).json()).toEqual([])
    const down = await withFetch((async () => new Response('no', { status: 500 })) as typeof fetch, () => call('/api/places/search', { q: 'costco' }, { GOOGLE_PLACES_KEY: 'k' }))
    expect(down.status).toBe(502)
  })

  it('gives a picked business’s street address, and says so when Google has none', async () => {
    const ask = (details: unknown) =>
      withFetch((async () => json(details)) as typeof fetch, () => call('/api/places/business-address', { placeId: 'b1', session: 'session-123' }, { GOOGLE_PLACES_KEY: 'k' }))
    const ok = await ask({ formattedAddress: '1000 Clarence Ave, Winnipeg, MB R0A 0A0, Canada' })
    expect(await ok.json()).toEqual({ address: '1000 Clarence Ave, Winnipeg, MB' })
    expect((await ask({})).status).toBe(404)
  })

  it('asks for a nearby town when the address can’t be placed', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => json({ features: [] })) as typeof fetch
    try {
      const res = await call('/api/places/resolve', { placeId: 'p9', text: '12000 Sample Rd, Saint Malo, MB, Canada' }, { GOOGLE_PLACES_KEY: 'k', ORS_API_KEY: '' })
      expect(res.status).toBe(422)
      expect(await res.json()).toMatchObject({
        needsTown: true,
        address: '12000 Sample Rd, Saint Malo, MB',
        city: 'Saint Malo',
        region: 'MB',
        country: 'CA',
        nearby: [],
      })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  /** Google knows the address, OpenStreetMap doesn't (by name): street and town lookups find nothing. */
  function centreportFetch(reverse: unknown, details: Response = json({ location: { latitude: 49.9536, longitude: -97.2334 } })) {
    const calls: { url: string; init?: RequestInit }[] = []
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url)
      calls.push({ url: u, init })
      if (u.startsWith('https://places.googleapis.com/v1/places/')) return details.clone()
      if (u.startsWith('https://photon.komoot.io/reverse')) return json(reverse)
      return json({ features: [] })
    }) as typeof fetch
    return { f, calls }
  }

  async function withFetch<T>(f: typeof fetch, run: () => Promise<T>): Promise<T> {
    const realFetch = globalThis.fetch
    globalThis.fetch = f
    try {
      return await run()
    } finally {
      globalThis.fetch = realFetch
    }
  }

  const centreport = { placeId: 'pC', text: '10 Hillcrest Road, Centreport, MB, Canada', session: 'session-abc' }

  it('pins an address the map can’t place at the nearest town, never at Google’s location', async () => {
    const { f, calls } = centreportFetch({
      features: [photon({ countrycode: 'CA', state: 'Manitoba', name: 'Winnipeg', osm_value: 'city' }, -97.1385, 49.8955)],
    })
    const res = await withFetch(f, () => call('/api/places/resolve', centreport, { GOOGLE_PLACES_KEY: 'k', ORS_API_KEY: '' }))
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({
      address: '10 Hillcrest Road, Centreport, MB',
      city: 'Winnipeg',
      region: 'MB',
      country: 'CA',
      lat: 49.8955,
      lon: -97.1385,
      placeId: 'pC',
      precision: 'city',
      source: 'town',
    })
    expect(text).not.toContain('49.9536')
    expect(text).not.toContain('97.2334')
    const details = calls.find((c) => c.url.startsWith('https://places.googleapis.com/'))!
    expect(details.url).toBe('https://places.googleapis.com/v1/places/pC?sessionToken=session-abc')
    expect((details.init!.headers as Record<string, string>)['X-Goog-FieldMask']).toBe('location')
    // Google's point is only sent to the OpenStreetMap town lookup.
    expect(new URL(calls.find((c) => c.url.includes('/reverse'))!.url).searchParams.get('lat')).toBe('49.9536')
  })

  it('lists the nearby towns when none is close enough to pin automatically', async () => {
    const { f } = centreportFetch({
      features: [photon({ countrycode: 'CA', state: 'Manitoba', name: 'Gordon', osm_value: 'hamlet' }, -97.31, 49.97)],
    })
    const res = await withFetch(f, () => call('/api/places/resolve', centreport, { GOOGLE_PLACES_KEY: 'k', ORS_API_KEY: '' }))
    expect(res.status).toBe(422)
    const body = (await res.json()) as { needsTown: boolean; city: string; nearby: { name: string }[] }
    expect(body).toMatchObject({ needsTown: true, city: 'Centreport' })
    expect(body.nearby.map((t) => t.name)).toEqual(['Gordon'])
  })

  it('still asks for a town when Google can’t give the location', async () => {
    const { f, calls } = centreportFetch({ features: [] }, new Response('denied', { status: 403 }))
    const res = await withFetch(f, () => call('/api/places/resolve', centreport, { GOOGLE_PLACES_KEY: 'k', ORS_API_KEY: '' }))
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ needsTown: true, city: 'Centreport', nearby: [] })
    expect(calls.some((c) => c.url.includes('/reverse'))).toBe(false)
  })

  it('pins on Geocodio’s house point first when its key is set (no Google location needed)', async () => {
    const calls: string[] = []
    const f = (async (url: string | URL | Request) => {
      calls.push(String(url))
      return json({ results: [geo({ city: 'Centreport' })] })
    }) as typeof fetch
    const res = await withFetch(f, () => call('/api/places/resolve', centreport, { GOOGLE_PLACES_KEY: 'k', ORS_API_KEY: '', GEOCODIO_API_KEY: 'gk' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ address: '10 Hillcrest Road, Centreport, MB', city: 'Centreport', region: 'MB', country: 'CA', lat: 49.951, lon: -97.231, placeId: 'pC', precision: 'address', source: 'geocodio' })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatch(/^https:\/\/api\.geocod\.io\/v1\.9\/geocode\?/)
  })

  it('rejects a malformed request', async () => {
    const res = await call('/api/places/resolve', { text: 'x' }, { GOOGLE_PLACES_KEY: 'k' })
    expect(res.status).toBe(422)
  })
})

describe('OpenRouteService', () => {
  const ors = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  it('returns road km, truck driving time and a simplified highway line', async () => {
    const { orsRouteProvider } = await import('../../worker/geo/ors')
    const coords = Array.from({ length: 200 }, (_, i) => [-97.18 + i * 0.002, 49.9 - i * 0.015] as [number, number])
    const { f, calls } = fakeFetch([ors({ features: [{ properties: { summary: { distance: 366_512, duration: 19_440 } }, geometry: { coordinates: coords } }] })])
    const r = await orsRouteProvider({ key: 'k', fetch: f }).route([
      { lat: 49.92, lon: -97.18 },
      { lat: 49.0, lon: -97.24 },
      { lat: 46.83, lon: -96.85 },
    ])
    expect(r).toMatchObject({ km: 367, minutes: 324 })
    expect(r.line.length).toBeLessThan(coords.length) // a straight-ish line collapses to a few points
    expect(calls[0]!.url).toContain('driving-hgv')
    const body = JSON.parse(String(calls[0]!.init!.body))
    expect(body.coordinates).toEqual([[-97.18, 49.92], [-97.24, 49.0], [-96.85, 46.83]])
    expect(body.radiuses).toEqual([-1, -1, -1])
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe('k')
  })

  it('keeps a Canada-to-Canada route in Canada and labels it', async () => {
    const { orsRouteProvider, ORS_ROUTE_PROVIDER, ORS_DOMESTIC_ROUTE_PROVIDER, isOrsProvider } = await import('../../worker/geo/ors')
    const answer = () => ors({ features: [{ properties: { summary: { distance: 700_000, duration: 28_800 } }, geometry: { coordinates: [[-97.18, 49.9], [-89.25, 48.38]] } }] })
    const { f, calls } = fakeFetch([answer(), answer()])
    const provider = orsRouteProvider({ key: 'k', fetch: f })
    const points = [{ lat: 49.9, lon: -97.18 }, { lat: 48.38, lon: -89.25 }]
    const domestic = await provider.route(points, { avoidBorders: true })
    const normal = await provider.route(points)
    expect(JSON.parse(String(calls[0]!.init!.body)).options).toEqual({ avoid_borders: 'all' })
    expect(JSON.parse(String(calls[1]!.init!.body))).not.toHaveProperty('options')
    expect(domestic.provider).toBe(ORS_DOMESTIC_ROUTE_PROVIDER)
    expect(normal.provider).toBeUndefined()
    expect(isOrsProvider(ORS_ROUTE_PROVIDER) && isOrsProvider(ORS_DOMESTIC_ROUTE_PROVIDER)).toBe(true)
    expect(isOrsProvider('Estimate (straight line × 1.2)')).toBe(false)
  })

  it('falls back to the labelled estimate when the truck route fails', async () => {
    const { orsRouteProvider } = await import('../../worker/geo/ors')
    const { withFallback, estimateProvider } = await import('../../shared/routing')
    const { f } = fakeFetch([ors({ error: { code: 2004, message: 'too far' } }, 400)])
    const errors: unknown[] = []
    const r = await withFallback(orsRouteProvider({ key: 'k', fetch: f }), estimateProvider, (e) => errors.push(e)).route([
      { lat: 49.92, lon: -97.18 },
      { lat: 46.83, lon: -96.85 },
    ])
    expect(r.provider).toBe(estimateProvider.name)
    expect(String(errors[0])).toMatch(/too far/)
  })

  it('the backup accepts "St. Malo" for Google’s "Saint Malo"', async () => {
    const { f } = fakeFetch([
      new Response('down', { status: 503 }), // Photon
      ors({ features: [{ geometry: { coordinates: [-96.95, 49.32] }, properties: { layer: 'locality', locality: 'St. Malo', region_a: 'MB', country_a: 'CAN' } }] }),
    ])
    const r = await geocodeAddress('12000 Sample Rd, Saint Malo, MB, Canada', 'p9', { fetch: f, orsKey: 'k' })
    expect(r).toMatchObject({ city: 'Saint Malo', region: 'MB', country: 'CA', precision: 'city' })
  })

  it('the backup fills city from the Google county when ORS has no locality', async () => {
    const { f } = fakeFetch([
      new Response('down', { status: 503 }), // Photon
      ors({
        features: [{ geometry: { coordinates: [-113.776, 52.348] }, properties: { layer: 'address', region_a: 'AB', country_a: 'CAN' } }],
      }),
    ])
    const r = await geocodeAddress('1000 Example Drive, Red Deer County, AB, Canada', 'p-b', { fetch: f, orsKey: 'k' })
    expect(r).toMatchObject({ city: 'Red Deer County', region: 'AB', country: 'CA', lat: 52.348, lon: -113.776 })
  })

  it('backs Photon up for pins when Photon is down', async () => {
    const { f } = fakeFetch([
      new Response('down', { status: 503 }), // Photon
      ors({ features: [{ geometry: { coordinates: [-96.82, 46.87] }, properties: { layer: 'locality', locality: 'Fargo', region_a: 'ND', country_a: 'USA' } }] }),
    ])
    const r = await geocodeAddress('4100 Main Ave, Fargo, ND, USA', 'p1', { fetch: f, orsKey: 'k' })
    expect(r).toMatchObject({ city: 'Fargo', region: 'ND', country: 'US', lon: -96.82, precision: 'city' })
  })
})
