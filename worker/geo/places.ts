// Address suggestions while typing: Google Places Autocomplete (New). Partial or misspelled input still finds the
// right street address ("4100 main ave farg" → "4100 Main Ave, Fargo, ND, USA").
//
// Google's terms: only the place ID may be kept indefinitely, and the street address a person picks from Autocomplete
// "is then not subject to the Google Maps Content restrictions" (Places API policies). Google's coordinates are not
// covered and must not be shown on our (non-Google) map, so the pin comes from geocode.ts instead. When the map can't
// place an address, Google's location is read once to find the nearest OpenStreetMap town (never kept or shown).
import type { AddressSuggestion } from '../../shared/types'

export class PlacesError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

const ENDPOINT = 'https://places.googleapis.com/v1/places:autocomplete'
const TEXT_SEARCH = 'https://places.googleapis.com/v1/places:searchText'
const DETAILS = 'https://places.googleapis.com/v1/places/'
/** Prairies, Northwestern Ontario and the US Midwest: where most lanes start and end. */
export const REGION_BIAS = { low: { latitude: 41, longitude: -115 }, high: { latitude: 56, longitude: -84 } }
/** Typing suggestions are only useful while the person is typing; give up quickly. */
const TIMEOUT_MS = 5_000
const FIELDS = 'suggestions.placePrediction.placeId,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat,suggestions.placePrediction.types'
/** What can be picked as it is: street addresses (the "selected address" exemption) and towns (pinned from OpenStreetMap). Google allows 5 types. */
const ADDRESS_TYPES = ['street_address', 'premise', 'subpremise', 'route', 'locality']
const MAX_BUSINESSES = 3

interface AutocompleteResponse {
  suggestions?: {
    placePrediction?: {
      placeId: string
      text?: { text: string }
      types?: string[]
      structuredFormat?: { mainText?: { text: string }; secondaryText?: { text: string } }
    }
  }[]
}

/**
 * "X6RH+MX, Camrose, AB T4V 2M9, Canada" → "Camrose, AB": a business address as something to search for. Plus codes and
 * postal codes go, because searching with them finds look-alikes ("7m5 Trans-Canada Highway").
 */
export function searchableAddress(formatted: string): string {
  return formatted
    .replace(/^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3},?\s+/i, '')
    .replace(/,\s*(Canada|USA)$/, '')
    .replace(/,\s*([A-Z]{2})\s+(?:[A-Z]\d[A-Z](?:\s*\d[A-Z]\d)?|\d{5}(?:-\d{4})?)$/, ', $1')
    .trim()
}

