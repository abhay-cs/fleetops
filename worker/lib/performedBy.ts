// A work order's "By" is an outside shop (vendors) or an in-house mechanic (mechanics). Both are matched by name.

/** "Keystone- $512.40" → "keystone": the Excel sometimes had the amount in the same cell. */
export const performedByKey = (text: string) => text.replace(/[-–]\s*\$[\d,.]+/, '').trim().toLowerCase().replace(/\s+/g, ' ')

export async function resolvePerformedBy(db: D1Database, text: string | null): Promise<{ vendorId: string | null; mechanicId: string | null }> {
  if (!text) return { vendorId: null, mechanicId: null }
  const key = performedByKey(text)
  const vendor = await db
    .prepare(`SELECT id FROM vendors WHERE lower(canonical_name) = ?1 UNION SELECT vendor_id FROM vendor_aliases WHERE alias = ?1 LIMIT 1`)
    .bind(key)
    .first<{ id: string }>()
  const mechanic = await db
    .prepare(`SELECT id FROM mechanics WHERE lower(name) = ? ORDER BY status = 'active' DESC LIMIT 1`)
    .bind(key)
    .first<{ id: string }>()
  return { vendorId: vendor?.id ?? null, mechanicId: mechanic?.id ?? null }
}
