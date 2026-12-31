// Read-only Samsara capability probe. Run locally:  node scripts/samsara-probe.ts
// Reads SAMSARA_API_TOKEN from .dev.vars (or the environment). Prints counts and HTTP statuses only:
// no vehicle names, VINs, coordinates, driver names or the token itself.
import { readFileSync } from 'node:fs'

const REGIONS = [
  { region: 'US', base: 'https://api.samsara.com' },
  { region: 'CA', base: 'https://api.ca.samsara.com' },
  { region: 'EU', base: 'https://api.eu.samsara.com' },
]

function loadToken(): string {
  if (process.env.SAMSARA_API_TOKEN) return process.env.SAMSARA_API_TOKEN
  try {
    const line = readFileSync('.dev.vars', 'utf8')
      .split('\n')
      .find((l) => l.startsWith('SAMSARA_API_TOKEN='))
    const v = line?.slice('SAMSARA_API_TOKEN='.length).trim().replace(/^["']|["']$/g, '')
    if (v) return v
  } catch {
    /* fall through */
  }
  console.error('No SAMSARA_API_TOKEN in .dev.vars or the environment.')
  process.exit(1)
}

const token = loadToken()

async function get(base: string, path: string, params: Record<string, string> = {}) {
  const url = new URL(path, base)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  const t0 = Date.now()
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) })
    const body = res.ok ? ((await res.json()) as Record<string, unknown>) : null
    return { status: res.status, ms: Date.now() - t0, body }
  } catch (err) {
    return { status: 0, ms: Date.now() - t0, body: null, error: String(err).slice(0, 120) }
  }
}

async function all(base: string, path: string, params: Record<string, string> = {}, maxPages = 20) {
  const rows: Record<string, unknown>[] = []
  let after: string | undefined
  let status = 0
  for (let i = 0; i < maxPages; i++) {
    const r = await get(base, path, { ...params, ...(after ? { after } : {}) })
    status = r.status
    if (!r.body) break
    rows.push(...((r.body.data as Record<string, unknown>[]) ?? []))
    const pg = r.body.pagination as { hasNextPage?: boolean; endCursor?: string } | undefined
    if (!pg?.hasNextPage || !pg.endCursor) break
    after = pg.endCursor
  }
  return { status, rows }
}

const iso = (d: Date) => d.toISOString()
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000)
const ymd = (d: Date) => d.toISOString().slice(0, 10)

