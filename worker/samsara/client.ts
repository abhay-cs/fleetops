// Samsara REST client. Read-only. Handles cursor pagination, 429 Retry-After with exponential backoff, 5xx retries
// and per-request timeouts. The token is a Wrangler secret and is never logged.
import { z } from 'zod'
import * as t from './types'

export class SamsaraError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly path: string,
  ) {
    super(message)
  }
}

export interface SamsaraClientOptions {
  baseUrl: string
  token: string
  fetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  timeoutMs?: number
  maxRetries?: number
}

type Params = Record<string, string | number | undefined>

export function createSamsaraClient(opts: SamsaraClientOptions) {
  const doFetch = opts.fetch ?? fetch
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  const timeoutMs = opts.timeoutMs ?? 25_000
  const maxRetries = opts.maxRetries ?? 4

  async function request(path: string, params: Params = {}): Promise<unknown> {
    const url = new URL(path, opts.baseUrl)
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') url.searchParams.set(k, String(v))
    for (let attempt = 0; ; attempt++) {
      let res: Response
      try {
        res = await doFetch(url.toString(), {
          headers: { Authorization: `Bearer ${opts.token}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (err) {
        if (attempt < maxRetries) {
          await sleep(backoff(attempt))
          continue
        }
        throw new SamsaraError(`Network error: ${String(err).slice(0, 200)}`, 0, path)
      }
      if (res.ok) return res.json()
      const retryable = res.status === 429 || res.status >= 500
      if (retryable && attempt < maxRetries) {
        const retryAfter = Number(res.headers.get('Retry-After'))
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(attempt))
        continue
      }
      const body = await res.text().catch(() => '')
      throw new SamsaraError(`Samsara ${res.status} on ${path}: ${body.slice(0, 200)}`, res.status, path)
    }
  }

  /** Iterates every item across pages. `pick` extracts the item array from `data` (default: data itself). */
  async function* paginate<T>(path: string, params: Params, schema: z.ZodType<T>, pick: (data: unknown) => unknown = (d) => d): AsyncGenerator<T> {
    let after: string | undefined
    for (let guard = 0; guard < 1000; guard++) {
      const body = t.page.parse(await request(path, { ...params, after }))
      const items = pick(body.data)
      for (const item of Array.isArray(items) ? items : []) yield schema.parse(item)
      if (!body.pagination?.hasNextPage || !body.pagination.endCursor) return
      after = body.pagination.endCursor
    }
  }

  async function collect<T>(gen: AsyncGenerator<T>): Promise<T[]> {
    const out: T[] = []
    for await (const x of gen) out.push(x)
    return out
  }

  const csv = (ids?: string[]) => (ids && ids.length ? ids.join(',') : undefined)

  return {
    request,
    paginate,
    vehicles: () => collect(paginate('/fleet/vehicles', { limit: 512 }, t.vehicle)),
    drivers: () => collect(paginate('/fleet/drivers', { limit: 512 }, t.driver)),
    /** Latest stats; Samsara allows up to 3 types per call. */
    latestStats: (types: string[], vehicleIds?: string[]) =>
      collect(paginate('/fleet/vehicles/stats', { types: types.join(','), vehicleIds: csv(vehicleIds) }, t.statsSnapshot)),
    statsHistory: (vehicleIds: string[], types: string[], startTime: string, endTime: string) =>
      collect(paginate('/fleet/vehicles/stats/history', { vehicleIds: csv(vehicleIds), types: types.join(','), startTime, endTime }, t.statsHistory)),
    /** Dates are YYYY-MM-DD (inclusive); Samsara requires full RFC 3339 and uses only the date part. */
    fuelEnergy: (startDate: string, endDate: string, vehicleIds?: string[]) =>
      collect(
        paginate('/fleet/reports/vehicles/fuel-energy', { startDate: rfcDate(startDate), endDate: rfcDate(endDate), vehicleIds: csv(vehicleIds) }, t.fuelEnergyReport, (d) => (d as { vehicleReports?: unknown })?.vehicleReports),
      ),
    iftaVehicle: (year: number, month: string, vehicleIds?: string[]) =>
      collect(paginate('/fleet/reports/ifta/vehicle', { year, month, vehicleIds: csv(vehicleIds) }, t.iftaVehicleReport, (d) => (d as { vehicleReports?: unknown })?.vehicleReports)),
    /** Trips for up to 50 vehicles per call. */
    trips: (vehicleIds: string[], startTime: string, endTime: string) =>
      collect(paginate('/trips/stream', { ids: vehicleIds.slice(0, 50).join(','), startTime, endTime, queryBy: 'tripStartTime', completionStatus: 'all' }, t.trip)),
    locationsHistory: (vehicleIds: string[], startTime: string, endTime: string) =>
      collect(paginate('/fleet/vehicles/locations/history', { vehicleIds: csv(vehicleIds), startTime, endTime }, t.vehicleLocations)),
    driverAssignments: (startTime: string, endTime: string, vehicleIds?: string[]) =>
      collect(paginate('/fleet/driver-vehicle-assignments', { filterBy: 'vehicles', startTime, endTime, vehicleIds: csv(vehicleIds) }, t.driverAssignment)),
  }
}

export type SamsaraClient = ReturnType<typeof createSamsaraClient>

const rfcDate = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T12:00:00Z` : d)

function backoff(attempt: number) {
  return Math.min(30_000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250)
}

/** Client from Worker env; throws a clear error when Samsara isn't configured yet. */
export function samsaraFromEnv(env: Env): SamsaraClient {
  if (!env.SAMSARA_API_TOKEN || !env.SAMSARA_BASE_URL) throw new SamsaraError('Samsara is not configured (SAMSARA_API_TOKEN / SAMSARA_BASE_URL)', 0, '')
  return createSamsaraClient({ baseUrl: env.SAMSARA_BASE_URL, token: env.SAMSARA_API_TOKEN })
}
