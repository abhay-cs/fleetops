// Unit ↔ Samsara vehicle links (confirmed by a human in Settings → Samsara).
export interface LinkedUnit {
  unitId: string
  unitNumber: string
  kind: 'truck' | 'trailer'
  samsaraVehicleId: string
  tankLitres: number | null
}

export async function linkedUnits(db: D1Database): Promise<LinkedUnit[]> {
  const { results } = await db
    .prepare(
      `SELECT id AS unitId, unit_number AS unitNumber, kind, samsara_vehicle_id AS samsaraVehicleId, fuel_tank_litres AS tankLitres
         FROM units WHERE samsara_vehicle_id IS NOT NULL AND active_to IS NULL`,
    )
    .all<LinkedUnit>()
  return results
}

export async function linkedUnit(db: D1Database, unitId: string): Promise<LinkedUnit | null> {
  return db
    .prepare(
      `SELECT id AS unitId, unit_number AS unitNumber, kind, samsara_vehicle_id AS samsaraVehicleId, fuel_tank_litres AS tankLitres
         FROM units WHERE id = ? AND samsara_vehicle_id IS NOT NULL`,
    )
    .bind(unitId)
    .first<LinkedUnit>()
}

/** "123 Main St, Brandon, MB R7A 1A1" → "MB"; US "…, Fargo, ND 58102" → "ND". */
export function regionFromAddress(address: string | null | undefined): string | null {
  if (!address) return null
  const m = address.match(/,\s*([A-Z]{2})\s+(?:[A-Z]\d[A-Z]\s?\d[A-Z]\d|\d{5})/) ?? address.match(/,\s*([A-Z]{2})\s*(?:,|$)/)
  return m ? m[1]! : null
}

/** City-level label for display ("Brandon, MB"). */
export function placeFromAddress(address: string | null | undefined): string | null {
  if (!address) return null
  const parts = address.split(',').map((p) => p.trim())
  if (parts.length >= 3) return `${parts[parts.length - 2]}, ${regionFromAddress(address) ?? parts[parts.length - 1]}`
  return address
}