export function createPlacesClient(opts: { key: string; fetch?: typeof fetch }) {
  const doFetch = opts.fetch ?? fetch
  const suggest = async (input: string, session: string, types: string[]): Promise<AddressSuggestion[]> => {
    const res = await doFetch(ENDPOINT, {
      method: 'POST',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': opts.key, 'X-Goog-FieldMask': FIELDS },
      body: JSON.stringify({
        input,
        sessionToken: session,
        includedRegionCodes: ['ca', 'us'],
        // Prefer (not limit to) the fleet’s area, so "farg" finds Fargo ND before Fargo OK.
        locationBias: { rectangle: { low: REGION_BIAS.low, high: REGION_BIAS.high } },
        includedPrimaryTypes: types,
        languageCode: 'en',
      }),
    })
    if (!res.ok) throw new PlacesError(`Google address search failed (${res.status})`, res.status)
    // (a timeout rejects the fetch above with a TimeoutError; the route turns any failure into a plain 502)
    const body = (await res.json()) as AutocompleteResponse
    return (body.suggestions ?? [])
      .map((s) => s.placePrediction)
      .filter((p): p is NonNullable<typeof p> => !!p?.placeId && !!p.text?.text)
      .map((p) => ({
        placeId: p.placeId,
        text: p.text!.text,
        main: p.structuredFormat?.mainText?.text ?? p.text!.text,
        secondary: p.structuredFormat?.secondaryText?.text ?? '',
        kind: types !== ADDRESS_TYPES ? 'business' : p.types?.includes('locality') ? 'town' : 'address',
      }))
  }
  return {
    /**
     * Up to 5 street addresses and towns in Canada and the US, then up to 3 businesses ("Costco Winnipeg"). Businesses are
     * skipped for text starting with a number (a street address) and when the typed town is the best match, to keep the list
     * short. `session` groups one search into one billable session.
     */
    async autocomplete(input: string, session: string): Promise<AddressSuggestion[]> {
      const [addresses, businesses] = await Promise.all([
        suggest(input, session, ADDRESS_TYPES),
        // Extra help only: a failure here must not hide the addresses.
        /^\d/.test(input) ? [] : suggest(input, session, ['establishment']).catch(() => []),
      ])
      const best = addresses[0]
      if (best?.kind === 'town' && input.toLowerCase().startsWith(best.main.split(',')[0]!.toLowerCase())) return addresses
      const seen = new Set(addresses.map((a) => a.placeId))
      return [...addresses, ...businesses.filter((b) => !seen.has(b.placeId)).slice(0, MAX_BUSINESSES)]
    },

    /**
     * Google's full search, what Google Maps runs on Enter: finds what suggestions miss (postal codes, "Walmart DC
     * Calgary"). Only on request: it is billed per search (Text Search Pro, 5,000 free a month on 2026-12-28). Results are
     * shown, never saved: picking one searches for its address, and the person picks that.
     */
    async fullSearch(input: string): Promise<AddressSuggestion[]> {
      const res = await doFetch(TEXT_SEARCH, {
        method: 'POST',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': opts.key, 'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress' },
        body: JSON.stringify({ textQuery: input, pageSize: 8, languageCode: 'en', locationBias: { rectangle: { low: REGION_BIAS.low, high: REGION_BIAS.high } } }),
      })
      if (!res.ok) throw new PlacesError(`Google full search failed (${res.status})`, res.status)
      const body = (await res.json()) as { places?: { id?: string; displayName?: { text?: string }; formattedAddress?: string }[] }
      return (body.places ?? []).flatMap((p) => {
        // Text Search has no country filter: keep Canada and the US.
        if (!p.id || !p.formattedAddress || !/,\s*(Canada|USA)$/.test(p.formattedAddress)) return []
        const address = searchableAddress(p.formattedAddress)
        return address ? [{ placeId: p.id, text: address, main: p.displayName?.text || address, secondary: address, kind: 'business' as const, searchFor: address }] : []
      })
    },

    /**
     * The street address of a business, to search with (never saved): the person then picks the address itself from the
     * suggestions. Null when Google has none. Passing the autocomplete session closes that billing session.
     */
    async businessAddress(placeId: string, session: string): Promise<string | null> {
      const res = await doFetch(`${DETAILS}${encodeURIComponent(placeId)}?${new URLSearchParams({ sessionToken: session })}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'X-Goog-Api-Key': opts.key, 'X-Goog-FieldMask': 'formattedAddress' },
      })
      if (!res.ok) throw new PlacesError(`Google address lookup failed (${res.status})`, res.status)
      const { formattedAddress } = (await res.json()) as { formattedAddress?: string }
      return (formattedAddress && searchableAddress(formattedAddress)) || null
    },

    /**
     * Google's location for a picked address, only to find the nearest OpenStreetMap town when the map can't place the
     * address itself (routes/places.ts). The caller must not return, log or keep it. Passing the autocomplete session
     * closes that billing session. Any failure gives null: the person then picks the town by hand.
     */
    async location(placeId: string, session: string | null): Promise<{ lat: number; lon: number } | null> {
      const qs = session ? `?${new URLSearchParams({ sessionToken: session })}` : ''
      try {
        const res = await doFetch(`${DETAILS}${encodeURIComponent(placeId)}${qs}`, {
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { 'X-Goog-Api-Key': opts.key, 'X-Goog-FieldMask': 'location' },
        })
        if (!res.ok) return null
        const loc = ((await res.json()) as { location?: { latitude?: number; longitude?: number } }).location
        return typeof loc?.latitude === 'number' && typeof loc.longitude === 'number' ? { lat: loc.latitude, lon: loc.longitude } : null
      } catch {
        return null
      }
    },
  }
}
