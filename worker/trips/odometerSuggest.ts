// Suggest trip start/end odometer from Samsara daily meter_readings (first reading on the start day, last on the end day).
import type { TripRow } from '../../shared/tripModel'
import { changeStmt } from '../lib/changes'
import { uuidv7 } from '../lib/ids'
import { localDayBounds } from '../lib/time'

export type OdoField = 'odometerStartKm' | 'odometerEndKm'

export interface OdometerBounds {
  startKm: number | null
  endKm: number | null
}

/** First odometer on the start Winnipeg day, last on the end day. Null when that day has no reading stored. */
export async function odometerBoundsForDays(db: D1Database, unitId: string, startDate: string, endDate: string): Promise<OdometerBounds> {
  const start = localDayBounds(startDate)
  const end = localDayBounds(endDate)
  const [first, last] = await Promise.all([
    db
      .prepare(
        `SELECT value AS km FROM meter_readings
          WHERE unit_id = ? AND meter_type = 'odometer' AND read_at BETWEEN ? AND ?
          ORDER BY read_at ASC LIMIT 1`,
      )
      .bind(unitId, start.start, start.end)
      .first<{ km: number }>(),
    db
      .prepare(
        `SELECT value AS km FROM meter_readings
          WHERE unit_id = ? AND meter_type = 'odometer' AND read_at BETWEEN ? AND ?
          ORDER BY read_at DESC LIMIT 1`,
      )
      .bind(unitId, end.start, end.end)
      .first<{ km: number }>(),
  ])
  return { startKm: first?.km ?? null, endKm: last?.km ?? null }
}

/**
 * Fill blank trip odometer fields from Samsara day bounds. Writes corrections and a warning flag per filled field;
 * resolves open `missing_value` flags on those fields. Returns the updated trip row (in memory) and which fields changed.
 */
export async function fillTripOdometerFromSamsara(
  db: D1Database,
  trip: TripRow,
  by = 'samsara',
): Promise<{ filled: OdoField[]; trip: TripRow }> {
  if (!trip.unitId || !trip.startDate || !trip.endDate) return { filled: [], trip }
  const needStart = trip.odometerStartKm == null
  const needEnd = trip.odometerEndKm == null
  if (!needStart && !needEnd) return { filled: [], trip }

  const bounds = await odometerBoundsForDays(db, trip.unitId, trip.startDate, trip.endDate)
  const filled: OdoField[] = []
  let startKm = trip.odometerStartKm
  let endKm = trip.odometerEndKm
  const stmts: D1PreparedStatement[] = []
  const now = new Date().toISOString()

  const apply = (field: OdoField, km: number) => {
    filled.push(field)
    if (field === 'odometerStartKm') startKm = km
    else endKm = km
    const col = field === 'odometerStartKm' ? 'odometer_start_km' : 'odometer_end_km'
    stmts.push(db.prepare(`UPDATE trips SET ${col} = ?, updated_at = ? WHERE id = ?`).bind(km, now, trip.id))
    stmts.push(
      db
        .prepare(
          `INSERT INTO field_corrections (id, document_id, record_table, record_id, field, old_value, new_value, corrected_by)
           VALUES (?, ?, 'trips', ?, ?, NULL, ?, ?)`,
        )
        .bind(uuidv7(), trip.documentId, trip.id, field, String(km), by),
    )
    stmts.push(
      db
        .prepare(
          `INSERT INTO data_flags (id, record_table, record_id, rule, severity, detail, evidence)
           VALUES (?, 'trips', ?, 'odometer_from_samsara', 'warning', ?, ?)`,
        )
        .bind(
          uuidv7(),
          trip.id,
          field === 'odometerStartKm'
            ? `Start odometer was blank on the sheet; filled from Samsara's first reading on ${trip.startDate} (${km.toLocaleString('en-CA')} km).`
            : `End odometer was blank on the sheet; filled from Samsara's last reading on ${trip.endDate} (${km.toLocaleString('en-CA')} km).`,
          JSON.stringify({ field }),
        ),
    )
    stmts.push(
      db
        .prepare(
          `UPDATE data_flags SET status = 'resolved', resolved_at = ?
            WHERE record_table = 'trips' AND record_id = ? AND status = 'open'
              AND rule = 'missing_value' AND json_extract(evidence, '$.field') = ?`,
        )
        .bind(now, trip.id, field),
    )
  }

  if (needStart && bounds.startKm != null) apply('odometerStartKm', bounds.startKm)
  if (needEnd && bounds.endKm != null) apply('odometerEndKm', bounds.endKm)
  if (!filled.length) return { filled: [], trip }

  stmts.push(changeStmt(db, 'trips'), changeStmt(db, 'flags'))
  await db.batch(stmts)
  return { filled, trip: { ...trip, odometerStartKm: startKm, odometerEndKm: endKm } }
}
