// EvidenceProvider backed by D1 (daily meter readings, assignments) with Samsara history as the fallback.
// Results are memoised for the life of one request/job.
import type { SamsaraClient } from '../samsara/client'
import { linkedUnit, regionFromAddress, placeFromAddress } from '../samsara/links'
import type { EvidenceProvider, OdometerReading } from './types'

export function samsaraEvidence(db: D1Database, samsara: SamsaraClient | null): EvidenceProvider {
  const memo = new Map<string, Promise<unknown>>()
  const once = <T,>(key: string, fn: () => Promise<T>): Promise<T> => {
    if (!memo.has(key)) memo.set(key, fn())
    return memo.get(key) as Promise<T>
  }
  const vehicleOf = (unitId: string) => once(`unit:${unitId}`, () => linkedUnit(db, unitId))

  async function odometerSeries(unitId: string, from: string, to: string): Promise<OdometerReading[]> {
    return once(`odo:${unitId}:${from}:${to}`, async () => {
      const { results } = await db
        .prepare(`SELECT read_at AS at, value AS km, source FROM meter_readings WHERE unit_id = ? AND meter_type = 'odometer' AND read_at BETWEEN ? AND ? ORDER BY read_at`)
        .bind(unitId, from, to)
        .all<{ at: string; km: number; source: string }>()
      if (results.length) return results.map((r) => ({ at: r.at, km: r.km, source: r.source === 'samsara_gps_distance' ? 'gps_distance' : 'obd' }) as OdometerReading)
      const unit = await vehicleOf(unitId)
      if (!unit || !samsara) return []
      const [row] = await samsara.statsHistory([unit.samsaraVehicleId], ['obdOdometerMeters', 'gpsDistanceMeters'], from, to)
      const obd = row?.obdOdometerMeters ?? []
      const series = obd.length ? obd.map((p) => ({ at: p.time, km: p.value / 1000, source: 'obd' as const })) : (row?.gpsDistanceMeters ?? []).map((p) => ({ at: p.time, km: p.value / 1000, source: 'gps_distance' as const }))
      // Thin long series: keep first, last and one point every ~30 min.
      return series.filter((p, i) => i === 0 || i === series.length - 1 || Date.parse(p.at) - Date.parse(series[i - 1]!.at) >= 30 * 60_000 || i % 30 === 0)
    })
  }

  return {
    odometerSeries,
    async odometerAt(unitId, at) {
      const t = Date.parse(at)
      const series = await odometerSeries(unitId, new Date(t - 36 * 3_600_000).toISOString(), new Date(t + 36 * 3_600_000).toISOString())
      if (!series.length) return null
      return series.reduce((best, r) => (Math.abs(Date.parse(r.at) - t) < Math.abs(Date.parse(best.at) - t) ? r : best))
    },
    async fuelLevels(unitId, from, to) {
      const unit = await vehicleOf(unitId)
      if (!unit || !samsara) return []
      const [row] = await once(`fuel:${unitId}:${from}:${to}`, () => samsara.statsHistory([unit.samsaraVehicleId], ['fuelPercents'], from, to))
      return (row?.fuelPercents ?? []).map((p) => ({ at: p.time, percent: p.value }))
    },
    async positionAt(unitId, at) {
      const unit = await vehicleOf(unitId)
      if (!unit || !samsara) return null
      const t = Date.parse(at)
      const [row] = await once(`gps:${unitId}:${at}`, () =>
        samsara.locationsHistory([unit.samsaraVehicleId], new Date(t - 20 * 60_000).toISOString(), new Date(t + 20 * 60_000).toISOString()),
      )
      const locs = row?.locations ?? []
      if (!locs.length) return null
      const p = locs.reduce((best, l) => (Math.abs(Date.parse(l.time) - t) < Math.abs(Date.parse(best.time) - t) ? l : best))
      const addr = p.reverseGeo?.formattedLocation
      return { at: p.time, lat: p.latitude, lon: p.longitude, place: placeFromAddress(addr), region: regionFromAddress(addr) }
    },
    async driversDuring(unitId, from, to) {
      const { results } = await db
        .prepare(
          `SELECT DISTINCT d.name FROM driver_vehicle_assignments a JOIN drivers d ON d.id = a.driver_id
            WHERE a.unit_id = ? AND a.start_at <= ? AND (a.end_at IS NULL OR a.end_at >= ?)`,
        )
        .bind(unitId, to, from)
        .all<{ name: string }>()
      return results.map((r) => r.name)
    },
    async tankLitres(unitId) {
      const r = await db.prepare(`SELECT fuel_tank_litres AS t FROM units WHERE id = ?`).bind(unitId).first<{ t: number | null }>()
      return r?.t ?? null
    },
  }
}