async function main() {
  // 1. region
  let found: (typeof REGIONS)[number] | undefined
  const regionResults: string[] = []
  for (const r of REGIONS) {
    const res = await get(r.base, '/fleet/vehicles', { limit: '1' })
    regionResults.push(`${r.region}: HTTP ${res.status || 'network error'}`)
    if (res.status === 200 && !found) found = r
  }
  console.log('\n== Region ==')
  console.log(regionResults.join('   '))
  if (!found) {
    console.log('\nThe token was not accepted by any region. Check the token (and that it is not expired or revoked).')
    return
  }
  console.log(`→ Account is on ${found.region}: SAMSARA_BASE_URL=${found.base}`)
  const base = found.base

  // 2. inventory
  const vehicles = await all(base, '/fleet/vehicles', { limit: '512' })
  const trailers = await all(base, '/fleet/trailers', { limit: '512' })
  const drivers = await all(base, '/fleet/drivers', { limit: '512', driverActivationStatus: 'active' })
  const withVin = vehicles.rows.filter((v) => typeof v.vin === 'string' && (v.vin as string).length >= 11).length
  const withPlate = vehicles.rows.filter((v) => v.licensePlate).length
  const numericNames = vehicles.rows.filter((v) => /^\s*[A-Z]?\d{2,5}\s*$/i.test(String(v.name ?? ''))).length
  console.log('\n== Inventory ==')
  console.log(`vehicles: ${vehicles.rows.length} (HTTP ${vehicles.status}) · with VIN: ${withVin} · with plate: ${withPlate} · name looks like a unit number: ${numericNames}`)
  console.log(`trailers: ${trailers.rows.length} (HTTP ${trailers.status})`)
  console.log(`active drivers: ${drivers.rows.length} (HTTP ${drivers.status})`)

  // 3. live stat coverage
  const cov = async (types: string) => {
    const r = await all(base, '/fleet/vehicles/stats', { types })
    const counts = types.split(',').map((t) => `${t}: ${r.rows.filter((v) => v[t] != null).length}`)
    return `HTTP ${r.status} · ${counts.join(' · ')}`
  }
  console.log('\n== Latest stats coverage (vehicles reporting each type) ==')
  console.log(await cov('obdOdometerMeters,gpsDistanceMeters,obdEngineSeconds'))
  console.log(await cov('gps,fuelPercents,faultCodes'))
  console.log(await cov('engineStates,defLevelMilliPercent,syntheticEngineSeconds'))

  // 4. history depth (does odometer history exist N days back?)
  const sample = vehicles.rows.slice(0, 5).map((v) => String(v.id))
  console.log('\n== History depth (odometer readings found, first 5 vehicles) ==')
  if (sample.length) {
    for (const d of [7, 90, 365, 730]) {
      const r = await get(base, '/fleet/vehicles/stats/history', {
        vehicleIds: sample.join(','),
        types: 'obdOdometerMeters',
        startTime: iso(daysAgo(d)),
        endTime: iso(daysAgo(d - 1)),
      })
      const n = ((r.body?.data as { obdOdometerMeters?: unknown[] }[]) ?? []).filter((v) => (v.obdOdometerMeters?.length ?? 0) > 0).length
      console.log(`${String(d).padStart(3)} days ago: HTTP ${r.status} · ${n}/${sample.length} vehicles have readings`)
    }
  }

  // 5. endpoints the features depend on
  const lastMonth = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 15)
  const monthName = lastMonth.toLocaleString('en-US', { month: 'long' })
  const one = sample[0]
  const checks: [string, Promise<{ status: number; ms: number; body: Record<string, unknown> | null }>][] = [
    ['fuel & energy report (last 7 settled days)', get(base, '/fleet/reports/vehicles/fuel-energy', { startDate: `${ymd(daysAgo(10))}T12:00:00Z`, endDate: `${ymd(daysAgo(4))}T12:00:00Z` })],
    [`IFTA vehicle report (${monthName})`, get(base, '/fleet/reports/ifta/vehicle', { year: String(lastMonth.getFullYear()), month: monthName })],
    ['trips (1 vehicle, 2 days)', one ? get(base, '/trips/stream', { ids: one, startTime: iso(daysAgo(2)), queryBy: 'tripStartTime' }) : Promise.resolve({ status: -1, ms: 0, body: null })],
    ['location history (1 vehicle, 1 hour)', one ? get(base, '/fleet/vehicles/locations/history', { vehicleIds: one, startTime: iso(daysAgo(1 / 24)), endTime: iso(new Date()) }) : Promise.resolve({ status: -1, ms: 0, body: null })],
    ['driver-vehicle assignments (2 days)', get(base, '/fleet/driver-vehicle-assignments', { filterBy: 'vehicles', startTime: iso(daysAgo(2)), endTime: iso(new Date()) })],
  ]
  console.log('\n== Feature endpoints ==')
  for (const [label, p] of checks) {
    const r = await p
    const data = r.body?.data
    const n = Array.isArray(data) ? data.length : data ? 1 : 0
    const hint = r.status === 403 ? ' ← token is missing this scope' : r.status === 404 ? ' ← not available on this plan/region' : ''
    console.log(`${label}: HTTP ${r.status} · ${n} rows · ${r.ms} ms${hint}`)
  }

  // fuel report: how many vehicles have fuel data (for real km/L)
  const fe = await get(base, '/fleet/reports/vehicles/fuel-energy', { startDate: `${ymd(daysAgo(34))}T12:00:00Z`, endDate: `${ymd(daysAgo(4))}T12:00:00Z` })
  const reports = ((fe.body?.data as { vehicleReports?: { fuelConsumedMl?: number; distanceTraveledMeters?: number }[] })?.vehicleReports) ?? []
  const withFuel = reports.filter((r) => (r.fuelConsumedMl ?? 0) > 0 && (r.distanceTraveledMeters ?? 0) > 0)
  console.log(`\n== Fuel data (last ~30 settled days) ==\nvehicles with fuel + distance: ${withFuel.length}/${reports.length}`)

  console.log('\nDone. Paste everything above back into the chat (it contains no names, VINs or locations).')
}

void main()
