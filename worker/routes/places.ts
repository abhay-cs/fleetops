// Dispatch address search: suggestions while typing (Google) and the pin for a picked address (Photon).
// Off until GOOGLE_PLACES_KEY is set; check your data policy before turning it on.
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../auth/access'
import { geocodeAddress, geocodeTown, GeocodeError, nearbyTowns, searchTowns, splitAddress } from '../geo/geocode'
import type { NeedsTown, ResolvedAddress } from '../../shared/types'
import { createPlacesClient, PlacesError } from '../geo/places'

export const placesRoutes = new Hono<AppEnv>()

const AutocompleteBody = z.object({ q: z.string().max(200), session: z.string().min(8).max(64) })
const ResolveBody = z.object({ placeId: z.string().min(1).max(300).nullable(), text: z.string().min(3).max(300), session: z.string().min(8).max(64).nullish(), kind: z.enum(['address', 'town']).nullish() })
const SearchBody = z.object({ q: z.string().max(200) })
const BusinessBody = z.object({ placeId: z.string().min(1).max(300), session: z.string().min(8).max(64) })
const TownsBody = z.object({ q: z.string().max(100), region: z.string().max(3).nullish() })

placesRoutes.post('/places/autocomplete', async (c) => {
  if (!c.env.GOOGLE_PLACES_KEY) return c.json({ error: 'Address search isn’t set up yet.' }, 503)
  const body = AutocompleteBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send q and session.' }, 422)
  const q = body.data.q.trim()
  if (q.length < 3) return c.json([])
  try {
    return c.json(await createPlacesClient({ key: c.env.GOOGLE_PLACES_KEY }).autocomplete(q, body.data.session))
  } catch (err) {
    // Google error, network failure or timeout: the person just sees that search is unavailable for a moment.
    console.error(JSON.stringify({ route: 'places/autocomplete', status: err instanceof PlacesError ? err.status : null, error: err instanceof Error ? err.name : String(err) }))
    return c.json({ error: 'Address search isn’t answering right now. Try again in a moment.' }, 502)
  }
})

/** Google's full search, run only when the person asks for it (suggestions didn't have the place). */
placesRoutes.post('/places/search', async (c) => {
  if (!c.env.GOOGLE_PLACES_KEY) return c.json({ error: 'Address search isn’t set up yet.' }, 503)
  const body = SearchBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send q.' }, 422)
  const q = body.data.q.trim()
  if (q.length < 3) return c.json([])
  try {
    return c.json(await createPlacesClient({ key: c.env.GOOGLE_PLACES_KEY }).fullSearch(q))
  } catch (err) {
    console.error(JSON.stringify({ route: 'places/search', status: err instanceof PlacesError ? err.status : null, error: err instanceof Error ? err.name : String(err) }))
    return c.json({ error: 'Google search isn’t answering right now. Try again in a moment.' }, 502)
  }
})

/** A picked business's street address, for the person to pick from the address suggestions. Shown only, never saved. */
placesRoutes.post('/places/business-address', async (c) => {
  if (!c.env.GOOGLE_PLACES_KEY) return c.json({ error: 'Address search isn’t set up yet.' }, 503)
  const body = BusinessBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send the picked business.' }, 422)
  let address: string | null
  try {
    address = await createPlacesClient({ key: c.env.GOOGLE_PLACES_KEY }).businessAddress(body.data.placeId, body.data.session)
  } catch (err) {
    console.error(JSON.stringify({ route: 'places/business-address', status: err instanceof PlacesError ? err.status : null, error: err instanceof Error ? err.name : String(err) }))
    return c.json({ error: 'Address search isn’t answering right now. Try again in a moment.' }, 502)
  }
  if (!address) return c.json({ error: 'Google has no street address for this business. Type its street and city.' }, 404)
  return c.json({ address })
})

placesRoutes.post('/places/resolve', async (c) => {
  if (!c.env.GOOGLE_PLACES_KEY) return c.json({ error: 'Address search isn’t set up yet.' }, 503)
  const body = ResolveBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send the picked address.' }, 422)
  try {
    if (body.data.kind === 'town') return c.json(await geocodeTown(body.data.text, body.data.placeId))
    return c.json(await geocodeAddress(body.data.text, body.data.placeId, { orsKey: c.env.ORS_API_KEY || undefined, geocodioKey: c.env.GEOCODIO_API_KEY || undefined }))
  } catch (err) {
    if (err instanceof GeocodeError && err.kind === 'not_found') {
      // The address is real (Google found it) but OpenStreetMap can't place it, usually because the two name the
      // street or town differently ("Hillcrest Rd, Centreport" vs "Mountain View Road", RM of Rosser). Pin it at
      // the nearest OpenStreetMap town, found from Google's location for it; that location is never returned, logged
      // or kept. No town close enough (or no location): the person picks one, starting from the nearby towns.
      const { address, city, area, region, country } = splitAddress(body.data.text)
      const point = body.data.placeId ? await createPlacesClient({ key: c.env.GOOGLE_PLACES_KEY }).location(body.data.placeId, body.data.session ?? null) : null
      const near = point ? await nearbyTowns(point, { region, country }) : { towns: [], auto: null }
      if (near.auto) {
        const t = near.auto
        return c.json({ address, city: t.name, region: region ?? t.region, country: country ?? t.country, lat: t.lat, lon: t.lon, placeId: body.data.placeId, precision: 'city', source: 'town' } satisfies ResolvedAddress)
      }
      return c.json({ error: err.message, needsTown: true, address, city: city ?? area, region, country, nearby: near.towns } satisfies NeedsTown, 422)
    }
    if (err instanceof GeocodeError) return c.json({ error: err.message }, 502)
    throw err
  }
})

/** Towns to pin an address at when /places/resolve can't place it. OpenStreetMap only, no Google key needed. */
placesRoutes.post('/places/towns', async (c) => {
  const body = TownsBody.safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Send q.' }, 422)
  const q = body.data.q.trim()
  if (q.length < 2) return c.json([])
  try {
    return c.json(await searchTowns(q, body.data.region ?? null))
  } catch (err) {
    if (err instanceof GeocodeError) return c.json({ error: err.message }, 502)
    throw err
  }
})
